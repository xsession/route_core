import assert from 'node:assert/strict';
import test from 'node:test';
import * as wb from '../apps/studio/public/js/workbench.js';

const close = (a, b, by, what = '') => assert.ok(Math.abs(a - b) <= by, `${what} ${a} is not ${b} ± ${by}`);
const input = (more = {}) => ({ lengthMm: 300, diameterMm: 4, bendRadiusMm: 16, straightMm: 10, a: { at: wb.vec(0, 0, 0), axis: wb.vec(1, 0, 0), bodyId: null }, b: { at: wb.vec(200, 0, 0), axis: wb.vec(-1, 0, 0), bodyId: null }, clips: [], solids: [], gravity: true, ...more });
const panel = (id, w, h, more = {}) => ({ id, name: id, position: wb.vec(), rotationDeg: wb.vec(), color: '#888888', opacity: 1, panel: { width: w, height: h, thickness: 3, cutouts: [] }, ...more });
const none = new Map();

test('a pose goes to the room and back, hinge included', () => {
  const body = panel('door', 100, 60, { position: wb.vec(10, 20, 30), rotationDeg: wb.vec(90, 30, -20), hinge: { at: wb.vec(-50, 0, 0), axis: 'z', fromDeg: 0, toDeg: 110, angleDeg: 40 } });
  const pose = wb.poseOf(body), p = wb.vec(12, 3, -7), q = pose.toBody(pose.toRoom(p));
  for (const k of ['x', 'y', 'z']) close(q[k], p[k], 1e-9);
  const fixed = wb.poseOf(body).toRoom(body.hinge.at), open = wb.poseOf(body, 100).toRoom(body.hinge.at);
  close(wb.size(wb.sub(fixed, open)), 0, 1e-9, 'the hinge line stays');
});

test('a panel with a cut-out: solid beside the hole, free in it', () => {
  const shape = { width: 100, height: 60, thickness: 3, cutouts: [{ x: 20, z: 0, width: 20, height: 10 }, { x: -20, z: 0, width: 16, height: 16, round: true }] };
  assert.ok(wb.panelDistance(shape, wb.vec(0, 1.5, 0)) < 0);
  close(wb.panelDistance(shape, wb.vec(20, 1.5, 0)), 5, 1e-6);
  close(wb.panelDistance(shape, wb.vec(-20, 1.5, 0)), 8, 1e-6);
  close(wb.panelDistance(shape, wb.vec(0, 10, 0)), 7, 1e-6);
});

test('a slack cable keeps its length, hangs down and keeps its bend radius', () => {
  const shape = wb.settleCable(input());
  close(wb.pathLength(shape.points), 300, 1.5, 'length');
  assert.equal(shape.points[0].x, 0);
  assert.ok(Math.min(...shape.points.map((p) => p.y)) < -70, 'it hangs');
  assert.ok(wb.smallestBend(shape.points) > 13, `bend ${wb.smallestBend(shape.points)}`);
  close(shape.points[1].y, 0, 1e-9, 'it leaves straight');
});

test('a cable that is too short says by how much', () => {
  const shape = wb.settleCable(input({ lengthMm: 180 }));
  close(shape.shortMm, 20, 1.5, 'missing');
});

test('the needed length: straight, turned back, past a clip', () => {
  close(wb.neededLength(input()).lengthMm, 200, 1.5, 'straight');
  // both look up: two quarter bends of radius 16 on 10 mm of straight each
  const up = wb.neededLength(input({ a: { at: wb.vec(), axis: wb.vec(0, 1, 0), bodyId: null }, b: { at: wb.vec(200, 0, 0), axis: wb.vec(0, 1, 0), bodyId: null } })).lengthMm;
  const ideal = 20 + 2 * (Math.PI / 2) * 16 + (200 - 32);
  assert.ok(up > 205 && up < ideal * 1.06, `both up: ${up}, by hand at most ${ideal}`);
  // looking away: it has to come round
  const away = wb.neededLength(input({ a: { at: wb.vec(), axis: wb.vec(-1, 0, 0), bodyId: null } })).lengthMm;
  assert.ok(away > 240 && away < 290, `away: ${away}`);
  close(wb.neededLength(input({ clips: [wb.vec(100, 75, 0)] })).lengthMm, 253, 14, 'over a clip');
});

