import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createProjectFromNetlist } from '../scripts/import-netlist.mjs';
import { ProjectDatabase } from '../apps/studio/server/project-database.mjs';
import { pullOut, testCable } from '../apps/studio/public/js/workbench.js';
import { validateProject } from '../apps/studio/server/design-rules.mjs';

const pins = [{ id: '1' }, { id: '2' }];
const wire = (id, from, to, pin, more = {}) => ({ id, from: { component: from, pin }, to: { component: to, pin }, bundle: id.split('_')[0], gauge_awg: 24, ...more });
const netlist = (model) => ({
  name: 'Bench', components: ['A', 'B', 'C'].map((id, k) => ({ id, x: k * 500, y: 0, pins })),
  wires: [wire('C1_1', 'A', 'B', '1'), wire('C1_2', 'A', 'B', '2'), wire('C2_1', 'B', 'C', '1', { length_mm: 600 })],
  bodies: [{ id: 'a', name: 'Left', width_mm: 60, height_mm: 100, components: ['A'], ...(model ? { model } : {}) }, { id: 'b', name: 'Middle', width_mm: 80, height_mm: 60, components: ['B'] },
    { id: 'c', name: 'Right', components: ['C'] }],
});
const read = (path, use) => { const project = new ProjectDatabase(path); try { return use(project, project.loadEditorDocument({}).document); } finally { project.close(); } };

