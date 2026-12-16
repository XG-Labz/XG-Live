/**
 * Clean-room JavaScript port of Yamaha Style (.sty, .prs, .bcs, .sst, .mid)
 * SFF1 / SFF2 parser & real-time ChordTranspositionEngine.
 */

export const SECTION_ORDER = [
  'intro1', 'intro2', 'intro3',
  'mainA', 'mainB', 'mainC', 'mainD',
  'fillInAA', 'fillInBB', 'fillInCC', 'fillInDD', 'fillInBreak',
  'ending1', 'ending2', 'ending3',
];

export const SECTION_LABELS = {
  intro1: 'Intro 1',
  intro2: 'Intro 2',
  intro3: 'Intro 3',
  intro4: 'Intro 4',
  mainA: 'Main A',
  mainB: 'Main B',
  mainC: 'Main C',
  mainD: 'Main D',
  fillInAA: 'Fill A',
  fillInBB: 'Fill B',
  fillInCC: 'Fill C',
  fillInDD: 'Fill D',
  fillInBreak: 'Break',
  ending1: 'Ending 1',
  ending2: 'Ending 2',
  ending3: 'Ending 3',
  ending4: 'Ending 4',
};

export const STYLE_CHANNELS = [
  { ch: 8, name: 'Rhy 1' },
  { ch: 9, name: 'Rhy 2' },
  { ch: 10, name: 'Bass' },
  { ch: 11, name: 'Chord 1' },
  { ch: 12, name: 'Chord 2' },
  { ch: 13, name: 'Pad' },
  { ch: 14, name: 'Phrase 1' },
  { ch: 15, name: 'Phrase 2' },
];

export const CHORD_ROOTS = [
  { semitones: 0, label: 'C' },
  { semitones: 1, label: 'C#' },
  { semitones: 2, label: 'D' },
  { semitones: 3, label: 'Eb' },
  { semitones: 4, label: 'E' },
  { semitones: 5, label: 'F' },
  { semitones: 6, label: 'F#' },
  { semitones: 7, label: 'G' },
  { semitones: 8, label: 'Ab' },
  { semitones: 9, label: 'A' },
  { semitones: 10, label: 'Bb' },
  { semitones: 11, label: 'B' },
];

export const CHORD_TYPES = [
  { id: 'major', short: 'Maj', name: 'Major' },
  { id: 'minor', short: 'Min', name: 'Minor' },
  { id: 'dom7', short: '7', name: 'Dominant 7th' },
  { id: 'maj7', short: 'Maj7', name: 'Major 7th' },
  { id: 'min7', short: 'm7', name: 'Minor 7th' },
  { id: 'dim', short: 'Dim', name: 'Diminished' },
  { id: 'aug', short: 'Aug', name: 'Augmented' },
  { id: 'sus4', short: 'Sus4', name: 'Suspended 4th' },
  { id: 'dom7sus4', short: '7sus4', name: '7th Suspended 4th' },
  { id: 'min7b5', short: 'm7b5', name: 'Half Diminished' },
];

export function isDrumChannel(ch) {
  return ch === 8 || ch === 9;
}

export function sectionCategory(type) {
  if (type.startsWith('intro')) return 'intro';
  if (type.startsWith('main')) return 'main';
  if (type.startsWith('fill')) return 'fill';
  if (type.startsWith('ending')) return 'ending';
  return 'other';
}

export function returnMainFor(type) {
  if (type === 'fillInAA') return 'mainA';
  if (type === 'fillInBB') return 'mainB';
  if (type === 'fillInCC') return 'mainC';
  if (type === 'fillInDD') return 'mainD';
  return 'mainA';
}

export function fillForMain(mainType) {
  if (mainType === 'mainA') return 'fillInAA';
  if (mainType === 'mainB') return 'fillInBB';
  if (mainType === 'mainC') return 'fillInCC';
  if (mainType === 'mainD') return 'fillInDD';
  return 'fillInAA';
}