test('a cable goes over a panel in its way, not through it', () => {
  const wall = panel('wall', 80, 200, { position: wb.vec(100, 0, 0), rotationDeg: wb.vec(0, 0, 90) });   // standing across the way, 40 mm high
  const solids = [wb.panelSolid('wall', wall.panel, wb.poseOf(wall))];
  const { lengthMm, shape } = wb.neededLength(input({ clips: [wb.vec(98, 48, 0)], solids }));
  assert.ok(lengthMm > 215, String(lengthMm));
  for (const p of shape.points) assert.ok(solids[0].near(p, 50)?.gap === undefined || solids[0].near(p, 50).gap > 0.8, `in the wall at ${JSON.stringify(p)}`);
});

test('a cable lies on a model, and a model keeps its inside free', () => {
  const grid = new wb.TriangleGrid(new Float32Array([-500, 0, -500, 500, 0, 500, 500, 0, -500, -500, 0, -500, -500, 0, 500, 500, 0, 500]));
  const floor = wb.modelSolid('floor', grid, wb.poseOf(panel('floor', 1, 1)));
  const shape = wb.settleCable(input({ a: { at: wb.vec(0, 20, 0), axis: wb.vec(1, 0, 0), bodyId: null }, b: { at: wb.vec(200, 20, 0), axis: wb.vec(-1, 0, 0), bodyId: null }, solids: [floor] }));
  const low = Math.min(...shape.points.map((p) => p.y));
  close(low, 2, 0.8, 'it rests on the floor');
  close(grid.nearest(wb.vec(3, 7, 4), 20).distance, 7, 1e-4);
  assert.equal(grid.nearest(wb.vec(3, 70, 4), 20), null);
});

test('a door: long enough closed, too short open; the length to cut covers both', () => {
  const bench = wb.emptyWorkbench();
  bench.bodies.push(panel('back', 300, 300), panel('door', 300, 300, { position: wb.vec(0, 60, 0), hinge: { at: wb.vec(-150, 0, 0), axis: 'z', fromDeg: 0, toDeg: 120, angleDeg: 0 } }));
  bench.mounts.A = { bodyId: 'back', position: wb.vec(100, 3, 0), axis: wb.vec(0, 1, 0), plugMm: 10 };
  bench.mounts.B = { bodyId: 'door', position: wb.vec(100, 0, 0), axis: wb.vec(0, -1, 0), plugMm: 10 };
  const cable = { key: 'c', a: 'A', b: 'B', diameterMm: 4, bendRadiusMm: 16, lengthMm: 150, nameA: 'P1', nameB: 'P2' };
  const report = wb.testCable(bench, cable, none);
  assert.ok(report.neededMm < 70, `closed ${report.neededMm}`);
  close(report.worst.angleDeg, 120, 0.1);
  assert.ok(report.worst.neededMm > 380 && report.worst.neededMm < 520, `open ${report.worst.neededMm}`);
  assert.match(report.findings.map((f) => f.text).join('\n'), /Too short by \d+ mm with door at 120°/);
  const cut = wb.lengthToCut(report, 5);
  const again = wb.testCable(bench, { ...cable, lengthMm: cut }, none);
  assert.deepEqual(again.findings.filter((f) => /short/.test(f.text)), []);
});

test('a connector that looks into a wall cannot be plugged; one that looks away is told', () => {
  const bench = wb.emptyWorkbench();
  bench.bodies.push(panel('base', 300, 300), panel('wall', 100, 300, { position: wb.vec(20, 50, 0), rotationDeg: wb.vec(0, 0, 90) }));
  bench.mounts.A = { bodyId: 'base', position: wb.vec(0, 30, 0), axis: wb.vec(1, 0, 0), plugMm: 15 };
  bench.mounts.B = { bodyId: 'base', position: wb.vec(-120, 30, 0), axis: wb.vec(1, 0, 0), plugMm: 15 };
  const text = wb.testCable(bench, { key: 'c', a: 'A', b: 'B', diameterMm: 4, bendRadiusMm: 10, lengthMm: 260, nameA: 'P1', nameB: 'P2' }, none).findings.map((f) => f.text).join('\n');
  assert.match(text, /P1 cannot be plugged: wall is \d+ mm in front of it/);
  assert.match(text, /P1 looks away from where its cable goes: it turns back by 180°/);
  assert.doesNotMatch(text, /P2/);
});

