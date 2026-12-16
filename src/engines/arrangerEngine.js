import {
  STYLE_CHANNELS,
  fillForMain,
  returnMainFor,
  sectionCategory,
  transposePitch,
} from './styParser.js';
import { PitchLockPlayer } from './pitchLockPlayer.js';

/**
 * Unified Arranger Engine supporting both:
 * - .sty (MIDI/SMF + CASM real-time chord transposition via SF2 & Web MIDI)
 * - .aus (Embedded PCM audio sections via PitchLockPlayer)
 *
 * Implements full arranger transport:
 * - 15-section state machine (Intro 1-3, Main A-D, Fill A-D, Break, Ending 1-3)
 * - Auto fill, Finish intro/fill protection, Next bar vs End of section switching
 * - Count-in (Off / 1 bar / 2 bars), Tempo lock, Fade out, Per-section level (0-150%)
 * - Bar-aligned Setlist style switching
 */
export class ArrangerEngine {
  constructor(dsp, synth) {
    this.dsp = dsp;
    this.synth = synth;
    this.ausPlayer = null;

    this.style = null;
    this.isPlaying = false;
    this.isCountingIn = false;
    this.countInBarsLeft = 0;

    this.activeSection = 'mainA';
    this.queuedSection = null;
    this.queuedStyleSwitch = null;

    this.tempoBpm = 120;
    this.tempoLock = false;
    this.countInBars = 0; // 0, 1, 2
    this.switchMode = 'nextBar'; // 'nextBar' | 'endOfSection'
    this.protectIntroFill = true;
    this.autoFill = true;

    this.chordRoot = 0; // 0..11 (C..B)
    this.chordType = 'major';

    this.currentBar = 1;
    this.currentBeat = 1;
    this.sectionElapsedTicks = 0;
    this.eventIndex = 0;

    // 8-channel .sty mixer state (ch 8..15)
    this.channelMuted = {};
    this.channelSolo = {};
    this.channelVolumes = {}; // 0..127
    this.channelActivity = {}; // 0..1
    for (const c of STYLE_CHANNELS) {
      this.channelMuted[c.ch] = false;
      this.channelSolo[c.ch] = false;
      this.channelVolumes[c.ch] = 100;
      this.channelActivity[c.ch] = 0;
    }

    // Per-section gain trim (0..1.5, default 1.0)
    this.sectionLevels = {};

    this._activeNotes = new Set(); // (ch << 8) | transposedPitch
    this._pitchMap = new Map(); // (ch << 8) | origPitch -> transposedPitch
    this._timer = null;
    this._lastFrameMs = 0;
    this._fadeTimer = null;

    this.onStateChange = null;
    this.onBarBeat = null; // (bar, beat, isDownbeat) -> void
  }

  _ensureAusPlayer() {
    if (!this.ausPlayer && this.dsp.ctx) {
      this.ausPlayer = new PitchLockPlayer(this.dsp.ctx, this.dsp.styleBus);
    }
  }

  loadStyle(styleObj, { keepBpm = false } = {}) {
    const wasPlaying = this.isPlaying;
    if (wasPlaying) this.stop();

    this.style = styleObj;
    if (!keepBpm && !this.tempoLock && styleObj?.initialTempoBpm) {
      this.tempoBpm = styleObj.initialTempoBpm;
    }

    const avail = Object.keys(styleObj?.sections || {});
    if (avail.includes('mainA')) this.activeSection = 'mainA';
    else if (avail.length) this.activeSection = avail[0];
    else this.activeSection = 'mainA';

    this.queuedSection = null;
    this.currentBar = 1;
    this.currentBeat = 1;
    this.sectionElapsedTicks = 0;
    this.eventIndex = 0;

    if (styleObj?.kind === 'sty' && styleObj.preambleEvents) {
      for (const ev of styleObj.preambleEvents) {
        this.synth.sendRawStyleEvent(ev.bytes);
      }
      this._applyChannelVolumes();
    }

    this.onStateChange?.();
  }

  setTempo(bpm) {
    this.tempoBpm = Math.max(40, Math.min(300, Math.round(bpm)));
    if (this.isPlaying && this.style?.kind === 'aus') {
      // Re-sync AUS pitch-lock playback at next bar or immediately
      this._restartAusSection();
    }
    this.onStateChange?.();
  }

  setChord(rootSemitones, chordType) {
    if (this.chordRoot === rootSemitones && this.chordType === chordType) return;
    this.chordRoot = rootSemitones;
    this.chordType = chordType;
    this.onStateChange?.();
  }

