import { PitchLockPlayer } from '../engines/pitchLockPlayer.js';
import { createProceduralPadLoop } from '../engines/demoStyles.js';

/**
 * 8 Banks × 8 Pads = 64 Sync Loop Multipads + Loop Studio Editor:
 * - Supports One-shot or Loop playback
 * - Tempo sync: Free, Next Beat, Beat Lock / Next Bar
 * - Per-pad Volume (0-100%), Mute, Solo, Source BPM, Bars (1-16), Start/End (s), Downbeat offset (ms)
 * - Waveform canvas + Trim Silence + Analyze BPM
 */
export class MultipadStudio {
  constructor(dsp, arranger) {
    this.dsp = dsp;
    this.arranger = arranger;
    this.bank = 0; // 0..7
    this.pads = []; // 64 pad configs
    this.padGains = new Map();
    this.players = new Map();
    this.activePadIds = new Set();
    this.queuedPadIds = new Set();
    this.selectedPadIndex = 0; // 0..7 in current bank

    const defaultNames = [
      'Tabla Groove', 'Dholak Roll', 'Shaker 16th', 'Kerwa Loop',
      'Duff Beat', 'Conga Hit', 'Tambourine', 'Perc Fill',
    ];
    for (let i = 0; i < 64; i++) {
      this.pads.push({
        id: i,
        name: i < 8 ? defaultNames[i] : `Pad ${i + 1}`,
        audioBuffer: null,
        volume: 0.7,
        muted: false,
        solo: false,
        playback: 'loop', // 'oneshot' | 'loop'
        tempoSync: 'bar', // 'free' | 'beat' | 'bar'
        sourceBpm: 120,
        bars: 1,
        loopStart: 0,
        loopEnd: 0,
        downbeatOffsetMs: 0,
      });
    }

    this.onStateChange = null;
  }

  getPad(localIdx) {
    return this.pads[this.bank * 8 + localIdx];
  }

  _ensurePadAudio(pad) {
    if (!pad.audioBuffer && this.dsp.ctx && pad.id < 8) {
      pad.audioBuffer = createProceduralPadLoop(this.dsp.ctx, pad.id);
      pad.loopStart = 0;
      pad.loopEnd = pad.audioBuffer.duration;
    }
  }

  _isPadAudible(pad) {
    if (pad.muted) return false;
    const bankStart = this.bank * 8;
    let anySolo = false;
    for (let i = 0; i < 8; i++) {
      if (this.pads[bankStart + i].solo) {
        anySolo = true;
        break;
      }
    }
    if (anySolo && !pad.solo) return false;
    return true;
  }

  _applyPadGain(pad) {
    const g = this.padGains.get(pad.id);
    if (g && this.dsp.ctx) {
      const audible = this._isPadAudible(pad);
      g.gain.setTargetAtTime(audible ? pad.volume : 0, this.dsp.ctx.currentTime, 0.015);
    }
  }

  setPadVolume(localIdx, vol01) {
    const pad = this.getPad(localIdx);
    pad.volume = Math.max(0, Math.min(1, vol01));
    this._applyPadGain(pad);
  }

  togglePadMute(localIdx) {
    const pad = this.getPad(localIdx);
    pad.muted = !pad.muted;
    this._applyPadGain(pad);
    this.onStateChange?.();
  }

  togglePadSolo(localIdx) {
    const pad = this.getPad(localIdx);
    pad.solo = !pad.solo;
    for (let i = 0; i < 8; i++) {
      this._applyPadGain(this.getPad(i));
    }
    this.onStateChange?.();
  }

  async triggerPad(localIdx) {
    await this.dsp.ensureInitialized();
    const pad = this.getPad(localIdx);
    this._ensurePadAudio(pad);
    if (!pad.audioBuffer) return;

    if (this.activePadIds.has(pad.id)) {
      this.stopPad(pad.id);
      return;
    }

    if (this.arranger.isPlaying && pad.tempoSync !== 'free') {
      this.queuedPadIds.add(pad.id);
      this.onStateChange?.();
      return;
    }

    this._startPadNow(pad);
  }

