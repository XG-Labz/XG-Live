/**
 * Original Built-in Demo Styles (.sty & .aus) + Procedural Multipad Loops.
 * 100% clean-room synthesized in-memory — zero third-party copyrighted audio.
 */
import { SECTION_LABELS } from './styParser.js';

function makeStyNoteEvents(notes) {
  const events = [];
  for (const n of notes) {
    events.push({ tick: n.tick, bytes: new Uint8Array([0x90 | n.ch, n.note, n.vel ?? 100]) });
    events.push({ tick: n.tick + (n.dur ?? 120), bytes: new Uint8Array([0x80 | n.ch, n.note, 0]) });
  }
  events.sort((a, b) => a.tick - b.tick);
  return events;
}

function buildStyDemo({ name, bpm, bassProg, chordProg, padProg, groove }) {
  const ppq = 480;
  const ticksPerBar = ppq * 4;

  const preambleEvents = [
    { tick: 0, bytes: new Uint8Array([0xC0 | 10, bassProg]) },
    { tick: 0, bytes: new Uint8Array([0xC0 | 11, chordProg]) },
    { tick: 0, bytes: new Uint8Array([0xC0 | 12, chordProg]) },
    { tick: 0, bytes: new Uint8Array([0xC0 | 13, padProg]) },
    { tick: 0, bytes: new Uint8Array([0xC0 | 14, 81]) },
    { tick: 0, bytes: new Uint8Array([0xB0 | 9, 7, 110]) },
    { tick: 0, bytes: new Uint8Array([0xB0 | 10, 7, 105]) },
    { tick: 0, bytes: new Uint8Array([0xB0 | 11, 7, 92]) },
    { tick: 0, bytes: new Uint8Array([0xB0 | 13, 7, 78]) },
  ];

  const makeMainSection = (type, intensity) => {
    const bars = 2;
    const notes = [];
    for (let b = 0; b < bars; b++) {
      const base = b * ticksPerBar;
      // Drums (ch 9): 36=Kick, 38=Snare, 42=Closed HH, 46=Open HH, 49=Crash
      if (b === 0 && intensity >= 3) {
        notes.push({ tick: base, ch: 9, note: 49, vel: 95, dur: 240 });
      }
      for (let step = 0; step < 8; step++) {
        const t = base + step * (ppq / 2);
        const hat = groove === 'latin' ? (step % 2 === 0 ? 42 : 54) : (intensity >= 3 && step === 7 ? 46 : 42);
        notes.push({ tick: t, ch: 9, note: hat, vel: step % 2 === 0 ? 85 : 62, dur: 100 });

        if (groove === 'ballad') {
          if (step === 0 || step === 5) notes.push({ tick: t, ch: 9, note: 36, vel: 96, dur: 120 });
          if (step === 4) notes.push({ tick: t, ch: 9, note: 38, vel: 84, dur: 120 });
        } else if (groove === 'latin') {
          if (step === 0 || step === 3 || step === 6) notes.push({ tick: t, ch: 9, note: 36, vel: 105, dur: 120 });
          if (step === 2 || step === 5) notes.push({ tick: t, ch: 9, note: 37, vel: 88, dur: 100 });
          if (intensity >= 2 && (step === 1 || step === 4 || step === 7)) {
            notes.push({ tick: t, ch: 8, note: 62, vel: 82, dur: 100 });
          }
        } else {
          // 8-beat pop
          if (step === 0 || step === 3 || (intensity >= 2 && step === 5)) {
            notes.push({ tick: t, ch: 9, note: 36, vel: 108, dur: 120 });
          }
          if (step === 2 || step === 6) {
            notes.push({ tick: t, ch: 9, note: 38, vel: 98, dur: 120 });
          }
        }
      }

      // Bass (ch 10) in C Major
      notes.push({ tick: base, ch: 10, note: 36, vel: 105, dur: ppq * 1.5 });
      notes.push({ tick: base + ppq * 1.5, ch: 10, note: 43, vel: 90, dur: ppq * 0.5 });
      notes.push({ tick: base + ppq * 2, ch: 10, note: 36, vel: 102, dur: ppq });
      if (intensity >= 2) {
        notes.push({ tick: base + ppq * 3, ch: 10, note: 40, vel: 88, dur: ppq * 0.8 });
      }

      // Chord 1 (ch 11)
      const chordHits = intensity >= 2 ? [0, ppq * 1.5, ppq * 2, ppq * 3.5] : [0, ppq * 2];
      for (const hit of chordHits) {
        for (const p of [60, 64, 67]) {
          notes.push({ tick: base + hit, ch: 11, note: p, vel: 74 + intensity * 5, dur: ppq * 0.9 });
        }
      }

      // Pad (ch 13) on Main B/C/D
      if (intensity >= 2) {
        for (const p of [60, 64, 67, 72]) {
          notes.push({ tick: base, ch: 13, note: p, vel: 64, dur: ticksPerBar - 40 });
        }
      }
    }

    return {
      type,
      name: SECTION_LABELS[type],
      startTick: 0,
      endTick: bars * ticksPerBar,
      durationTicks: bars * ticksPerBar,
      barCount: bars,
      events: makeStyNoteEvents(notes),
    };
  };

  const makeFill = (type, isBreak = false) => {
    const notes = [];
    if (isBreak) {
      notes.push({ tick: 0, ch: 9, note: 49, vel: 105, dur: 240 });
      notes.push({ tick: 0, ch: 9, note: 36, vel: 110, dur: 120 });
      notes.push({ tick: ppq * 3.5, ch: 9, note: 38, vel: 100, dur: 120 });
    } else {
      const toms = [48, 47, 45, 43];
      for (let i = 0; i < 4; i++) {
        notes.push({ tick: i * ppq, ch: 9, note: 36, vel: 102, dur: 120 });
        notes.push({ tick: i * ppq + ppq / 2, ch: 9, note: toms[i], vel: 96, dur: 140 });
      }
      notes.push({ tick: ppq * 3.75, ch: 9, note: 38, vel: 112, dur: 100 });
    }
    return {
      type,
      name: SECTION_LABELS[type],
      startTick: 0,
      endTick: ticksPerBar,
      durationTicks: ticksPerBar,
      barCount: 1,
      events: makeStyNoteEvents(notes),
    };
  };

  const makeIntroOrEnding = (type, isEnding) => {
    const bars = 2;
    const notes = [];
    for (let b = 0; b < bars; b++) {
      const base = b * ticksPerBar;
      for (let beat = 0; beat < 4; beat++) {
        notes.push({ tick: base + beat * ppq, ch: 9, note: beat === 0 ? 36 : 42, vel: 90, dur: 120 });
      }
      for (const p of [60, 64, 67]) {
        notes.push({ tick: base, ch: 11, note: p, vel: 84, dur: ticksPerBar - 60 });
      }
      notes.push({ tick: base, ch: 10, note: 36, vel: 100, dur: ticksPerBar - 60 });
    }
    if (isEnding) {
      notes.push({ tick: bars * ticksPerBar - ppq, ch: 9, note: 49, vel: 108, dur: 400 });
    }
    return {
      type,
      name: SECTION_LABELS[type],
      startTick: 0,
      endTick: bars * ticksPerBar,
      durationTicks: bars * ticksPerBar,
      barCount: bars,
      events: makeStyNoteEvents(notes),
    };
  };

  return {
    id: `demo-sty-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    kind: 'sty',
    name,
    category: groove === 'ballad' ? 'Worship' : groove === 'latin' ? 'Western' : 'Western',
    formatVersion: 'SFF1 Demo',
    ppq,
    initialTempoBpm: bpm,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    preambleEvents,
    sections: {
      intro1: makeIntroOrEnding('intro1', false),
      intro2: makeIntroOrEnding('intro2', false),
      intro3: makeIntroOrEnding('intro3', false),
      mainA: makeMainSection('mainA', 1),
      mainB: makeMainSection('mainB', 2),
      mainC: makeMainSection('mainC', 3),
      mainD: makeMainSection('mainD', 4),
      fillInAA: makeFill('fillInAA'),
      fillInBB: makeFill('fillInBB'),
      fillInCC: makeFill('fillInCC'),
      fillInDD: makeFill('fillInDD'),
      fillInBreak: makeFill('fillInBreak', true),
      ending1: makeIntroOrEnding('ending1', true),
      ending2: makeIntroOrEnding('ending2', true),
      ending3: makeIntroOrEnding('ending3', true),
    },
  };
}

/**
 * Synthesizes an original .aus AudioBuffer groove (clean-room PCM percussion)
 * so the user can test .aus Pitch-Lock playback immediately.
 */
function renderProceduralPercussionBuffer(audioCtx, bpm, bars, pattern) {
  const sr = audioCtx.sampleRate;
  const dur = (60 / bpm) * 4 * bars;
  const len = Math.floor(sr * dur);
  const buf = audioCtx.createBuffer(2, len, sr);
  const L = buf.getChannelData(0);
  const R = buf.getChannelData(1);

  const addKick = (tSec, amp = 0.85) => {
    const start = Math.floor(tSec * sr);
    const nLen = Math.floor(sr * 0.18);
    for (let i = 0; i < nLen && start + i < len; i++) {
      const t = i / sr;
      const f = 130 * Math.exp(-t * 28) + 46;
      const env = Math.exp(-t * 14);
      const s = Math.sin(2 * Math.PI * f * t) * env * amp;
      L[start + i] += s;
      R[start + i] += s;
    }
  };

  const addTabla = (tSec, pitchHz = 240, amp = 0.65) => {
    const start = Math.floor(tSec * sr);
    const nLen = Math.floor(sr * 0.22);
    for (let i = 0; i < nLen && start + i < len; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 16);
      const s = (Math.sin(2 * Math.PI * pitchHz * t) + 0.35 * Math.sin(2 * Math.PI * pitchHz * 1.5 * t)) * env * amp;
      L[start + i] += s * 0.9;
      R[start + i] += s * 1.05;
    }
  };

  const addShaker = (tSec, amp = 0.22) => {
    const start = Math.floor(tSec * sr);
    const nLen = Math.floor(sr * 0.055);
    for (let i = 0; i < nLen && start + i < len; i++) {
      const t = i / sr;
      const env = Math.exp(-t * 55);
      const s = (Math.random() * 2 - 1) * env * amp;
      L[start + i] += s * 1.05;
      R[start + i] += s * 0.85;
    }
  };

  const stepSec = 60 / bpm / 2; // 8th notes
  const totalSteps = bars * 8;
  for (let s = 0; s < totalSteps; s++) {
    const t = s * stepSec;
    const stepInBar = s % 8;
    if (pattern === 'kerwa') {
      if (stepInBar === 0 || stepInBar === 3 || stepInBar === 6) addKick(t, 0.85);
      if (stepInBar === 2 || stepInBar === 4 || stepInBar === 7) addTabla(t, stepInBar === 4 ? 260 : 220, 0.55);
      addShaker(t, stepInBar % 2 === 0 ? 0.24 : 0.14);
    } else if (pattern === 'fill') {
      addKick(t, 0.7);
      addTabla(t, 200 + stepInBar * 24, 0.65);
      addShaker(t, 0.22);
    } else {
      // shaker / dholak
      if (stepInBar === 0 || stepInBar === 4) addKick(t, 0.75);
      if (stepInBar === 2 || stepInBar === 6) addTabla(t, 240, 0.5);
      addShaker(t, 0.22);
    }
  }

  return buf;
}

export function createBuiltInStyDemos() {
  return [
    buildStyDemo({
      name: '8-Beat Pop Studio',
      bpm: 118,
      bassProg: 33, // Finger Bass
      chordProg: 1, // Bright Piano
      padProg: 89, // Warm Pad
      groove: 'pop',
    }),
    buildStyDemo({
      name: 'Worship Ballad 72',
      bpm: 72,
      bassProg: 32, // Acoustic Bass
      chordProg: 4, // E.Piano
      padProg: 49, // Strings
      groove: 'ballad',
    }),
    buildStyDemo({
      name: 'Latin Groove 108',
      bpm: 108,
      bassProg: 34, // Pick Bass
      chordProg: 25, // Steel Guitar
      padProg: 88, // New Age Pad
      groove: 'latin',
    }),
  ];
}

export function createBuiltInAusDemo(audioCtx) {
  const bpm = 100;
  const mainA = renderProceduralPercussionBuffer(audioCtx, bpm, 1, 'kerwa');
  const mainB = renderProceduralPercussionBuffer(audioCtx, bpm, 1, 'dholak');
  const fill = renderProceduralPercussionBuffer(audioCtx, bpm, 1, 'fill');

  return {
    id: 'demo-aus-kerwa-100',
    kind: 'aus',
    name: 'Acoustic Kerwa 100 (AUS)',
    category: 'Kerwa',
    formatVersion: 'AUS PCM Demo',
    initialTempoBpm: bpm,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    sections: {
      intro1: { type: 'intro1', name: 'Intro 1', audioBuffer: fill, barCount: 1 },
      mainA: { type: 'mainA', name: 'Main A', audioBuffer: mainA, barCount: 1 },
      mainB: { type: 'mainB', name: 'Main B', audioBuffer: mainB, barCount: 1 },
      mainC: { type: 'mainC', name: 'Main C', audioBuffer: mainA, barCount: 1 },
      mainD: { type: 'mainD', name: 'Main D', audioBuffer: mainB, barCount: 1 },
      fillInAA: { type: 'fillInAA', name: 'Fill A', audioBuffer: fill, barCount: 1 },
      fillInBB: { type: 'fillInBB', name: 'Fill B', audioBuffer: fill, barCount: 1 },
      fillInCC: { type: 'fillInCC', name: 'Fill C', audioBuffer: fill, barCount: 1 },
      fillInDD: { type: 'fillInDD', name: 'Fill D', audioBuffer: fill, barCount: 1 },
      fillInBreak: { type: 'fillInBreak', name: 'Break', audioBuffer: fill, barCount: 1 },
      ending1: { type: 'ending1', name: 'Ending 1', audioBuffer: fill, barCount: 1 },
    },
  };
}

export function createProceduralPadLoop(audioCtx, padIndex) {
  const patterns = ['kerwa', 'dholak', 'fill', 'kerwa', 'dholak', 'fill', 'kerwa', 'dholak'];
  return renderProceduralPercussionBuffer(audioCtx, 120, 1, patterns[padIndex % patterns.length]);
}