  setSectionLevel(sectionType, level01) {
    this.sectionLevels[sectionType] = Math.max(0, Math.min(1.5, level01));
  }

  getSectionLevel(sectionType) {
    return this.sectionLevels[sectionType] ?? 1.0;
  }

  requestSection(sectionType) {
    if (!this.style || !this.style.sections[sectionType]) return;

    if (!this.isPlaying) {
      this.activeSection = sectionType;
      this.currentBar = 1;
      this.currentBeat = 1;
      this.sectionElapsedTicks = 0;
      this.eventIndex = 0;
      this.start();
      return;
    }

    const curCat = sectionCategory(this.activeSection);
    const reqCat = sectionCategory(sectionType);

    // Auto fill when switching between Main A-D
    if (this.autoFill && curCat === 'main' && reqCat === 'main' && sectionType !== this.activeSection) {
      const fill = fillForMain(sectionType);
      if (this.style.sections[fill]) {
        this.queuedSection = fill;
        this._pendingMainAfterFill = sectionType;
        this.onStateChange?.();
        return;
      }
    }

    this._pendingMainAfterFill = null;
    this.queuedSection = sectionType;
    this.onStateChange?.();
  }

  queueStyleSwitch(newStyleObj, keepBpm = false) {
    if (!this.isPlaying) {
      this.loadStyle(newStyleObj, { keepBpm });
      return;
    }
    this.queuedStyleSwitch = { style: newStyleObj, keepBpm };
    this.onStateChange?.();
  }

  async start() {
    await this.dsp.ensureInitialized();
    this._ensureAusPlayer();
    if (!this.style) return;

    if (this.style.kind === 'sty') {
      await this.synth.init();
      for (const ev of this.style.preambleEvents || []) {
        this.synth.sendRawStyleEvent(ev.bytes);
      }
      this._applyChannelVolumes();
    }

    if (this._fadeTimer) {
      clearInterval(this._fadeTimer);
      this._fadeTimer = null;
      this.dsp.setBusVolume('style', this.dsp.styleBusVol);
    }

    this.isPlaying = true;
    this.currentBar = 1;
    this.currentBeat = 1;
    this.sectionElapsedTicks = 0;
    this.eventIndex = 0;
    this._lastFrameMs = performance.now();

    if (this.countInBars > 0) {
      this.isCountingIn = true;
      this.countInBarsLeft = this.countInBars;
      this._playCountInClick(true);
    } else {
      this.isCountingIn = false;
      if (this.style.kind === 'aus') {
        this._restartAusSection();
      }
    }

    if (this._timer) clearInterval(this._timer);
    this._timer = setInterval(() => this._tick(), 10);
    this.onStateChange?.();
  }

