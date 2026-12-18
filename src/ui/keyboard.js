import { CHORD_ROOTS, CHORD_TYPES } from '../engines/styParser.js';

export const HD_PATCHES = [
  { id: 'patch:10', bank: 10, program: 0, url: '/soundfonts/patches/SuperStarGrand.sf2', name: '★ Super Star Grand (HD)' },
  { id: 'patch:11', bank: 11, program: 0, url: '/soundfonts/patches/SweetHeavenV2.sf2', name: '★ Sweet Heaven V2 (HD)' },
  { id: 'patch:12', bank: 12, program: 0, url: '/soundfonts/patches/MidiGrandPad.sf2', name: '★ MIDI Grand Pad (HD)' },
  { id: 'patch:13', bank: 13, program: 0, url: '/soundfonts/patches/GalaxyPad.sf2', name: '★ Galaxy Pad (HD)' },
  { id: 'patch:14', bank: 14, program: 100, url: '/soundfonts/patches/BalladComp.sf2', name: '★ Ballad Comp (HD)' },
  { id: 'patch:15', bank: 15, program: 0, url: '/soundfonts/patches/BoysChoirOoh.sf2', name: '★ Boys Choir Ooh (HD)' },
  { id: 'patch:16', bank: 16, program: 0, url: '/soundfonts/patches/FantasyBells.sf2', name: '★ Fantasy Bells (HD)' },
];

export const QUICK_VOICES = [
  { prog: 0, name: 'Concert Grand' },
  { prog: 1, name: 'Bright Piano' },
  { prog: 4, name: 'DX E.Piano' },
  { prog: 5, name: 'Suitcase EP' },
  { prog: 16, name: 'Drawbar Organ' },
  { prog: 18, name: 'Rock Organ' },
  { prog: 21, name: 'Musette (Accordion)' },
  { prog: 23, name: 'Accordion (Single Reed)' },
  { prog: 24, name: 'Nylon Guitar' },
  { prog: 25, name: 'Steel Guitar' },
  { prog: 48, name: 'Concert Strings' },
  { prog: 49, name: 'Slow Strings' },
  { prog: 56, name: 'Sweet Trumpet' },
  { prog: 66, name: 'Tenor Sax' },
  { prog: 73, name: 'Sweet Flute' },
  { prog: 81, name: 'Saw Lead' },
  { prog: 88, name: 'New Age Pad' },
  { prog: 89, name: 'Warm Pad' },
];

const QWERTY_MAP = {
  // Lower octave (C3 = 48)
  KeyZ: 48, KeyS: 49, KeyX: 50, KeyD: 51, KeyC: 52, KeyV: 53, KeyG: 54,
  KeyB: 55, KeyH: 56, KeyN: 57, KeyJ: 58, KeyM: 59, Comma: 60,
  // Upper octave (C4 = 60)
  KeyQ: 60, Digit2: 61, KeyW: 62, Digit3: 63, KeyE: 64, KeyR: 65, Digit5: 66,
  KeyT: 67, Digit6: 68, KeyY: 69, Digit7: 70, KeyU: 71, KeyI: 72, Digit9: 73,
  KeyO: 74, Digit0: 75, KeyP: 76, BracketLeft: 77,
};

const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const BLACK_CLASSES = new Set([1, 3, 6, 8, 10]);

/**
 * Real-time chord recognition from a set of MIDI note numbers.
 * Supports single-finger root (Major) or full voicings (Maj, Min, 7, Maj7, m7, Dim, Aug, Sus4, 7sus4, m7b5).
 */
export function detectChordFromNotes(notesSet) {
  if (!notesSet || notesSet.size === 0) return null;
  const sorted = Array.from(notesSet).sort((a, b) => a - b);
  const bassNote = sorted[0];
  const root = bassNote % 12;

  if (sorted.length === 1) {
    return { root, type: 'major', label: `${NOTE_NAMES[root]} Maj` };
  }

  const intervals = new Set(sorted.map((n) => (n - root + 120) % 12));
  const has = (i) => intervals.has(i);

  let type = 'major';
  if (has(3) && has(6) && has(10)) type = 'min7b5';
  else if (has(3) && has(6)) type = 'dim';
  else if (has(4) && has(8)) type = 'aug';
  else if (has(5) && has(10) && !has(4) && !has(3)) type = 'dom7sus4';
  else if (has(5) && !has(4) && !has(3)) type = 'sus4';
  else if (has(3) && has(10)) type = 'min7';
  else if (has(3)) type = 'minor';
  else if (has(4) && has(11)) type = 'maj7';
  else if (has(4) && has(10)) type = 'dom7';

  const typeObj = CHORD_TYPES.find((t) => t.id === type);
  return { root, type, label: `${NOTE_NAMES[root]} ${typeObj ? typeObj.short : type}` };
}