test('boards of a netlist stand on the bench and their cables get the length they need there', () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-bench-')), path = join(home, 'bench.routecore');
  try {
    const report = createProjectFromNetlist(netlist(), path);
    assert.deepEqual([report.bodies, report.estimated, report.warnings], [3, 1, []]);
    read(path, (project, document) => {
      const bench = document.metadata.workbench, at = Object.fromEntries(bench.bodies.map((body) => [body.id, body]));
      assert.deepEqual(Object.keys(at), ['table', 'body:a', 'body:b', 'body:c']);
      assert.deepEqual([at['body:a'].panel.width, at['body:a'].panel.height], [60, 100]);
      assert.deepEqual([bench.mounts.A.axis.x, bench.mounts.C.axis.x], [1, -1]);
      assert.equal(bench.mounts.B.axis.z, 1);                                  // cables to both sides: from the front
      const gap = (l, r, lw, rw) => at[r].position.x - rw / 2 - at[l].position.x - lw / 2;
      assert.ok(gap('body:b', 'body:c', 80, 80) > gap('body:a', 'body:b', 60, 80));      // 600 mm of cable: further apart
      const first = document.wires.C1_1.metadata;
      assert.ok(first.lengthMm >= 130 && first.lengthMm < 400 && first.estimatedLengthMm === first.lengthMm);
      assert.equal(document.wires.C1_2.metadata.lengthMm, first.lengthMm);
      assert.deepEqual([document.wires.C2_1.metadata.lengthMm, document.wires.C2_1.metadata.estimatedLengthMm], [600, undefined]);
      assert.match(validateProject(project).findings.filter((item) => item.ruleId === 'RC-CAB-007').map((item) => item.message).join(), /^2 of 3 conductors have an estimated length/);
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a replaced project keeps what was moved on its bench, and the estimate follows', () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-bench-')), path = join(home, 'bench.routecore');
  try {
    createProjectFromNetlist(netlist(), path);
    const before = read(path, (project, document) => {
      const bench = document.metadata.workbench, short = document.wires.C1_1.metadata.lengthMm;
      bench.bodies.find((body) => body.id === 'body:a').position.x -= 500;
      const editor = project.loadEditorDocument({});
      project.saveEditorDocument({ modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind, document, selectedEntities: [], reason: 'move' });
      return { x: bench.bodies.find((body) => body.id === 'body:a').position.x, short };
    });
    createProjectFromNetlist(netlist(), path, { force: true, keepBench: true });
    read(path, (_, document) => {
      assert.equal(document.metadata.workbench.bodies.find((body) => body.id === 'body:a').position.x, before.x);
      assert.equal(document.metadata.workbench.bodies.filter((body) => body.id === 'table').length, 1);
      assert.ok(document.wires.C1_1.metadata.lengthMm > before.short + 400);
    });
    createProjectFromNetlist(netlist(), path, { force: true });
    read(path, (_, document) => assert.equal(document.wires.C1_1.metadata.lengthMm, before.short));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a model file is read only when the caller allows it, and a bad one leaves a plain board', () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-bench-')), path = join(home, 'bench.routecore'), good = join(home, 'a.glb'), bad = join(home, 'b.glb');
  try {
    writeFileSync(good, Buffer.concat([Buffer.from('glTF'), Buffer.alloc(16)]));
    writeFileSync(bad, 'secret text');
    const left = () => read(path, (_, document) => document.metadata.workbench.bodies.find((body) => body.id === 'body:a'));
    createProjectFromNetlist(netlist(good), path);
    assert.equal(left().model, undefined);
    createProjectFromNetlist(netlist(good), path, { force: true, models: true });
    assert.equal(left().model.unitMm, 1000);
    const report = createProjectFromNetlist(netlist(bad), path, { force: true, models: true });
    assert.match(report.warnings[0], /not a GLB file/);
    assert.equal(left().panel.width, 60);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a plug sits in the connector of its board; pulled out by hand it stays out', () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-bench-')), path = join(home, 'bench.routecore');
  const list = (sockets = true) => { const made = netlist(); if (sockets) made.bodies[0].sockets = [{ id: 'J1', name: 'J1 valve', mpn: 'B3B-XH-A', x_mm: 10, y_mm: 90, plug: 'A' }, { id: 'J2', x_mm: 50, y_mm: 95, faces: 'bottom', assumed: true }, { id: 'bad' }]; return made; };
  const bench = () => read(path, (_, document) => document.metadata.workbench);
  try {
    createProjectFromNetlist(list(false), path);
    createProjectFromNetlist(list(), path, { force: true, keepBench: true });                    // the old bench knew no connectors
    let { bodies, mounts } = bench();
    const board = bodies.find((body) => body.id === 'body:a');
    assert.deepEqual(board.sockets.map((socket) => [socket.id, socket.position, socket.axis, socket.plug]), [['J1', { x: -20, y: 1.6, z: 40 }, { x: 0, y: 1, z: 0 }, 'A'], ['J2', { x: 20, y: 1.6, z: 45 }, { x: 0, y: 0, z: 1 }, undefined]]);
    assert.deepEqual([mounts.A.socket, mounts.A.position, mounts.B.socket], ['J1', { x: -20, y: 1.6, z: 40 }, undefined]);
    const editor = new ProjectDatabase(path);
    try {
      const { modelId, pageId, viewKind, document } = editor.loadEditorDocument({});
      pullOut(document.metadata.workbench, 'A');
      editor.saveEditorDocument({ modelId, pageId, viewKind, document, selectedEntities: [], reason: 'unplug' });
    } finally { editor.close(); }
    createProjectFromNetlist(list(), path, { force: true, keepBench: true });
    assert.equal(bench().mounts.A.socket, undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('a machine stands on the bench in its parts, with its cables over the clips that hold them', () => {
  const home = mkdtempSync(join(tmpdir(), 'routecore-bench-')), path = join(home, 'bench.routecore');
  const end = (id, body, at, axis) => ({ id, pins, mount: { body, at, axis, plug_mm: 0 } });
  const machine = (clipX = 40) => ({
    name: 'Machine',
    components: [end('z_start', 'leg:base', [0, 10, 0], [1, 0, 0]), end('a_end', 'leg:shin', [30, 10, 0], [-1, 0, 0])],
    wires: [wire('L', 'z_start', 'a_end', '1', { length_mm: 160 })],
    bodies: [{ id: 'leg:base', name: 'base', components: [], place: { at: [0, 100, 0], turn: [0, 0, 0] } }, { id: 'leg:shin', name: 'shin', components: [], place: { at: [100, 100, 0], turn: [0, 0, 90] } }],
    cables: [{ bundle: 'L', diameter_mm: 2, bend_mm: 4, straight_mm: 2, clips: [{ id: 'L.2', body: 'leg:base', at: [clipX, 10, 0] }, { id: 'L.3', body: 'leg:shin', at: [10, 10, 0] }] }],
  });
  try {
    assert.deepEqual(createProjectFromNetlist(machine(), path).warnings, []);
    read(path, (_, document) => {
      const bench = document.metadata.workbench, own = bench.cables['L|a_end|z_start'];
      assert.deepEqual(bench.bodies.map((body) => [body.id, body.position.x, body.rotationDeg.z]), [['body:leg:base', 0, 0], ['body:leg:shin', 100, 90]]);      // no table, no rows
      assert.deepEqual([bench.mounts.z_start.bodyId, bench.mounts.z_start.position.y, bench.mounts.a_end.axis.x], ['body:leg:base', 10, -1]);
      assert.deepEqual([own.held, own.straightMm, own.clips.map((clip) => clip.id)], [true, 2, ['L.3', 'L.2']]);                                                // from a_end on
      const report = testCable(bench, { key: 'L|a_end|z_start', a: 'a_end', b: 'z_start', diameterMm: 2, bendRadiusMm: 4, lengthMm: 160 }, new Map());
      assert.deepEqual(report.findings.filter((item) => item.level === 'error'), []);
      const short = testCable(bench, { key: 'L|a_end|z_start', a: 'a_end', b: 'z_start', diameterMm: 2, bendRadiusMm: 4, lengthMm: 80 }, new Map());
      assert.match(short.findings[0].text, /^Too short/);
    });
    createProjectFromNetlist(machine(55), path, { force: true, keepBench: true });
    read(path, (_, document) => assert.equal(document.metadata.workbench.cables['L|a_end|z_start'].clips[1].position.x, 55));                                       // as the machine says it now
  } finally { rmSync(home, { recursive: true, force: true }); }
});
