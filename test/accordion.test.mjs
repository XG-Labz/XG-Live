import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PRESETS, ROOT_KEYS, SAMPLE_RATE, buildAccordionSf2, buildSample,
} from '../scripts/build-accordion-sf2.mjs';

test('every reed sample plays within 1 cent of its root key', () => {
  for (const key of ROOT_KEYS) {
    const s = buildSample(key);
    const played = ((s.cycles * SAMPLE_RATE) / s.loopLength) * 2 ** (s.correction / 1200);
    const cents = 1200 * Math.log2(played / (440 * 2 ** ((key - 69) / 12)));
    assert.ok(Math.abs(cents) < 1, `key ${key} is ${cents.toFixed(2)} cents off`);
  }
});

test('overrides the GM accordion programs with a centred musette', () => {
  assert.deepEqual(PRESETS.map((p) => p.program), [21, 23]);
  assert.equal(PRESETS[0].reeds.length, 3);
  assert.ok(PRESETS[0].reeds.every((r) => Math.abs(r.cents) <= 15));
});

test('committed soundfont matches the generator', () => {
  const file = readFileSync(new URL('../public/soundfonts/patches/Accordion.sf2', import.meta.url));
  assert.ok(file.equals(buildAccordionSf2()));
});