test('a cable straight through a panel is told; a clip leads it around', () => {
  const bench = wb.emptyWorkbench();
  bench.bodies.push(panel('wall', 80, 200, { rotationDeg: wb.vec(0, 0, 90) }));       // 80 mm high, 200 deep, across the way
  bench.mounts.A = { bodyId: null, position: wb.vec(-100, 0, 0), axis: wb.vec(1, 0, 0), plugMm: 5 };
  bench.mounts.B = { bodyId: null, position: wb.vec(100, 0, 0), axis: wb.vec(-1, 0, 0), plugMm: 5 };
  const cable = { key: 'c', a: 'A', b: 'B', diameterMm: 4, bendRadiusMm: 10, lengthMm: 290 };
  const model = new Map([['wall', new wb.TriangleGrid(new Float32Array([0, -40, -100, 0, 40, -100, 0, 40, 100, 0, -40, -100, 0, 40, 100, 0, -40, 100]))]]);
  const skin = { ...bench, bodies: [{ ...bench.bodies[0], panel: undefined, rotationDeg: wb.vec() }] };
  assert.match(wb.testCable({ ...skin, settings: { ...skin.settings, gravity: false } }, { ...cable, lengthMm: 201 }, model).findings.map((f) => f.text).join(), /goes through wall/);
  skin.cables = { c: { clips: [{ id: 'k', bodyId: null, position: wb.vec(0, 50, 0) }] } };
  const report = wb.testCable(skin, cable, model);
  assert.deepEqual(report.findings, []);
  assert.ok(report.neededMm > 205 && report.neededMm < 250, String(report.neededMm));
});

test('a hundred cables of a real cabinet are tested in seconds', () => {
  const start = performance.now();
  for (let k = 0; k < 100; k += 1) wb.neededLength(input({ a: { at: wb.vec(0, k, 0), axis: wb.vec(0, 0, 1), bodyId: null } }));
  assert.ok(performance.now() - start < 8000);
});

test('the drawing gives the cables; they are put on a panel that their lengths fit', () => {
  const port = (componentId) => ({ kind: 'port', componentId, portId: '1' });
  const wire = (id, a, b, metadata) => ({ id, source: port(a), target: port(b), metadata });
  const document = { components: { P1: { designator: 'P1' }, P2: { designator: 'P2' }, P3: { designator: 'P3' } }, wireOrder: ['w1', 'w2', 'w3', 'w4'], wires: {
    w1: wire('w1', 'P1', 'P2', { bundle: 'W1', sizeMm2: 0.5, lengthMm: 400 }), w2: wire('w2', 'P2', 'P1', { bundle: 'W1', sizeMm2: 0.5, lengthMm: 380 }),
    w3: wire('w3', 'P1', 'P3', { bundle: 'W1', lengthMm: 200 }), w4: { id: 'w4', source: port('P1'), target: { kind: 'free' }, metadata: {} } } };
  const cables = wb.benchCables(document, { mmPerUnit: 1, slackPercent: 0, endAllowanceMm: 0, ambientC: 40, insulationC: 70, maximumDropPercent: 3, setLengthStepMm: 10 });
  assert.deepEqual(cables.map((c) => [c.name, c.wireIds.length, c.lengthMm, c.mixed]), [['W1 (P1 – P2)', 2, 380, true], ['W1 (P1 – P3)', 1, 200, false]]);
  const bench = wb.emptyWorkbench();
  const connectors = [{ id: 'P1', name: 'P1', ports: 4, x: 0, y: 0 }, { id: 'P2', name: 'P2', ports: 4, x: 500, y: 0 }, { id: 'P3', name: 'P3', ports: 4, x: 0, y: 200 }];
  assert.equal(wb.placeConnectors(bench, connectors, cables), 3);
  assert.equal(wb.placeConnectors(bench, connectors, cables), 0);
  for (const cable of cables) { const report = wb.testCable(bench, cable, none); assert.deepEqual(report.findings.filter((f) => f.level === 'error'), [], report.key); }
});

