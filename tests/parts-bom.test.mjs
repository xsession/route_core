import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { AppDatabase } from '../apps/studio/server/app-database.mjs';
import { catalogueComponents, catalogueParts, FAMILIES } from '../apps/studio/server/catalogue.mjs';
import { createStudioServer } from '../apps/studio/server/http-server.mjs';
import { ProjectService } from '../apps/studio/server/project-service.mjs';
import { createProjectFromNetlist } from '../scripts/import-netlist.mjs';

test('the catalogue: every connector mates, every plug has its crimp contact, ids are unique', () => {
  const parts = catalogueParts();
  const ids = new Set(parts.map((p) => p.id));
  assert.equal(ids.size, parts.length);
  const byMpn = new Map(parts.map((p) => [p.mpn, p]));
  for (const part of parts.filter((p) => p.kind === 'connector')) {
    assert.ok(part.mpn && part.manufacturer, part.id);
    assert.ok(part.specs.pins >= 2, part.id);
    assert.ok(part.mates.length > 0, `${part.mpn} mates with nothing`);
    for (const mate of part.mates) assert.ok(byMpn.has(mate), `${part.mpn}: mate ${mate} is not in the catalogue`);
    for (const contact of part.contacts) assert.equal(byMpn.get(contact)?.kind, 'contact', `${part.mpn}: contact ${contact}`);
    if (part.specs.mount === 'cable' && part.specs.termination === 'crimp') assert.ok(part.contacts.length, `${part.mpn} has no contact`);
  }
  // a few numbers as the manufacturers list them
  assert.deepEqual(byMpn.get('PHR-4').contacts, ['SPH-002T-P0.5S']);
  assert.deepEqual(byMpn.get('PHR-4').mates, ['B4B-PH-K-S', 'S4B-PH-K-S']);
  assert.deepEqual(byMpn.get('SHR-04V-S-B').mates, ['SM04B-SRSS-TB', 'BM04B-SRSS-TB']);
  assert.deepEqual(byMpn.get('DT06-4S').mates, ['DT04-4P']);
  assert.equal(byMpn.get('1757019').name, 'MSTB 2,5/2-ST-5,08');
  assert.deepEqual(byMpn.get('61300411121').mates, ['22-01-3047']);
  assert.ok(FAMILIES.length >= 10);
  assert.equal(catalogueComponents().find((c) => c.partNumber === 'XHP-3').component.ports.length, 3);
});