function sectionFromMarker(marker) {
  const c = marker.trim().toLowerCase();
  if (c.includes('intro a') || c.includes('intro 1') || c.includes('intro_a')) return 'intro1';
  if (c.includes('intro b') || c.includes('intro 2') || c.includes('intro_b')) return 'intro2';
  if (c.includes('intro c') || c.includes('intro 3') || c.includes('intro_c')) return 'intro3';
  if (c.includes('intro d') || c.includes('intro 4') || c.includes('intro_d')) return 'intro4';

  if (c.includes('main a') || c.includes('main 1') || c.includes('main_a')) return 'mainA';
  if (c.includes('main b') || c.includes('main 2') || c.includes('main_b')) return 'mainB';
  if (c.includes('main c') || c.includes('main 3') || c.includes('main_c')) return 'mainC';
  if (c.includes('main d') || c.includes('main 4') || c.includes('main_d')) return 'mainD';

  if (c.includes('fill in aa') || c.includes('fill aa') || c.includes('fill a')) return 'fillInAA';
  if (c.includes('fill in bb') || c.includes('fill bb') || c.includes('fill b')) return 'fillInBB';
  if (c.includes('fill in cc') || c.includes('fill cc') || c.includes('fill c')) return 'fillInCC';
  if (c.includes('fill in dd') || c.includes('fill dd') || c.includes('fill d')) return 'fillInDD';
  if (c.includes('fill in ba') || c.includes('fill ba') || c.includes('break')) return 'fillInBreak';

  if (c.includes('ending a') || c.includes('ending 1') || c.includes('ending_a')) return 'ending1';
  if (c.includes('ending b') || c.includes('ending 2') || c.includes('ending_b')) return 'ending2';
  if (c.includes('ending c') || c.includes('ending 3') || c.includes('ending_c')) return 'ending3';
  if (c.includes('ending d') || c.includes('ending 4') || c.includes('ending_d')) return 'ending4';
  return null;
}

export function transposePitch(channel, originalPitch, targetRootSemitones, targetType) {
  if (isDrumChannel(channel)) return originalPitch;

  const originalDegree = originalPitch % 12;
  const octave = Math.floor(originalPitch / 12);
  let transposedDegree = originalDegree;

  switch (originalDegree) {
    case 4: // Maj 3rd (E)
      if (['minor', 'min7', 'dim', 'min7b5'].includes(targetType)) {
        transposedDegree = 3;
      } else if (['sus4', 'dom7sus4'].includes(targetType)) {
        transposedDegree = 5;
      }
      break;
    case 7: // P5 (G)
      if (['dim', 'min7b5'].includes(targetType)) {
        transposedDegree = 6;
      } else if (targetType === 'aug') {
        transposedDegree = 8;
      }
      break;
    case 9: // Maj 6th (A)
      if (['minor', 'min7'].includes(targetType)) {
        transposedDegree = 8;
      } else if (targetType === 'min7b5') {
        transposedDegree = 10;
      }
      break;
    case 11: // Maj 7th (B)
      if (['minor', 'min7', 'dom7', 'dom7sus4', 'min7b5'].includes(targetType)) {
        transposedDegree = 10;
      } else if (targetType === 'dim') {
        transposedDegree = 9;
      }
      break;
  }

  let rootShift = targetRootSemitones;
  if (rootShift > 6) rootShift -= 12;

  const newPitch = octave * 12 + transposedDegree + rootShift;
  return Math.max(12, Math.min(120, newPitch));
}