test('STL in both forms; the panel as DXF', () => {
  const text = 'solid a\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 10 0 0\nvertex 0 10 0\nendloop\nendfacet\nendsolid';
  assert.deepEqual([...wb.readStl(new TextEncoder().encode(text).buffer)], [0, 0, 0, 10, 0, 0, 0, 10, 0]);
  const binary = new DataView(new ArrayBuffer(134));
  binary.setUint32(80, 1, true);
  [0, 0, 0, 10, 0, 0, 0, 10, 0].forEach((v, k) => binary.setFloat32(96 + k * 4, v, true));
  assert.deepEqual([...wb.readStl(binary.buffer)], [0, 0, 0, 10, 0, 0, 0, 10, 0]);
  assert.throws(() => wb.readStl(new TextEncoder().encode('hello').buffer), /not an STL/);
  const dxf = wb.panelDxf({ width: 100, height: 60, thickness: 2, cutouts: [{ x: 10, z: 5, width: 8, height: 8, round: true }, { x: -20, z: 0, width: 30, height: 12 }] });
  assert.equal(dxf.match(/\nLINE\n/g).length, 8);
  assert.match(dxf, /CIRCLE\n8\nCUTOUT\n10\n10\n20\n-5\n30\n0\n40\n4\n/);
});

test('a cable that falls on a thin panel or a thin sheet does not get through', () => {
  const plate = panel('plate', 500, 300, { panel: { width: 500, height: 300, thickness: 1, cutouts: [] } });
  const sheet = new wb.TriangleGrid(new Float32Array([-250, 1, -150, 250, 1, 150, 250, 1, -150, -250, 1, -150, -250, 1, 150, 250, 1, 150]));
  for (const solid of [wb.panelSolid('plate', plate.panel, wb.poseOf(plate)), wb.modelSolid('sheet', sheet, wb.poseOf(plate))]) for (const lengthMm of [500, 700, 1000]) {
    const { points } = wb.settleCable(input({ lengthMm, diameterMm: 5, bendRadiusMm: 20, a: { at: wb.vec(-150, 70, 0), axis: wb.vec(0, 1, 0), bodyId: null }, b: { at: wb.vec(150, 70, 0), axis: wb.vec(0, 1, 0), bodyId: null }, solids: [solid] }));
    const low = Math.min(...points.filter((p) => Math.abs(p.x) < 245 && Math.abs(p.z) < 145).map((p) => p.y));
    assert.ok(low > 0.9, `${solid.bodyId} ${lengthMm}: ${low}`);
  }
});

test('a cable goes around a panel by itself, or through a cut-out when that is nearer', () => {
  const wall = panel('wall', 80, 200, { rotationDeg: wb.vec(0, 0, 90) }), ends = { a: { at: wb.vec(-100, 0, 0), axis: wb.vec(1, 0, 0), bodyId: null }, b: { at: wb.vec(100, 0, 0), axis: wb.vec(-1, 0, 0), bodyId: null }, bendRadiusMm: 10 };
  const past = wb.neededLength(input({ ...ends, solids: [wb.panelSolid('wall', wall.panel, wb.poseOf(wall))] }));
  assert.ok(past.lengthMm > 212 && past.lengthMm < 245, `over the edge: ${past.lengthMm}`);
  wall.panel.cutouts.push({ x: 0, z: 0, width: 20, height: 20 });
  close(wb.neededLength(input({ ...ends, solids: [wb.panelSolid('wall', wall.panel, wb.poseOf(wall))] })).lengthMm, 200, 2, 'through the cut-out');
});