export class PlayableKeyboard {
  constructor(containerEl, synth, arranger) {
    this.container = containerEl;
    this.synth = synth;
    this.arranger = arranger;

    this.baseOctave = 3; // C3 = 48
    this.numKeys = 32; // C3 to G5
    this.octaveShift = 0; // -2..+2
    this.transpose = 0; // -12..+12
    this.splitEnabled = true;
    this.splitNote = 54; // F#3 (everything < 54 is Left Hand chord zone)

    this.right1Voice = '0'; // dropdown value, saved in registrations
    this.right2Voice = '48';
    this.right1Prog = 0; // Concert Grand
    this.right1Bank = 0;
    this.right2Prog = 48; // Concert Strings
    this.right2Bank = 0;
    this.right2Enabled = false;
    this.sustain = false;

    this.heldKeys = new Set(); // raw midi notes currently pressed
    this.leftZoneNotes = new Set();
    this._pointerNotes = new Map(); // pointerId -> midiNote (multi-touch!)
    this.onChordDetected = null;
    this.onStateChange = null;

    this._render();
    this._bindGlobalEvents();
  }

  async setRight1Voice(val) {
    await this._selectChannelVoice(0, val);
  }

  async setRight2Voice(val) {
    await this._selectChannelVoice(1, val);
  }

  async _selectChannelVoice(ch, val) {
    const str = String(val);
    if (ch === 0) this.right1Voice = str;
    else this.right2Voice = str;
    if (str.startsWith('patch:')) {
      const patch = HD_PATCHES.find((p) => p.id === str);
      if (!patch) return;
      if (!(await this.synth.loadKeyboardPatch(patch.url, patch.bank))) return;
      // A later selection may have been made while this patch was loading
      if ((ch === 0 ? this.right1Voice : this.right2Voice) !== str) return;
      if (ch === 0) { this.right1Bank = patch.bank; this.right1Prog = patch.program; }
      else { this.right2Bank = patch.bank; this.right2Prog = patch.program; }
      this.synth.controlChange('keys', ch, 0, patch.bank);
      this.synth.controlChange('keys', ch, 32, 0);
      this.synth.programChange('keys', ch, patch.program);
    } else {
      const prog = parseInt(str, 10) || 0;
      if (ch === 0) { this.right1Bank = 0; this.right1Prog = prog; }
      else { this.right2Bank = 0; this.right2Prog = prog; }
      this.synth.controlChange('keys', ch, 0, 0);
      this.synth.controlChange('keys', ch, 32, 0);
      this.synth.programChange('keys', ch, prog);
    }
  }

  setSustain(on) {
    this.sustain = on;
    this.synth.controlChange('keys', 0, 64, on ? 127 : 0);
    this.synth.controlChange('keys', 1, 64, on ? 127 : 0);
    this.onStateChange?.();
  }

  setPitchBend(val14Bit) {
    this.synth.pitchBend('keys', 0, val14Bit);
    if (this.right2Enabled) this.synth.pitchBend('keys', 1, val14Bit);
  }

  setModulation(val127) {
    this.synth.controlChange('keys', 0, 1, val127);
    if (this.right2Enabled) this.synth.controlChange('keys', 1, 1, val127);
  }

  _ensureAudioSync() {
    this.synth.dsp.unlockSync();
    if (!this.synth.sf2Loaded) {
      this.synth.init().then((ok) => {
        if (ok) {
          this.synth.controlChange('keys', 0, 0, this.right1Bank);
          this.synth.programChange('keys', 0, this.right1Prog);
          this.synth.controlChange('keys', 1, 0, this.right2Bank);
          this.synth.programChange('keys', 1, this.right2Prog);
        }
      });
    } else {
      this.synth.controlChange('keys', 0, 0, this.right1Bank);
      this.synth.programChange('keys', 0, this.right1Prog);
      this.synth.controlChange('keys', 1, 0, this.right2Bank);
      this.synth.programChange('keys', 1, this.right2Prog);
    }
  }

  pressNote(rawMidi, velocity = 104) {
    if (this.heldKeys.has(rawMidi)) return;
    this.heldKeys.add(rawMidi);
    this._highlightKey(rawMidi, true);

    this._ensureAudioSync();

    const sounded = Math.max(12, Math.min(120, rawMidi + this.octaveShift * 12 + this.transpose));

    if (this.splitEnabled && rawMidi < this.splitNote) {
      this.leftZoneNotes.add(rawMidi);
      const chord = detectChordFromNotes(this.leftZoneNotes);
      if (chord) {
        this.arranger.setChord(chord.root, chord.type);
        this.onChordDetected?.(chord.label);
      }
      // Also play subtle left-hand bass/warmth if arranger is stopped
      if (!this.arranger.isPlaying) {
        this.synth.noteOn('keys', 0, sounded, Math.round(velocity * 0.75));
      }
      return;
    }

    this.synth.noteOn('keys', 0, sounded, velocity);
    if (this.right2Enabled) {
      this.synth.noteOn('keys', 1, sounded, Math.round(velocity * 0.72));
    }
  }