test('the parts store: search, mates, BOM by assembly and origin, CSV', () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-parts-test-'));
  const app = new AppDatabase(home);
  try {
    const store = app.parts;
    assert.ok(store.searchParts({ limit: 2000 }).length >= 300);
    assert.deepEqual(store.searchParts({ q: 'xh 4', kind: 'connector' }).map((p) => p.mpn), ['XHP-4', 'B4B-XH-A', 'S4B-XH-A']);
    assert.deepEqual(store.searchParts({ mates: 'B4B-PH-K-S' }).map((p) => p.mpn), ['PHR-4']);
    const header = store.getPart('B4B-PH-K-S', { detail: true });
    assert.deepEqual(header.mateParts.map((p) => p.mpn), ['PHR-4']);
    assert.deepEqual(store.getPart('PHR-4', { detail: true }).contactParts.map((p) => p.mpn), ['SPH-002T-P0.5S']);

    const link = { label: 'Lab', app: 'embeddyn', ws: 'design', node: 'mcu1' };
    store.setBom('demo', 'embeddyn', { title: 'Demo', lines: [
      { ref: 'mcu1', part: { kind: 'board', manufacturer: 'STMicroelectronics', mpn: 'NUCLEO-L476RG', description: 'Nucleo-64' }, quantity: 1, links: [link] },
      { ref: 'mcu1/J1', partId: store.getPart('B4B-PH-K-S').id, quantity: 1 },
      { ref: 'mcu1/J2', partId: store.getPart('B4B-PH-K-S').id, quantity: 1 },
    ] });
    store.setBom('demo', 'harness', { lines: [{ ref: 'P1', partId: store.getPart('PHR-4').id }] });
    let bom = store.getBom('demo');
    assert.equal(bom.lines.length, 4);
    const headers = bom.rows.find((r) => r.part.mpn === 'B4B-PH-K-S');
    assert.equal(headers.quantity, 2);
    assert.deepEqual(headers.refs, ['mcu1/J1', 'mcu1/J2']);
    assert.equal(bom.rows[0].part.kind, 'board');
    assert.deepEqual(bom.rows[0].links, [link]);
    // sending an origin again replaces only its own lines
    store.setBom('demo', 'embeddyn', { lines: [{ ref: 'mcu1/J1', partId: store.getPart('B4B-PH-K-S').id }] });
    bom = store.getBom('demo');
    assert.equal(bom.title, 'Demo');
    assert.deepEqual(bom.lines.map((l) => l.ref).sort(), ['P1', 'mcu1/J1']);
    assert.equal(store.getBom('demo', { q: 'phr' }).lines.length, 1);
    assert.deepEqual(store.getPart('PHR-4', { detail: true }).usedIn.map((u) => u.assembly), ['demo']);
    const csv = store.bomCsv('demo').split('\r\n');
    assert.match(csv[0], /^Item,Quantity,Unit,References,Kind,Manufacturer,MPN/);
    assert.equal(csv.length, 4);
    assert.throws(() => store.deletePart(store.getPart('PHR-4').id), /used in a BOM/);
    assert.ok(store.listAssemblies().some((a) => a.name === 'demo' && a.origins.includes('harness')));
  } finally {
    app.close();
    rmSync(home, { recursive: true, force: true });
  }
});