test('a ribbon lies flat over a bend; bent on its edge it is told', () => {
  const arc = Array.from({ length: 21 }, (_, k) => wb.vec(40 * Math.sin((k * Math.PI) / 40), 40 - 40 * Math.cos((k * Math.PI) / 40), 0));     // a quarter turn, upwards
  const z = wb.vec(0, 0, 1);
  assert.ok(wb.edgeBend(arc, wb.widthsAlong(arc, z, z)) > 1000);
  close(wb.edgeBend(arc, arc.map((p) => wb.unit(wb.sub(wb.vec(0, 40, 0), p)))), 40, 1, 'on its edge');
  for (const w of wb.widthsAlong(arc, z, wb.vec(0, 0, -1))) close(wb.size(w), 1, 1e-6);
  const bench = wb.emptyWorkbench();
  bench.settings.gravity = false;
  bench.mounts.A = { bodyId: null, position: wb.vec(), axis: wb.vec(1, 0, 0), plugMm: 5 };
  bench.mounts.B = { bodyId: null, position: wb.vec(120, 0, 120), axis: wb.vec(0, 0, -1), plugMm: 5 };
  const cores = Array.from({ length: 16 }, (_, k) => ({ color: '#999999', diameterMm: 1, pinA: k, pinB: k })), cable = { key: 'c', a: 'A', b: 'B', diameterMm: 4, bendRadiusMm: 16, lengthMm: 230, look: 'ribbon', cores };
  assert.match(wb.testCable(bench, cable, none).findings.map((f) => f.text).join(), /on its edge/);      // both lie level: a corner on the edge
  bench.mounts.A.rollDeg = 90; bench.mounts.B.rollDeg = 90;
  assert.doesNotMatch(wb.testCable(bench, cable, none).findings.map((f) => f.text).join(), /on its edge/);
  assert.equal(wb.dressOf(cable).widthMm, 16 * 1.27);
  assert.equal(wb.dressOf(cable, { clips: [], look: 'round' }).look, 'round');
});

test('an FFC between two circuit boards: lying connectors, contacts, no way over its edge', () => {
  const bench = wb.emptyWorkbench(), one = wb.newBoard(bench);
  bench.bodies.push(one);
  const two = wb.newBoard(bench);
  two.position = wb.vec(120, 0, 0);
  bench.bodies.push(two);
  assert.notEqual(one.id, two.id);
  bench.mounts.A = { bodyId: one.id, position: wb.vec(20, 1.6, 0), axis: wb.vec(0, 1, 0), up: wb.vec(0, 1, 0), plugMm: 5 };
  bench.mounts.B = { bodyId: two.id, position: wb.vec(-20, 1.6, 0), axis: wb.vec(0, 1, 0), up: wb.vec(0, 1, 0), plugMm: 5 };
  wb.layFlat(bench.mounts.A, wb.vec(100, 1.6, 0));
  wb.layFlat(bench.mounts.B, wb.vec(-100, 1.6, 0));
  assert.deepEqual([bench.mounts.A.axis.x, bench.mounts.B.axis.x], [1, -1]);
  const cable = { key: 'c', a: 'A', b: 'B', diameterMm: 4, bendRadiusMm: 16, lengthMm: 80, look: 'ffc', cores: Array.from({ length: 24 }, (_, k) => ({ color: '#999999', diameterMm: 1, pinA: k, pinB: k })) };
  close(wb.dressOf(cable).widthMm, 12.5, 1e-9);
  const flat = wb.testCable(bench, cable, none);
  assert.deepEqual(flat.findings, []);
  close(flat.neededMm, 70, 1.5);
  close(flat.points[0].y, 2.6, 1e-9, 'it leaves 1 mm above the board');
  assert.equal(flat.contacts, 'same');
  bench.bodies[1].position = wb.vec(0, 30, 0);                       // one above the other, upside down: a fold of half a turn
  bench.bodies[1].rotationDeg = wb.vec(180, 0, 0);
  bench.mounts.B.position = wb.vec(20, 1.6, 0);
  bench.mounts.B.axis = wb.vec(1, 0, 0);
  const folded = wb.testCable(bench, cable, none);
  assert.deepEqual(folded.findings, []);
  assert.equal(folded.contacts, 'same');
  bench.bodies[1].rotationDeg = wb.vec();
  assert.equal(wb.testCable(bench, cable, none).contacts, 'opposite');
  bench.bodies[1].position = wb.vec(60, 0, 40);                      // beside each other: only over its edge
  bench.mounts.B.position = wb.vec(20, 1.6, 0);
  bench.mounts.B.axis = wb.vec(0, 0, -1);
  assert.match(wb.testCable(bench, { ...cable, lengthMm: 100 }, none).findings.map((f) => f.text).join(), /FFC would have to bend on its edge/);
});

/** The skin of a box as triangles, its middle at (x, y, z). */
const boxSkin = (x, y, z, w, h, d) => {
  const out = [], at = (i, j, k) => [x + i * w / 2, y + j * h / 2, z + k * d / 2];
  for (const s of [-1, 1]) for (const face of [(a, b) => at(s, a, b), (a, b) => at(a, s, b), (a, b) => at(a, b, s)]) out.push(...face(-1, -1), ...face(1, -1), ...face(1, 1), ...face(-1, -1), ...face(1, 1), ...face(-1, 1));
  return new Float32Array(out);
};