class ByteReader {
  constructor(u8) {
    this.u8 = u8;
    this.offset = 0;
  }
  get remaining() {
    return this.u8.length - this.offset;
  }
  peek() {
    return this.u8[this.offset];
  }
  u8Read() {
    return this.u8[this.offset++];
  }
  u16() {
    const v = (this.u8[this.offset] << 8) | this.u8[this.offset + 1];
    this.offset += 2;
    return v >>> 0;
  }
  u32() {
    const v =
      (this.u8[this.offset] << 24) |
      (this.u8[this.offset + 1] << 16) |
      (this.u8[this.offset + 2] << 8) |
      this.u8[this.offset + 3];
    this.offset += 4;
    return v >>> 0;
  }
  bytes(len) {
    const end = Math.min(this.u8.length, this.offset + len);
    const slice = this.u8.subarray(this.offset, end);
    this.offset = end;
    return slice;
  }
  skip(len) {
    this.offset = Math.min(this.u8.length, this.offset + len);
  }
  string(len) {
    const b = this.bytes(len);
    return String.fromCharCode(...b);
  }
  vlq() {
    let val = 0;
    while (this.remaining > 0) {
      const b = this.u8Read();
      val = (val << 7) | (b & 0x7F);
      if ((b & 0x80) === 0) break;
    }
    return val;
  }
}

function dataLengthForStatus(status) {
  const cmd = status & 0xF0;
  if (cmd === 0xC0 || cmd === 0xD0) return 1;
  return 2;
}

function findMthd(data) {
  for (let i = 0; i <= data.length - 4; i++) {
    if (data[i] === 0x4D && data[i + 1] === 0x54 && data[i + 2] === 0x68 && data[i + 3] === 0x64) {
      return i;
    }
  }
  return -1;
}