test('a harness from a netlist with parts: its BOM has connectors, contacts and wire by length', async () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-parts-http-'));
  const path = join(home, 'harness.routecore');
  try {
    createProjectFromNetlist({
      name: 'Harness',
      components: [
        { id: 'J1', kind: 'connector', manufacturer: 'JST', mpn: 'B4B-PH-K-S', bom: false, pins: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }] },
        { id: 'P1', kind: 'connector', manufacturer: 'JST', mpn: 'PHR-4', links: [{ label: 'Lab', app: 'embeddyn', node: 'board1' }],
          pins: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }] },
        { id: 'X1', kind: 'device', pins: [{ id: 'a' }, { id: 'b' }] },
      ],
      wires: [
        { from: { component: 'P1', pin: '1' }, to: { component: 'X1', pin: 'a' }, part: { mpn: '3050' }, length_mm: 250 },
        { from: { component: 'P1', pin: '2' }, to: { component: 'X1', pin: 'b' }, part: { mpn: '3050' }, length_mm: 300 },
      ],
    }, path);
    const service = new ProjectService({ home });
    service.openProject(path);
    const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${running.port}`;
    try {
      const parts = await (await fetch(`${base}/api/parts?q=PHR&pins=4`)).json();
      assert.deepEqual(parts.map((p) => p.mpn), ['PHR-4']);
      const part = await (await fetch(`${base}/api/parts/PHR-4`)).json();
      assert.deepEqual(part.mateParts.map((p) => p.mpn), ['B4B-PH-K-S', 'S4B-PH-K-S']);
      assert.equal((await fetch(`${base}/api/parts/nothing-like-it`)).status, 404);
      const bom = await (await fetch(`${base}/api/bom/demo/harness`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
      const byMpn = Object.fromEntries(bom.rows.map((r) => [r.part.mpn, r]));
      assert.equal(byMpn['B4B-PH-K-S'], undefined);               // bom: false - the board lists it
      assert.equal(byMpn['PHR-4'].quantity, 1);
      assert.equal(byMpn['SPH-002T-P0.5S'].quantity, 2);           // two wired pins
      assert.equal(byMpn['3050'].quantity, 0.55);                  // metres
      assert.equal(byMpn['3050'].unit, 'm');
      assert.ok(byMpn['PHR-4'].links.some((l) => l.app === 'embeddyn' && l.node === 'board1'));
      assert.ok(byMpn['PHR-4'].links.some((l) => l.app === 'routecore' && l.select.id === 'P1'));
      await fetch(`${base}/api/bom/demo`, { method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ origin: 'embeddyn', lines: [{ ref: 'board1', part: { kind: 'board', mpn: 'B-1' } }] }) });
      const csv = await fetch(`${base}/api/bom/demo.csv`);
      assert.match(csv.headers.get('content-type'), /text\/csv/);
      const text = await csv.text();
      assert.match(text, /B-1/);
      assert.match(text, /SPH-002T-P0\.5S/);
      assert.deepEqual((await (await fetch(`${base}/api/bom`)).json()).map((a) => a.name), ['demo']);
    } finally {
      await new Promise((done) => running.server.close(done));
      service.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('the wires of one cable in a netlist become its cores, and the BOM has the cable once', async () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-cable-'));
  const path = join(home, 'cable.routecore');
  try {
    const pins = [{ id: '1' }, { id: '2' }, { id: '3' }];
    const cable = (label, color, more = {}) => ({ tag: 'C1', name: 'Pair', mpn: '9841', manufacturer: 'Belden', cores: 2, core: { id: label, label, color, gauge_awg: 24, ...more } });
    createProjectFromNetlist({
      name: 'Cable', components: [{ id: 'A', pins }, { id: 'B', pins }],
      wires: [
        { id: 'W1', from: { component: 'A', pin: '1' }, to: { component: 'B', pin: '1' }, label: 'C1 CANH', signal: 'CANH', length_mm: 500, cable: cable('white', '#f8fafc', { stripe: '#2563eb' }) },
        { id: 'W2', from: { component: 'A', pin: '2' }, to: { component: 'B', pin: '2' }, label: 'C1 CANL', length_mm: 520, cable: cable('blue', '#2563eb', { gauge_awg: undefined, size_mm2: 0.25 }) },
        { id: 'W3', from: { component: 'A', pin: '3' }, to: { component: 'B', pin: '3' }, label: 'GND', length_mm: 500, cable: { mpn: 'no tag and no core' } },
      ],
    }, path);
    const service = new ProjectService({ home });
    service.openProject(path);
    const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
    const base = `http://127.0.0.1:${running.port}`;
    try {
      const { wires } = (await (await fetch(`${base}/api/project/document`)).json()).document;
      assert.deepEqual(['W1', 'W2', 'W3'].map((id) => wires[id].kind), ['cable-core', 'cable-core', 'discrete']);
      assert.deepEqual([wires.W1.signal, wires.W2.signal], ['CANH', 'C1 CANL']);
      assert.deepEqual([wires.W1.metadata.cableTag, wires.W1.metadata.cableCoreLabel, wires.W1.metadata.cableCores, wires.W1.metadata.gaugeAwg], ['C1', 'white', 2, 24]);
      assert.equal(wires.W1.style.pattern.kind, 'stripe');
      assert.equal(wires.W2.metadata.sizeMm2, 0.25);                     // what the cabling rules read
      assert.equal(wires.W2.style.pattern.color, '#2563eb');
      const bom = await (await fetch(`${base}/api/bom/cable/harness`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
      const lines = bom.rows.filter((row) => row.part.mpn === '9841');
      assert.equal(lines.length, 1);
      assert.deepEqual(lines[0].refs, ['C1']);
      assert.ok(lines[0].quantity >= 0.52 && lines[0].quantity < 0.7);       // the longest core with its allowance, not the sum
    } finally {
      await new Promise((done) => running.server.close(done));
      service.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