test('a cable that bends around the edge of a model touches it; one through its middle goes through', () => {
  const board = { ...panel('board', 100, 60), panel: undefined, model: { assetId: 'm', name: 'm' } }, grids = new Map([['board', new wb.TriangleGrid(boxSkin(0, 0.8, 0, 100, 1.6, 60))]]);
  const bench = (b) => ({ ...wb.emptyWorkbench(), bodies: [board], mounts: { A: { bodyId: 'board', position: wb.vec(40, 1.6, 0), axis: wb.vec(0, 1, 0), plugMm: 12 }, B: b } });
  const pierced = (mounts, lengthMm) => wb.testCable(bench(mounts), { key: 'c', a: 'A', b: 'B', lengthMm, diameterMm: 0.9, bendRadiusMm: 5, wireIds: [] }, grids, { sweep: false }).findings.some((item) => item.text.startsWith('It goes through'));
  for (const lengthMm of [130, 160, 166, 178]) assert.equal(pierced({ bodyId: null, position: wb.vec(90, -10, 0), axis: wb.vec(0, 1, 0), plugMm: 12 }, lengthMm), false, `${lengthMm} mm`);
  assert.equal(pierced({ bodyId: null, position: wb.vec(40, -40, 0), axis: wb.vec(0, -1, 0), plugMm: 12 }, 66), true, 'straight down through the board');
});

test('plugs and the connectors of a board: what fits, plugging in, pulling out', () => {
  const xh = { plugMpn: 'XHP-3', mates: ['B3B-XH-A'], plug: { form: 'plug', widthMm: 10, heightMm: 9, depthMm: 6 } }, half = { form: 'header', widthMm: 10, heightMm: 7, depthMm: 6, matedMm: 10 };
  const socket = (id, mpn, more = {}) => ({ id, name: id, mpn, position: wb.vec(0, 1.6, 0), axis: wb.vec(0, 1, 0), up: wb.vec(0, 1, 0), ...more });
  const bench = { ...wb.emptyWorkbench(), bodies: [panel('board', 100, 60, { sockets: [socket('J1', 'B3B-XH-A', { plug: 'P1' }), socket('J2', 'B3B-XH-A'), socket('J3', 'B3B-PH-K-S'), socket('J4', undefined, { plug: 'P4' })] })], mounts: {} };
  const P1 = { id: 'P1', name: 'P1', parts: xh }, at = (id) => wb.socketsOf(bench).find((item) => item.socket.id === id), home = wb.homeOf(bench, 'P1');
  assert.equal(home.socket.id, 'J1');
  assert.deepEqual(wb.plugFits(P1, at('J1'), undefined, home), { ok: true, home: true, why: '' });
  const spare = wb.plugFits(P1, at('J2'), undefined, home);
  assert.ok(spare.ok && !spare.home && spare.why.includes('to J1, not to J2'));
  assert.deepEqual([wb.plugFits(P1, at('J3')).ok, wb.plugFits(P1, at('J3')).why], [false, 'XHP-3 does not go into J3 (B3B-PH-K-S)']);
  assert.ok(wb.plugFits({ id: 'P4' }, at('J4')).ok, 'the drawing says so');
  assert.equal(wb.plugFits({ id: 'P9' }, at('J2')).ok, false);
  assert.equal(wb.plugAll(bench, [P1, { id: 'P9' }], () => half), 1);
  assert.equal(wb.socketOf(bench, 'P1').socket.id, 'J1');
  close(bench.mounts.P1.plugMm, wb.matedLength({ plug: xh.plug, header: half }, false), 1e-9);
  assert.ok(wb.plugFits({ id: 'P2', parts: xh }, at('J1')).why.includes('P1 is in J1 already'));
  const seated = bench.mounts.P1.position.y;
  wb.pullOut(bench, 'P1', xh);
  assert.equal(wb.socketOf(bench, 'P1'), undefined);
  assert.ok(bench.mounts.P1.position.y > seated + 20 && at('J1').taken === null);
});