export function parseStyFile(arrayBuffer, fileName = 'Style.sty') {
  const data = new Uint8Array(arrayBuffer);
  const mthdOffset = findMthd(data);
  if (mthdOffset === -1) {
    throw new Error('Not a valid Yamaha Style or MIDI file (MThd header missing).');
  }

  const reader = new ByteReader(data);
  reader.offset = mthdOffset + 4;
  const headerLen = reader.u32();
  reader.u16(); // format
  const numTracks = reader.u16();
  const ppq = reader.u16() || 480;
  if (headerLen > 6) reader.skip(headerLen - 6);

  let initialTempoBpm = 120;
  let hasSetTempo = false;
  let timeSigNum = 4;
  let timeSigDenom = 4;
  let formatVersion = 'SFF1';

  const allEvents = [];
  const preambleEvents = [];

  for (let t = 0; t < numTracks; t++) {
    if (reader.remaining < 8) break;
    const chunkName = reader.string(4);
    const length = reader.u32();
    if (chunkName !== 'MTrk') {
      reader.skip(length);
      continue;
    }

    const trackBytes = reader.bytes(length);
    const tr = new ByteReader(trackBytes);
    let currentTick = 0;
    let runningStatus = 0;

    while (tr.remaining > 0) {
      currentTick += tr.vlq();
      if (tr.remaining === 0) break;

      let status = tr.peek();
      if (status < 0x80) {
        status = runningStatus;
      } else {
        tr.u8Read();
        if (status < 0xF0) runningStatus = status;
      }

      if (status === 0xFF) {
        const type = tr.u8Read();
        const len = tr.vlq();
        const payload = tr.bytes(len);

        if (type === 0x51 && payload.length >= 3) {
          const micros = (payload[0] << 16) | (payload[1] << 8) | payload[2];
          if (micros > 0 && !hasSetTempo) {
            initialTempoBpm = Math.max(40, Math.min(300, Math.round(60000000 / micros)));
            hasSetTempo = true;
          }
        } else if (type === 0x58 && payload.length >= 1) {
          timeSigNum = payload[0] || 4;
          if (payload.length > 1) timeSigDenom = 1 << payload[1];
        } else if (type === 0x06 || type === 0x01 || type === 0x03) {
          const text = new TextDecoder('latin1').decode(payload).trim();
          if (text.toUpperCase().includes('SFF2')) formatVersion = 'SFF2';
          allEvents.push({ tick: currentTick, bytes: null, marker: text });
        }
        continue;
      }

      if (status === 0xF0 || status === 0xF7) {
        const len = tr.vlq();
        const payload = tr.bytes(len);
        const sysex = new Uint8Array([status, ...payload]);
        if (currentTick < ppq * 4) {
          preambleEvents.push({ tick: 0, bytes: sysex });
        }
        allEvents.push({ tick: currentTick, bytes: sysex, marker: null });
        continue;
      }

      const dLen = dataLengthForStatus(status);
      const bytes = new Uint8Array(1 + dLen);
      bytes[0] = status;
      for (let i = 0; i < dLen && tr.remaining > 0; i++) {
        bytes[1 + i] = tr.u8Read();
      }

      const cmd = status & 0xF0;
      if (currentTick < ppq * 4 && (cmd === 0xC0 || cmd === 0xB0)) {
        preambleEvents.push({ tick: 0, bytes });
      }
      allEvents.push({ tick: currentTick, bytes, marker: null });
    }
  }

  allEvents.sort((a, b) => a.tick - b.tick);

  // Discover section markers
  const rawMarkerIndices = [];
  for (let i = 0; i < allEvents.length; i++) {
    const m = allEvents[i].marker;
    if (!m) continue;
    const up = m.toUpperCase();
    if (up.startsWith('SFF') || up === 'SINT') continue;
    if (sectionFromMarker(m)) rawMarkerIndices.push(i);
  }

  const markerIndices = [];
  for (const idx of rawMarkerIndices) {
    if (markerIndices.length > 0) {
      const prevIdx = markerIndices[markerIndices.length - 1];
      if (allEvents[prevIdx].tick === allEvents[idx].tick) {
        if (allEvents[prevIdx].marker.startsWith('fn:') && !allEvents[idx].marker.startsWith('fn:')) {
          markerIndices[markerIndices.length - 1] = idx;
        }
        continue;
      }
    }
    markerIndices.push(idx);
  }

  const sections = {};
  const beatsPerBar = timeSigNum > 0 ? timeSigNum : 4;
  const ticksPerBar = ppq * beatsPerBar;
  const maxTick = allEvents.length ? allEvents[allEvents.length - 1].tick : ticksPerBar;

  if (markerIndices.length === 0) {
    // Fallback: treat entire file as Main A
    const rawDur = Math.max(ticksPerBar, maxTick);
    const bars = Math.max(1, Math.round(rawDur / ticksPerBar));
    const alignedDur = bars * ticksPerBar;
    const events = allEvents
      .filter((e) => e.bytes)
      .map((e) => ({ tick: e.tick, bytes: e.bytes }));
    sections.mainA = {
      type: 'mainA',
      name: 'Main A',
      startTick: 0,
      endTick: alignedDur,
      durationTicks: alignedDur,
      barCount: bars,
      events,
    };
  } else {
    for (let i = 0; i < markerIndices.length; i++) {
      const startIdx = markerIndices[i];
      const startEv = allEvents[startIdx];
      const type = sectionFromMarker(startEv.marker);
      if (!type || sections[type]) continue;

      const startTick = startEv.tick;
      const nextTick = i + 1 < markerIndices.length ? allEvents[markerIndices[i + 1]].tick : maxTick + 1;
      const rawDur = Math.max(ticksPerBar, nextTick - startTick);
      const bars = Math.max(1, Math.round(rawDur / ticksPerBar));
      const alignedDur = bars * ticksPerBar;

      const events = [];
      for (let j = startIdx; j < allEvents.length; j++) {
        const ev = allEvents[j];
        if (ev.tick >= nextTick && i + 1 < markerIndices.length) break;
        if (!ev.bytes) continue;
        const relTick = ev.tick - startTick;
        if (relTick >= 0 && relTick < alignedDur) {
          events.push({ tick: relTick, bytes: ev.bytes });
        }
      }

      sections[type] = {
        type,
        name: SECTION_LABELS[type] || startEv.marker,
        startTick,
        endTick: startTick + alignedDur,
        durationTicks: alignedDur,
        barCount: bars,
        events,
      };
    }
  }

  return {
    kind: 'sty',
    name: fileName.replace(/\.(sty|prs|bcs|sst|fps|mid)$/i, ''),
    formatVersion,
    ppq,
    initialTempoBpm,
    timeSignatureNumerator: timeSigNum,
    timeSignatureDenominator: timeSigDenom,
    sections,
    preambleEvents,
    rawByteLength: data.length,
  };
}
