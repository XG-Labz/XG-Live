/**
 * Clean-room Yamaha .AUS (Audio Style) Parser:
 * Scans .aus binary containers for embedded RIFF/WAVE audio chunks and maps
 * section markers/labels (Intro 1-3, Main A-D, Fill A-D, Break, Ending 1-3)
 * to decoded AudioBuffers.
 *
 * Also supports building an .aus-style object from a folder/multi-selection of WAV/MP3 files
 * named with section keywords (e.g. "Main A.wav", "Intro 1.wav", "Fill A.wav").
 */
import { SECTION_LABELS, SECTION_ORDER } from './styParser.js';

function guessSectionFromText(text) {
  const s = text.toLowerCase();
  if (/intro[\s_-]*(1|a)/.test(s)) return 'intro1';
  if (/intro[\s_-]*(2|b)/.test(s)) return 'intro2';
  if (/intro[\s_-]*(3|c)/.test(s)) return 'intro3';
  if (/main[\s_-]*(a|1)/.test(s)) return 'mainA';
  if (/main[\s_-]*(b|2)/.test(s)) return 'mainB';
  if (/main[\s_-]*(c|3)/.test(s)) return 'mainC';
  if (/main[\s_-]*(d|4)/.test(s)) return 'mainD';
  if (/fill[\s_-]*(in)?[\s_-]*(aa|a|1)/.test(s)) return 'fillInAA';
  if (/fill[\s_-]*(in)?[\s_-]*(bb|b|2)/.test(s)) return 'fillInBB';
  if (/fill[\s_-]*(in)?[\s_-]*(cc|c|3)/.test(s)) return 'fillInCC';
  if (/fill[\s_-]*(in)?[\s_-]*(dd|d|4)/.test(s)) return 'fillInDD';
  if (/break|fill[\s_-]*(in)?[\s_-]*ba/.test(s)) return 'fillInBreak';
  if (/ending[\s_-]*(1|a)/.test(s)) return 'ending1';
  if (/ending[\s_-]*(2|b)/.test(s)) return 'ending2';
  if (/ending[\s_-]*(3|c)/.test(s)) return 'ending3';
  return null;
}

function guessBpmFromName(name) {
  const m = name.match(/\b([4-9]\d|[12]\d\d)\s*(?:bpm)?\b/i);
  if (m) {
    const val = parseInt(m[1], 10);
    if (val >= 40 && val <= 260) return val;
  }
  return 100;
}

function findRiffWaveChunks(u8) {
  const chunks = [];
  for (let i = 0; i <= u8.length - 12; i++) {
    if (
      u8[i] === 0x52 && u8[i + 1] === 0x49 && u8[i + 2] === 0x46 && u8[i + 3] === 0x46 && // RIFF
      u8[i + 8] === 0x57 && u8[i + 9] === 0x41 && u8[i + 10] === 0x56 && u8[i + 11] === 0x45 // WAVE
    ) {
      const size =
        (u8[i + 4]) |
        (u8[i + 5] << 8) |
        (u8[i + 6] << 16) |
        (u8[i + 7] << 24);
      const totalLen = (size >>> 0) + 8;
      if (totalLen >= 44 && i + totalLen <= u8.length) {
        // Look backwards up to 96 bytes for an ASCII section label
        const labelStart = Math.max(0, i - 96);
        const preText = new TextDecoder('latin1').decode(u8.subarray(labelStart, i));
        chunks.push({ offset: i, length: totalLen, preText });
        i += totalLen - 1;
      }
    }
  }
  return chunks;
}

export async function parseAusFile(arrayBuffer, fileName = 'AudioStyle.aus', audioCtx) {
  const u8 = new Uint8Array(arrayBuffer);
  const chunks = findRiffWaveChunks(u8);
  const initialTempoBpm = guessBpmFromName(fileName);
  const sections = {};

  if (chunks.length === 0) {
    // Try decoding the whole buffer directly in case it is a raw WAV/MP3 renamed .aus
    try {
      const buf = await audioCtx.decodeAudioData(arrayBuffer.slice(0));
      const bars = Math.max(1, Math.round((buf.duration * initialTempoBpm) / (60 * 4)));
      sections.mainA = {
        type: 'mainA',
        name: 'Main A',
        audioBuffer: buf,
        barCount: bars,
      };
    } catch {
      throw new Error(
        'No embedded PCM/RIFF audio sections found in this .aus file. (Encrypted/proprietary containers are not supported.)'
      );
    }
  } else {
    let fallbackIdx = 0;
    const defaultOrder = [
      'intro1', 'mainA', 'mainB', 'mainC', 'mainD',
      'fillInAA', 'fillInBB', 'fillInCC', 'fillInDD', 'fillInBreak',
      'ending1', 'ending2', 'ending3', 'intro2', 'intro3',
    ];

    for (const chunk of chunks) {
      let type = guessSectionFromText(chunk.preText);
      if (!type || sections[type]) {
        while (fallbackIdx < defaultOrder.length && sections[defaultOrder[fallbackIdx]]) {
          fallbackIdx++;
        }
        type = defaultOrder[fallbackIdx] || null;
      }
      if (!type) break;

      try {
        const wavSlice = arrayBuffer.slice(chunk.offset, chunk.offset + chunk.length);
        const audioBuffer = await audioCtx.decodeAudioData(wavSlice);
        const bars = Math.max(1, Math.round((audioBuffer.duration * initialTempoBpm) / (60 * 4)));
        sections[type] = {
          type,
          name: SECTION_LABELS[type] || type,
          audioBuffer,
          barCount: bars,
        };
      } catch {
        // Skip unreadable chunk
      }
    }
  }

  if (Object.keys(sections).length === 0) {
    throw new Error('Could not decode any audio sections from this .aus file.');
  }

  return {
    kind: 'aus',
    name: fileName.replace(/\.(aus|wav|mp3)$/i, ''),
    formatVersion: 'AUS PCM',
    initialTempoBpm,
    timeSignatureNumerator: 4,
    timeSignatureDenominator: 4,
    sections,
    rawByteLength: u8.length,
    availableSections: SECTION_ORDER.filter((s) => sections[s]),
  };
}