  onArrangerBeat(isDownbeat) {
    if (this.queuedPadIds.size === 0) return;
    for (const id of Array.from(this.queuedPadIds)) {
      const pad = this.pads[id];
      if (!pad) continue;
      if (pad.tempoSync === 'beat' || (pad.tempoSync === 'bar' && isDownbeat)) {
        this.queuedPadIds.delete(id);
        this._startPadNow(pad);
      }
    }
  }

  _startPadNow(pad) {
    this._ensurePadAudio(pad);
    if (!pad.audioBuffer || !this.dsp.ctx) return;

    let g = this.padGains.get(pad.id);
    if (!g) {
      g = this.dsp.ctx.createGain();
      g.connect(this.dsp.padsBus);
      this.padGains.set(pad.id, g);
    }
    this._applyPadGain(pad);

    let player = this.players.get(pad.id);
    if (!player) {
      player = new PitchLockPlayer(this.dsp.ctx, g);
      this.players.set(pad.id, player);
    }

    const offsetSec = (pad.downbeatOffsetMs || 0) / 1000;
    const startSec = Math.max(0, (pad.loopStart || 0) + offsetSec);
    const endSec = pad.loopEnd > startSec ? pad.loopEnd : pad.audioBuffer.duration;
    const targetBpm = pad.tempoSync === 'free' ? pad.sourceBpm : this.arranger.tempoBpm;

    this.activePadIds.add(pad.id);
    player.playSegment(pad.audioBuffer, {
      startOffsetSec: startSec,
      endOffsetSec: endSec,
      sourceBpm: pad.sourceBpm || 120,
      targetBpm,
      gainLevel: 1.0,
      loop: pad.playback === 'loop',
    });

    if (pad.playback === 'oneshot') {
      const durMs = ((endSec - startSec) * (pad.sourceBpm / targetBpm)) * 1000;
      setTimeout(() => {
        if (this.activePadIds.has(pad.id)) {
          this.activePadIds.delete(pad.id);
          this.onStateChange?.();
        }
      }, Math.max(100, durMs));
    }

    this.onStateChange?.();
  }

  stopPad(padId) {
    this.queuedPadIds.delete(padId);
    this.activePadIds.delete(padId);
    this.players.get(padId)?.stopAll();
    this.onStateChange?.();
  }

  stopAll() {
    this.queuedPadIds.clear();
    this.activePadIds.clear();
    for (const p of this.players.values()) p.stopAll();
    this.onStateChange?.();
  }

  async loadAudioFileToPad(localIdx, file) {
    const ctx = await this.dsp.ensureInitialized();
    const buf = await file.arrayBuffer();
    const audioBuffer = await ctx.decodeAudioData(buf);
    const pad = this.getPad(localIdx);
    pad.name = file.name.replace(/\.[^.]+$/, '');
    pad.audioBuffer = audioBuffer;
    pad.loopStart = 0;
    pad.loopEnd = audioBuffer.duration;
    pad.downbeatOffsetMs = 0;
    pad.sourceBpm = this.analyzeBpm(audioBuffer, pad.bars);
    this.onStateChange?.();
    return pad;
  }

  trimSilence(localIdx) {
    const pad = this.getPad(localIdx);
    if (!pad.audioBuffer) return;
    const data = pad.audioBuffer.getChannelData(0);
    const sr = pad.audioBuffer.sampleRate;
    const thresh = 0.015;
    let start = 0;
    while (start < data.length && Math.abs(data[start]) < thresh) start++;
    let end = data.length - 1;
    while (end > start && Math.abs(data[end]) < thresh) end--;
    pad.loopStart = start / sr;
    pad.loopEnd = Math.max(pad.loopStart + 0.1, end / sr);
    this.onStateChange?.();
  }

  analyzeBpm(audioBuffer, bars = 1) {
    const dur = audioBuffer.duration;
    if (!dur) return 120;
    const est = Math.round((bars * 4 * 60) / dur);
    return Math.max(40, Math.min(300, est));
  }
}