  stop() {
    this.isPlaying = false;
    this.isCountingIn = false;
    this.queuedSection = null;
    this.queuedStyleSwitch = null;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this._fadeTimer) {
      clearInterval(this._fadeTimer);
      this._fadeTimer = null;
    }
    this._silenceNotes();
    this.ausPlayer?.stopAll();
    this.currentBar = 1;
    this.currentBeat = 1;
    this.sectionElapsedTicks = 0;
    this.eventIndex = 0;
    this.onStateChange?.();
  }

  fadeOut(durationMs = 2400) {
    if (!this.isPlaying) return;
    if (this._fadeTimer) clearInterval(this._fadeTimer);
    const savedVol = this.dsp.styleBusVol;
    const steps = 24;
    let step = 0;
    this._fadeTimer = setInterval(() => {
      step++;
      const ratio = Math.max(0, 1 - step / steps);
      if (this.dsp.styleBus && this.dsp.ctx) {
        this.dsp.styleBus.gain.setTargetAtTime(
          this.dsp.styleMuted ? 0 : savedVol * ratio,
          this.dsp.ctx.currentTime,
          0.02
        );
      }
      if (step >= steps) {
        clearInterval(this._fadeTimer);
        this._fadeTimer = null;
        this.stop();
        if (this.dsp.styleBus && this.dsp.ctx) {
          this.dsp.styleBus.gain.setTargetAtTime(
            this.dsp.styleMuted ? 0 : savedVol,
            this.dsp.ctx.currentTime,
            0.02
          );
        }
      }
    }, durationMs / steps);
  }

  _playCountInClick(accent) {
    const ctx = this.dsp.ctx;
    if (!ctx) return;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = accent ? 1320 : 880;
    g.gain.setValueAtTime(0.22, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
    osc.connect(g);
    g.connect(this.dsp.styleBus);
    osc.start();
    osc.stop(ctx.currentTime + 0.07);
  }

  _restartAusSection() {
    if (!this.style || this.style.kind !== 'aus' || !this.ausPlayer) return;
    const sec = this.style.sections[this.activeSection];
    if (!sec?.audioBuffer) return;
    const cat = sectionCategory(this.activeSection);
    const loop = cat === 'main';
    const gain = this.getSectionLevel(this.activeSection);
    this.ausPlayer.playSegment(sec.audioBuffer, {
      sourceBpm: this.style.initialTempoBpm || 100,
      targetBpm: this.tempoBpm,
      gainLevel: gain,
      loop,
    });
  }

  _tick() {
    if (!this.isPlaying || !this.style) return;

    const now = performance.now();
    const dtSec = Math.min(0.05, (now - this._lastFrameMs) / 1000);
    this._lastFrameMs = now;

    const ppq = this.style.ppq || 480;
    const beatsPerBar = this.style.timeSignatureNumerator || 4;
    const ticksPerBar = ppq * beatsPerBar;
    const ticksPerSec = (this.tempoBpm / 60) * ppq;
    const deltaTicks = dtSec * ticksPerSec;

    // Decay channel activity LEDs
    for (const c of STYLE_CHANNELS) {
      if (this.channelActivity[c.ch] > 0) {
        this.channelActivity[c.ch] = Math.max(0, this.channelActivity[c.ch] - dtSec * 4);
      }
    }

    const prevBeatIdx = Math.floor(this.sectionElapsedTicks / ppq);
    this.sectionElapsedTicks += deltaTicks;
    const newBeatIdx = Math.floor(this.sectionElapsedTicks / ppq);

    if (this.isCountingIn) {
      if (newBeatIdx > prevBeatIdx) {
        const beatInBar = (newBeatIdx % beatsPerBar) + 1;
        if (newBeatIdx >= beatsPerBar) {
          this.countInBarsLeft--;
          if (this.countInBarsLeft <= 0) {
            this.isCountingIn = false;
            this.sectionElapsedTicks = 0;
            this.currentBar = 1;
            this.currentBeat = 1;
            this.eventIndex = 0;
            if (this.style.kind === 'aus') this._restartAusSection();
            this.onBarBeat?.(1, 1, true);
            this.onStateChange?.();
            return;
          }
          this.sectionElapsedTicks -= ticksPerBar;
        }
        this._playCountInClick(beatInBar === 1);
        this.currentBeat = beatInBar;
        this.onBarBeat?.(0, beatInBar, beatInBar === 1);
        this.onStateChange?.();
      }
      return;
    }

    const sec = this.style.sections[this.activeSection];
    if (!sec) return;
    const secDurationTicks = sec.durationTicks || (sec.barCount || 1) * ticksPerBar;

    // Process .sty MIDI events up to sectionElapsedTicks
    if (this.style.kind === 'sty' && sec.events) {
      const secGain = this.getSectionLevel(this.activeSection);
      while (this.eventIndex < sec.events.length && sec.events[this.eventIndex].tick <= this.sectionElapsedTicks) {
        this._dispatchStyEvent(sec.events[this.eventIndex], secGain);
        this.eventIndex++;
      }
    }

    // Beat / Bar boundary check
    if (newBeatIdx > prevBeatIdx) {
      const bar = Math.floor(this.sectionElapsedTicks / ticksPerBar) + 1;
      const beat = (newBeatIdx % beatsPerBar) + 1;
      const isBarBoundary = newBeatIdx % beatsPerBar === 0;

      if (isBarBoundary) {
        // Check Setlist style switch at bar boundary
        if (this.queuedStyleSwitch) {
          const { style, keepBpm } = this.queuedStyleSwitch;
          this.queuedStyleSwitch = null;
          this.loadStyle(style, { keepBpm });
          this.start();
          return;
        }

        // Check section switch at bar boundary (if switchMode === 'nextBar')
        if (this.queuedSection && this.switchMode === 'nextBar') {
          const cat = sectionCategory(this.activeSection);
          const lockedByProtect = this.protectIntroFill && (cat === 'intro' || cat === 'fill');
          if (!lockedByProtect) {
            this._switchToSection(this.queuedSection);
            return;
          }
        }
      }

      this.currentBar = Math.min(sec.barCount || 1, bar);
      this.currentBeat = beat;
      this.onBarBeat?.(this.currentBar, this.currentBeat, isBarBoundary);
      this.onStateChange?.();
    }

    // End of section
    if (this.sectionElapsedTicks >= secDurationTicks) {
      const cat = sectionCategory(this.activeSection);
      if (cat === 'ending') {
        this.stop();
        return;
      }

      if (this.queuedSection) {
        this._switchToSection(this.queuedSection);
        return;
      }

      if (cat === 'intro' || cat === 'fill') {
        const nextMain = this._pendingMainAfterFill || returnMainFor(this.activeSection);
        this._pendingMainAfterFill = null;
        this._switchToSection(this.style.sections[nextMain] ? nextMain : 'mainA');
        return;
      }

      // Loop Main section
      this._silenceNotes();
      this.sectionElapsedTicks -= secDurationTicks;
      this.eventIndex = 0;
      this.currentBar = 1;
      this.currentBeat = 1;
      this.onBarBeat?.(1, 1, true);
      this.onStateChange?.();
    }
  }

  _switchToSection(nextType) {
    this._silenceNotes();
    this.activeSection = this.style.sections[nextType] ? nextType : 'mainA';
    this.queuedSection = null;
    this.sectionElapsedTicks = 0;
    this.eventIndex = 0;
    this.currentBar = 1;
    this.currentBeat = 1;
    if (this.style.kind === 'aus') {
      this._restartAusSection();
    }
    this.onBarBeat?.(1, 1, true);
    this.onStateChange?.();
  }

  _isChannelAudible(ch) {
    if (this.channelMuted[ch]) return false;
    const anySolo = Object.values(this.channelSolo).some(Boolean);
    if (anySolo && !this.channelSolo[ch]) return false;
    return true;
  }

  _dispatchStyEvent(ev, secGain) {
    const bytes = ev.bytes;
    if (!bytes || bytes.length < 2) return;
    const status = bytes[0];
    if (status >= 0xF0) {
      this.synth.sendRawStyleEvent(bytes);
      return;
    }
    const cmd = status & 0xF0;
    const ch = status & 0x0F;

    if (cmd === 0x90 && bytes.length >= 3) {
      const origPitch = bytes[1];
      const rawVel = bytes[2];
      const key = (ch << 8) | origPitch;

      if (rawVel === 0) {
        const sounded = this._pitchMap.get(key) ?? origPitch;
        this._pitchMap.delete(key);
        this._activeNotes.delete((ch << 8) | sounded);
        this.synth.noteOff('style', ch, sounded);
        return;
      }

      if (!this._isChannelAudible(ch)) return;

      const transposed = transposePitch(ch, origPitch, this.chordRoot, this.chordType);
      const scaledVel = Math.max(1, Math.min(127, Math.round(rawVel * secGain)));
      this._pitchMap.set(key, transposed);
      this._activeNotes.add((ch << 8) | transposed);
      this.channelActivity[ch] = 1.0;
      this.synth.noteOn('style', ch, transposed, scaledVel);
    } else if (cmd === 0x80 && bytes.length >= 2) {
      const origPitch = bytes[1];
      const key = (ch << 8) | origPitch;
      const sounded = this._pitchMap.get(key) ?? origPitch;
      this._pitchMap.delete(key);
      this._activeNotes.delete((ch << 8) | sounded);
      this.synth.noteOff('style', ch, sounded);
    } else {
      this.synth.sendRawStyleEvent(bytes);
    }
  }

  _silenceNotes() {
    for (const packed of this._activeNotes) {
      const ch = packed >> 8;
      const pitch = packed & 0xFF;
      this.synth.noteOff('style', ch, pitch);
    }
    this._activeNotes.clear();
    this._pitchMap.clear();
  }

  _applyChannelVolumes() {
    for (const c of STYLE_CHANNELS) {
      this.synth.controlChange('style', c.ch, 7, this.channelVolumes[c.ch] ?? 100);
    }
  }

  setChannelMuted(ch, muted) {
    this.channelMuted[ch] = muted;
    if (muted) this.synth.controlChange('style', ch, 123, 0);
    this.onStateChange?.();
  }

  setChannelSolo(ch, solo) {
    this.channelSolo[ch] = solo;
    this.onStateChange?.();
  }

  setChannelVolume(ch, vol127) {
    this.channelVolumes[ch] = Math.max(0, Math.min(127, vol127 | 0));
    this.synth.controlChange('style', ch, 7, this.channelVolumes[ch]);
  }
}