  releaseNote(rawMidi) {
    if (!this.heldKeys.has(rawMidi)) return;
    this.heldKeys.delete(rawMidi);
    this._highlightKey(rawMidi, false);

    const sounded = Math.max(12, Math.min(120, rawMidi + this.octaveShift * 12 + this.transpose));
    this.leftZoneNotes.delete(rawMidi);
    this.synth.noteOff('keys', 0, sounded);
    if (this.right2Enabled) {
      this.synth.noteOff('keys', 1, sounded);
    }
  }

  _highlightKey(midi, active) {
    const el = this.container.querySelector(`[data-midi="${midi}"]`);
    if (el) el.classList.toggle('active', active);
  }

  _render() {
    const startMidi = (this.baseOctave + 1) * 12; // C3 = 48
    const whiteKeys = [];
    const blackKeys = [];

    let whiteIdx = 0;
    for (let i = 0; i < this.numKeys; i++) {
      const midi = startMidi + i;
      const pc = midi % 12;
      const isBlack = BLACK_CLASSES.has(pc);
      const isSplitZone = this.splitEnabled && midi < this.splitNote;
      const label = pc === 0 ? `C${Math.floor(midi / 12) - 1 + this.octaveShift}` : '';

      if (!isBlack) {
        whiteKeys.push({ midi, whiteIdx, isSplitZone, label });
        whiteIdx++;
      } else {
        blackKeys.push({ midi, leftWhiteIdx: whiteIdx - 1, isSplitZone });
      }
    }

    const totalWhites = whiteKeys.length;
    const whiteHtml = whiteKeys
      .map(
        (k) => `<div class="kb-key kb-white ${k.isSplitZone ? 'split-left' : ''}" data-midi="${k.midi}">
          ${k.label ? `<span class="kb-note-label">${k.label}</span>` : ''}
        </div>`
      )
      .join('');

    const blackHtml = blackKeys
      .map((k) => {
        const leftPct = ((k.leftWhiteIdx + 0.68) / totalWhites) * 100;
        const widthPct = (0.62 / totalWhites) * 100;
        return `<div class="kb-key kb-black ${k.isSplitZone ? 'split-left' : ''}" data-midi="${k.midi}" style="left:${leftPct}%;width:${widthPct}%"></div>`;
      })
      .join('');

    this.container.innerHTML = `
      <div class="kb-bed">
        <div class="kb-whites">${whiteHtml}</div>
        <div class="kb-blacks">${blackHtml}</div>
      </div>
    `;

    const bed = this.container.querySelector('.kb-bed');
    bed.addEventListener('contextmenu', (e) => e.preventDefault());
    bed.addEventListener('selectstart', (e) => e.preventDefault());
    const noteFromEvent = (e) => {
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const keyEl = target?.closest('.kb-key');
      if (!keyEl) return null;
      const rect = keyEl.getBoundingClientRect();
      const relY = Math.max(0.2, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
      const vel = Math.round(70 + relY * 52);
      return { midi: parseInt(keyEl.dataset.midi, 10), vel };
    };

    const isNoteHeldByOtherPointer = (midi, excludePointerId) => {
      for (const [pid, m] of this._pointerNotes.entries()) {
        if (pid !== excludePointerId && m === midi) return true;
      }
      return false;
    };

    bed.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.synth.dsp.unlockSync();
      try { bed.setPointerCapture(e.pointerId); } catch {}
      const hit = noteFromEvent(e);
      if (hit) {
        this._pointerNotes.set(e.pointerId, hit.midi);
        this.pressNote(hit.midi, hit.vel);
      }
    });

    bed.addEventListener('pointermove', (e) => {
      if (!this._pointerNotes.has(e.pointerId)) return;
      const prevMidi = this._pointerNotes.get(e.pointerId);
      const hit = noteFromEvent(e);
      if (hit && hit.midi !== prevMidi) {
        if (prevMidi != null && !isNoteHeldByOtherPointer(prevMidi, e.pointerId)) {
          this.releaseNote(prevMidi);
        }
        this._pointerNotes.set(e.pointerId, hit.midi);
        this.pressNote(hit.midi, hit.vel);
      }
    });

    const releasePointer = (e) => {
      const midi = this._pointerNotes.get(e.pointerId);
      this._pointerNotes.delete(e.pointerId);
      if (midi != null && !isNoteHeldByOtherPointer(midi, e.pointerId)) {
        this.releaseNote(midi);
      }
    };
    bed.addEventListener('pointerup', releasePointer);
    bed.addEventListener('pointercancel', releasePointer);
  }

  _bindGlobalEvents() {
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.code === 'Space') {
        e.preventDefault();
        this.setSustain(true);
        return;
      }
      const midi = QWERTY_MAP[e.code];
      if (midi != null) {
        e.preventDefault();
        this.pressNote(midi, 104);
      }
    });

    window.addEventListener('keyup', (e) => {
      if (e.code === 'Space') {
        this.setSustain(false);
        return;
      }
      const midi = QWERTY_MAP[e.code];
      if (midi != null) {
        this.releaseNote(midi);
      }
    });
  }
}
