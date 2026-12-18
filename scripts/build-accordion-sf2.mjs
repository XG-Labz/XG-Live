/**
 * Generates public/soundfonts/patches/Accordion.sf2:
 *   program 21 = Musette (three detuned reeds), program 23 = Accordion (single reed).
 * TimGM6mb's accordion uses 5-60 sample loops that sound flute-like and drift flat,
 * so these presets override it. Run: node scripts/build-accordion-sf2.mjs
 */
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SAMPLE_RATE = 44100;
export const ROOT_KEYS = Array.from({ length: 16 }, (_, i) => 36 + i * 4); // C2..C7
const LOOP_SECONDS = 0.1;
const GUARD = 8;
const SF_PAD = 46;
const PEAK = 0.45;

// SF2 generator ids
const GEN = { pan: 17, attack: 34, release: 38, instrument: 41, keyRange: 43,
  attenuation: 48, fineTune: 52, sampleId: 53, sampleModes: 54, rootKey: 58 };

/** Musette beating comes from reeds tuned around the true pitch. */
export const PRESETS = [
  { name: 'Musette', program: 21, reeds: [
    { cents: 0, pan: 0, attenuation: 60 },
    { cents: 13, pan: 220, attenuation: 85 },
    { cents: -11, pan: -220, attenuation: 85 },
  ] },
  { name: 'Accordion', program: 23, reeds: [{ cents: 0, pan: 0, attenuation: 20 }] },
];

const keyToHz = (key) => 440 * 2 ** ((key - 69) / 12);

function seededRandom(seed) {
  let s = seed;
  return () => (s = (s * 48271) % 2147483647) / 2147483647;
}

/** Band-limited reed tone holding a whole number of cycles, so it loops seamlessly. */
export function buildSample(rootKey) {
  const target = keyToHz(rootKey);
  const cycles = Math.max(1, Math.round(target * LOOP_SECONDS));
  const loopLength = Math.round((cycles * SAMPLE_RATE) / target);
  const actual = (cycles * SAMPLE_RATE) / loopLength;
  const correction = Math.round(1200 * Math.log2(target / actual));

  const random = seededRandom(rootKey * 7919);
  const harmonics = Math.max(1, Math.min(40, Math.floor(11000 / target)));
  const partials = Array.from({ length: harmonics }, (_, i) => {
    const n = i + 1;
    const hz = n * target;
    const formant = 1 + 0.9 * Math.exp(-(((hz - 1500) / 800) ** 2));
    return { n, amp: formant / n ** 0.95, phase: random() * 2 * Math.PI };
  });

  const loop = Array.from({ length: loopLength }, (_, t) =>
    partials.reduce(
      (sum, p) => sum + p.amp * Math.sin((2 * Math.PI * p.n * cycles * t) / loopLength + p.phase),
      0,
    ));
  const scale = (PEAK * 32767) / loop.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  const total = loopLength + GUARD * 2;
  const data = Int16Array.from({ length: total }, (_, i) =>
    Math.round(loop[(i - GUARD + loopLength) % loopLength] * scale));

  return { rootKey, data, loopLength, cycles, correction };
}

const text = (s) => {
  const b = Buffer.alloc(20);
  b.write(s.slice(0, 19), 'latin1');
  return b;
};
const u16 = (...v) => {
  const b = Buffer.alloc(v.length * 2);
  v.forEach((x, i) => b.writeUInt16LE(x & 0xffff, i * 2));
  return b;
};
const u32 = (...v) => {
  const b = Buffer.alloc(v.length * 4);
  v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4));
  return b;
};
const chunk = (id, body) =>
  Buffer.concat([Buffer.from(id), u32(body.length), body, Buffer.alloc(body.length & 1)]);
const list = (type, chunks) => chunk('LIST', Buffer.concat([Buffer.from(type), ...chunks]));

export function buildAccordionSf2() {
  const samples = ROOT_KEYS.map(buildSample);

  let offset = 0;
  const shdr = samples.map((s, i) => {
    const start = offset;
    offset += s.data.length + SF_PAD;
    return Buffer.concat([
      text(`Reed${i}`),
      u32(start, start + s.data.length, start + GUARD, start + GUARD + s.loopLength, SAMPLE_RATE),
      Buffer.from([s.rootKey, 0]),
      u16(0, 1),
    ]);
  });
  shdr.push(Buffer.concat([text('EOS'), Buffer.alloc(26)]));

  const smpl = Buffer.alloc(offset * 2);
  let at = 0;
  for (const s of samples) {
    s.data.forEach((v, i) => smpl.writeInt16LE(v, (at + i) * 2));
    at += s.data.length + SF_PAD;
  }

  const phdr = [];
  const inst = [];
  const pbag = [];
  const pgen = [];
  const ibag = [];
  const igen = [];
  PRESETS.forEach((preset, presetIndex) => {
    phdr.push(Buffer.concat([text(preset.name), u16(preset.program, 0, pbag.length), u32(0, 0, 0)]));
    pbag.push(u16(pgen.length, 0));
    pgen.push(u16(GEN.instrument, presetIndex));
    inst.push(Buffer.concat([text(preset.name), u16(ibag.length)]));

    for (const reed of preset.reeds) {
      samples.forEach((s, i) => {
        const low = i === 0 ? 0 : s.rootKey - 2;
        const high = i === samples.length - 1 ? 127 : s.rootKey + 1;
        ibag.push(u16(igen.length, 0));
        // keyRange must come first and sampleID last (SF2 2.01 §8.1.2)
        igen.push(
          u16(GEN.keyRange, low | (high << 8)),
          u16(GEN.pan, reed.pan),
          u16(GEN.attack, -6600), // ~22 ms
          u16(GEN.release, -4000), // ~100 ms
          u16(GEN.attenuation, reed.attenuation),
          u16(GEN.fineTune, s.correction + reed.cents),
          u16(GEN.sampleModes, 1),
          u16(GEN.rootKey, s.rootKey),
          u16(GEN.sampleId, i),
        );
      });
    }
  });

  phdr.push(Buffer.concat([text('EOP'), u16(0, 0, pbag.length), u32(0, 0, 0)]));
  inst.push(Buffer.concat([text('EOI'), u16(ibag.length)]));
  pbag.push(u16(pgen.length, 0));
  ibag.push(u16(igen.length, 0));
  pgen.push(u16(0, 0));
  igen.push(u16(0, 0));
  const noMods = Buffer.alloc(10);

  const body = Buffer.concat([
    Buffer.from('sfbk'),
    list('INFO', [
      chunk('ifil', u16(2, 1)),
      chunk('isng', Buffer.from('EMU8000\0')),
      chunk('INAM', Buffer.from('SX Accordion\0\0')),
    ]),
    list('sdta', [chunk('smpl', smpl)]),
    list('pdta', [
      chunk('phdr', Buffer.concat(phdr)),
      chunk('pbag', Buffer.concat(pbag)),
      chunk('pmod', noMods),
      chunk('pgen', Buffer.concat(pgen)),
      chunk('inst', Buffer.concat(inst)),
      chunk('ibag', Buffer.concat(ibag)),
      chunk('imod', noMods),
      chunk('igen', Buffer.concat(igen)),
      chunk('shdr', Buffer.concat(shdr)),
    ]),
  ]);
  return chunk('RIFF', body);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const out = new URL('../public/soundfonts/patches/Accordion.sf2', import.meta.url);
  writeFileSync(out, buildAccordionSf2());
}
