import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { linesOf, readPdf } from '../apps/studio/server/pdf-text.mjs';
import { proposeParts } from '../apps/studio/server/part-document.mjs';
import { coreColors } from '../apps/studio/public/js/part-models.js';
import { usualSizes } from '../apps/studio/public/js/part-import.js';

const read = (name) => proposeParts(readPdf(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))), name);

test('a connector sheet gives its series, sizes and ratings, each with where it was read', () => {
  const sheet = read('connector-sheet.pdf'), by = Object.fromEntries(sheet.groups.map((g) => [g.pattern, g]));
  assert.equal(sheet.kind, 'connector');
  assert.deepEqual(['pitchMm', 'ratedCurrentA', 'ratedVoltageV', 'awgMin', 'awgMax', 'temperature'].map((k) => sheet.fields[k].value), [2.5, 3, 250, 30, 22, '-25 to +85 °C']);
  assert.match(sheet.fields.ratedCurrentA.quote, /Current rating: 3 A/);
  assert.equal(sheet.fields.ratedCurrentA.page, 1);
  assert.deepEqual(Object.keys(by).sort(), ['B#B-ZQ', 'S#B-ZQ', 'ZQP-#']);
  assert.deepEqual([by['ZQP-#'].kind, by['B#B-ZQ'].kind, by['B#B-ZQ'].entry, by['S#B-ZQ'].entry], ['plug', 'header', 'top', 'side']);
  assert.deepEqual(by['ZQP-#'].items[0], { mpn: 'ZQP-2', pins: 2, widthMm: 7.3 });
  assert.equal(by['S#B-ZQ'].items.at(-1).widthMm, 19.9);
  assert.deepEqual(sheet.contacts.map((c) => [c.mpn, c.awgMin, c.awgMax, c.insulationMm]), [['SZQ-001T', 28, 22, '0.9–1.9']]);
  assert.ok(!sheet.fields.manufacturer && !sheet.fields.depthMm, 'what the sheet does not say is not made up');
});

test('a cable sheet gives a row for every order number', () => {
  const sheet = read('cable-sheet.pdf');
  assert.equal(sheet.kind, 'cable');
  assert.deepEqual(sheet.cables.map((c) => [c.mpn, c.cores, c.earth, c.crossSectionMm2, c.outerDiameterMm]), [['AF110-0205', 2, false, 0.5, 4.8], ['AF110-0305', 3, true, 0.5, 5.1], ['AF110-0415', 4, true, 1.5, 7.2], ['AF110-0715', 7, true, 1.5, 8.9], ['AF110-1210', 12, false, 1, 11]]);
  assert.deepEqual([sheet.fields.ratedVoltageV.value, sheet.fields.jacketColor.value, sheet.coreCode], [500, 'grey', 'numbered']);
});

test('what is not a readable PDF is refused in words', () => {
  assert.throws(() => readPdf(Buffer.from('hello')), /not a PDF/);
  assert.throws(() => readPdf(Buffer.from('%PDF-1.4 nothing here')), /No pages/);
  assert.equal(proposeParts({ count: 1, pages: [{ number: 1, lines: [], scan: true }] }).scan, true);
});

test('glyphs become words and cells', () => {
  const glyph = (text, x, y = 10) => ({ text, x, y, dx: 5, dy: 0, size: 10 });
  const [line] = linesOf([glyph('a', 0), glyph('b', 5), glyph('c', 13), glyph('d', 60), glyph('d', 60.2)], 100);
  assert.deepEqual(line.cells.map((c) => c.text), ['ab c', 'd']);
});

test('core colours and usual sizes', () => {
  for (const code of ['hd308', 'numbered', 'din47100', 'grey']) for (const count of [1, 3, 5, 12, 30]) assert.equal(coreColors(count, count > 2 && code !== 'din47100' && code !== 'grey', code).length, count, `${code} ${count}`);
  assert.equal(coreColors(5, true, 'hd308').at(-1).label, 'PE');
  assert.ok(usualSizes('plug', 2, 2).depthMm > usualSizes('plug', 2, 1).depthMm);
});
