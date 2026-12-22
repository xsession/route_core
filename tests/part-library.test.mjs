import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildModel, cleanModel, boundsOf, toGlb } from '../apps/studio/public/js/part-models.js';
import { halvesOf } from '../apps/studio/public/js/part-library.js';
import { catalogueParts } from '../apps/studio/server/catalogue.mjs';
import { partImage } from '../apps/studio/server/part-images.mjs';
import { AppDatabase } from '../apps/studio/server/app-database.mjs';

test('every catalogue part has a model with a body, near its stated size', () => {
  for (const part of catalogueParts()) {
    const model = part.specs.model;
    assert.ok(model, part.mpn);
    assert.deepEqual(cleanModel(model)?.form, model.form, part.mpn);
    const mesh = buildModel(model);
    assert.ok(mesh.positions.length > 100 && mesh.positions.every(Number.isFinite), part.mpn);
    const { min, max } = boundsOf(mesh);
    if (part.kind === 'connector') assert.ok(max[0] - min[0] >= model.widthMm * 0.95 && max[0] - min[0] < model.widthMm * 1.7 + 6, `${part.mpn}: ${max[0] - min[0]} for ${model.widthMm}`);
  }
});

test('a part gives a PNG and a GLB', () => {
  const part = catalogueParts().find((p) => p.mpn === '51110-1651');
  assert.equal(partImage(part, { view: 'mate', width: 80, height: 60 }).subarray(1, 4).toString(), 'PNG');
  assert.equal(Buffer.from(toGlb(buildModel(part.specs.model), 'x')).subarray(0, 4).toString(), 'glTF');
});

test('a model from outside is made safe or refused', () => {
  assert.equal(cleanModel({ form: 'plug', widthMm: 10 }), null);
  assert.equal(cleanModel({ form: 'nothing', widthMm: 1, depthMm: 1, heightMm: 1 }), null);
  const model = cleanModel({ form: 'plug', widthMm: '10', depthMm: 4, heightMm: 5, pins: 1e9, color: 'url(x)', matedMm: -3, sizes: 'x' });
  assert.deepEqual(model, { form: 'plug', widthMm: 10, depthMm: 4, heightMm: 5, sizes: 'user' });
});

test('both halves of a connector are found from either half', () => {
  const all = catalogueParts(), get = (mpn) => all.find((p) => p.mpn === mpn);
  const plug = get('PHR-4'), detail = { ...plug, mateParts: plug.mates.map(get) }, halves = halvesOf(detail);
  assert.equal(halves.plugMpn, 'PHR-4');
  assert.match(halves.headerMpn, /^B4B-PH/);
  assert.match(halves.sideMpn, /^S4B-PH/);
});

test('own parts go into the store and the library, and out again', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rc-own-'));
  try {
    const db = new AppDatabase(dir);
    const [plug, cable] = db.addOwnParts([
      { kind: 'connector', manufacturer: 'Acme', mpn: 'AC-4', specs: { pins: 4, pitchMm: 2, mount: 'cable', model: { form: 'plug', pins: 9, widthMm: 10, depthMm: 5, heightMm: 8 } } },
      { kind: 'cable', manufacturer: 'Acme', mpn: 'AW-3', specs: { cores: 3, outerDiameterMm: 6, model: { form: 'cable', widthMm: 60, depthMm: 6, heightMm: 6, cores: [{ color: '#112233' }, { color: '#445566' }, { color: '#778899', stripe: '#ffffff' }] } } },
    ]);
    assert.equal(plug.specs.model.pins, 4, 'the model follows the pin count');
    const library = db.library();
    assert.equal(library.components.find((c) => c.partNumber === 'AC-4').component.ports.length, 4);
    assert.equal(library.cables.find((c) => c.partNumber === 'AW-3').definition.cores.length, 3);
    assert.throws(() => db.addOwnParts([{ kind: 'connector', mpn: 'PHR-4', specs: { pins: 4 } }]), /already in the catalogue/);
    assert.throws(() => db.addOwnParts([{ kind: 'connector', mpn: 'X', specs: {} }]), /number of pins/);
    assert.ok(db.deleteOwnPart(plug.id) && db.deleteOwnPart(cable.id));
    assert.ok(!db.library().components.some((c) => c.partNumber === 'AC-4') && !db.library().cables.some((c) => c.partNumber === 'AW-3'));
    db.close?.();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
