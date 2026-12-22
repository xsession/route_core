import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CABLING_DEFAULTS, awgToMm2, cablingConfig, computeCabling, currentCapacity, cutLength, parseSize, resistancePerMetre, sizeText, suggestSize } from '../apps/studio/public/js/cabling.js';
import { validateProject } from '../apps/studio/server/design-rules.mjs';
import { generateExport } from '../apps/studio/server/exporters.mjs';
import { createStudioServer } from '../apps/studio/server/http-server.mjs';
import { createProjectFromNetlist } from '../apps/studio/server/netlist.mjs';
import { ProjectDatabase } from '../apps/studio/server/project-database.mjs';
import { ProjectService } from '../apps/studio/server/project-service.mjs';

const folder = () => mkdtempSync(join(tmpdir(), 'routecore-cabling-'));
const pins = (list, side) => list.map((id) => ({ id, side, class: 'passive' }));
/** Two JST XH housings (3 A, 250 V, contacts AWG 22 to 28) and the wires between them. */
function cable(directory, wires, name = 'cable') {
  const path = join(directory, `${name}.routecore`);
  createProjectFromNetlist({ name, components: [
    { id: 'J1', kind: 'connector', mpn: 'XHP-4', x: 0, y: 0, pins: pins(['1', '2', '3', '4'], 'east') },
    { id: 'J2', kind: 'connector', mpn: 'XHP-4', x: 600, y: 0, pins: pins(['1', '2', '3', '4'], 'west') },
  ], wires: wires.map((wire, index) => ({ id: `W${index + 1}`, label: `W${index + 1}`, from: { component: 'J1', pin: String(index + 1) }, to: { component: 'J2', pin: String(index + 1) }, ...wire })) }, path);
  return new ProjectDatabase(path);
}
const rules = (project) => validateProject(project).findings.filter((finding) => finding.group === 'cabling').map((finding) => finding.ruleId);
const rows = (project, format) => generateExport(project, format).body.trim().split('\r\n').map((line) => line.split(','));

test('wire sizes: AWG and metric, both ways', () => {
  for (const [awg, mm2] of [[10, 5.26], [18, 0.823], [22, 0.326], [24, 0.205], [28, 0.081]]) assert.ok(Math.abs(awgToMm2(awg) / mm2 - 1) < 0.01, `AWG ${awg}`);
  assert.equal(parseSize('0,5 mm²'), 0.5);
  assert.equal(parseSize('AWG 20'), parseSize('20 awg'));
  assert.equal(sizeText(parseSize('4/0 AWG')), '4/0 AWG');
  assert.equal(sizeText(0.75), '0.75 mm²');
  for (const bad of ['', 'thick', '-1', '0', '1 2']) assert.equal(parseSize(bad), null, bad);
});

test('the current estimate is near the usual values of PVC wire in free air and falls in a bundle', () => {
  for (const [mm2, amps] of [[1.5, 16], [2.5, 22], [6, 37], [10, 52]]) {
    const found = currentCapacity(mm2, 1, CABLING_DEFAULTS);
    assert.ok(Math.abs(found / amps - 1) < 0.15, `${mm2} mm²: ${found} A against about ${amps} A`);
  }
  let last = Infinity;
  for (let loaded = 1; loaded <= 60; loaded += 1) {
    const found = currentCapacity(1, loaded, CABLING_DEFAULTS);
    assert.ok(found <= last && found > 0);
    last = found;
  }
  assert.equal(currentCapacity(1, 1, { ambientC: 80, insulationC: 70 }), 0);
});

test('lengths: entered before drawn, slack and ends, up to the next step', () => {
  const config = cablingConfig({ slackPercent: 5, endAllowanceMm: 20, setLengthStepMm: 10 });
  assert.equal(cutLength(1000, config), 1070);
  assert.equal(cutLength(0, config), 0);
  assert.deepEqual(cablingConfig({ slackPercent: 'x', ambientC: null }), { ...CABLING_DEFAULTS });
  const directory = folder();
  const project = cable(directory, [{ length_mm: 1234 }, {}]);
  try {
    project.setProjectSetting('cabling', { slackPercent: 5 });
    const { conductors } = computeCabling(project.loadEditorDocument({}).document, project.getCablingConfig());
    assert.equal(conductors[0].cutLengthMm, 1300);
    assert.equal(conductors[0].lengthFrom, 'entered');
    const cut = rows(project, 'cut-list-csv');
    assert.equal(cut[1][cut[0].indexOf('Cut/set length')], '1300');
    const bom = rows(project, 'bom-csv');
    assert.equal(bom.find((row) => row[2] === 'W1')[bom[0].indexOf('Quantity')], '1300');
  } finally { project.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('rules: thin wire, drop, fuse, contact range and ratings; a right cable passes', () => {
  const directory = folder();
  const open = [];
  const check = (name, wires) => { const project = cable(directory, wires, name); open.push(project); return rules(project); };
  try {
    assert.deepEqual(check('good', [{ gauge_awg: 22, length_mm: 500, current_a: 1, voltage_v: 24, fuse_a: 2 }]), []);
    assert.ok(check('thin', [{ gauge_awg: 28, length_mm: 100, current_a: 2.9, voltage_v: 240 }, ...Array(3).fill({ gauge_awg: 28, length_mm: 100, current_a: 2.9 })]).includes('RC-CAB-002'));
    assert.deepEqual(check('long', [{ gauge_awg: 24, length_mm: 20000, current_a: 1, voltage_v: 12 }]), ['RC-CAB-003']);
    assert.deepEqual(check('thick', [{ size_mm2: 2.5, length_mm: 100, current_a: 1 }]), ['RC-CAB-004', 'RC-CAB-004']);
    assert.deepEqual(check('nocurrent', [{ gauge_awg: 24, length_mm: 100 }]), ['RC-CAB-009'], 'nothing found must not mean nothing known');
    assert.deepEqual(check('rating', [{ gauge_awg: 22, length_mm: 100, current_a: 4, voltage_v: 400 }]), ['RC-CAB-005', 'RC-CAB-005', 'RC-CAB-006', 'RC-CAB-006']);
    assert.deepEqual(check('fuse', [{ gauge_awg: 24, length_mm: 100, current_a: 1, fuse_a: 16 }]), ['RC-CAB-008']);
    assert.deepEqual(check('empty', [{}]), ['RC-CAB-001', 'RC-CAB-007']);
  } finally { for (const project of open) project.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a suggested size carries the current and keeps the drop', () => {
  const config = cablingConfig({});
  for (let seed = 1; seed <= 300; seed += 1) {
    const result = { currentA: 0.1 * seed, fuseA: null, loadedInBundle: 1 + (seed % 12), voltageV: 24, cutLengthMm: 100 * (seed % 40) + 100 };
    const size = suggestSize(result, config);
    if (!size) continue;
    assert.ok(currentCapacity(size, result.loadedInBundle, config) >= result.currentA);
    assert.ok(2 * result.currentA * resistancePerMetre(size, config.insulationC) * result.cutLengthMm / 1000 <= 24 * 0.03 + 1e-9);
  }
});

test('the connection table names its columns rightly and lists every conductor of a pin', () => {
  const directory = folder();
  const project = cable(directory, [{}, { from: { component: 'J1', pin: '1' } }]);
  try {
    const table = rows(project, 'connection-table-csv');
    assert.deepEqual(table[0], ['Component', 'Pin', 'Function', 'Destination', 'Wire']);
    assert.deepEqual(table.filter((row) => row[0] === 'J1' && row[1] === '1').map((row) => row.slice(3)), [['J2.1', 'W1'], ['J2.2', 'W2']]);
    assert.equal(rows(project, 'wire-labels-csv').length, 1 + 4);
    const steps = rows(project, 'harness-test-csv').slice(1);
    assert.equal(steps.filter((row) => row[1] === 'continuity').length, 2);
    assert.ok(steps.filter((row) => row[1] === 'isolation').every((row) => row[5] === 'OPEN'));
    assert.ok(generateExport(project, 'workbook-xlsx').body.length > 1000);
  } finally { project.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a damaged or newer file is refused, unchanged, and the open project stays usable', () => {
  const directory = folder();
  const service = new ProjectService({ home: directory });
  try {
    service.createProject({ path: join(directory, 'a.routecore'), name: 'A', template: 'sample' });
    writeFileSync(join(directory, 'junk.routecore'), 'not a database, only text that is long enough to be taken for a file '.repeat(20));
    assert.throws(() => service.openProject(join(directory, 'junk.routecore')), /not a RouteCore project/u);
    assert.equal(service.requireProject().getMeta().name, 'A');
    service.createProject({ path: join(directory, 'b.routecore'), name: 'B', template: 'blank' });
    service.openProject(join(directory, 'a.routecore'));
    const newer = new DatabaseSync(join(directory, 'b.routecore'));
    newer.exec('PRAGMA user_version = 99'); newer.close();
    assert.throws(() => service.openProject(join(directory, 'b.routecore')), /newer RouteCore/u);
    const after = new DatabaseSync(join(directory, 'b.routecore'));
    assert.equal(after.prepare('PRAGMA user_version').get().user_version, 99); after.close();
    assert.throws(() => service.createProject({ path: join(directory, 'a.routecore'), name: 'again' }), /already exists/u);
    assert.equal(service.requireProject().getMeta().name, 'A');
  } finally { service.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('HTTP: another site cannot write or read, and an outdated window cannot overwrite', async () => {
  const directory = folder();
  const service = new ProjectService({ home: directory });
  service.createProject({ path: join(directory, 'a.routecore'), name: 'A', template: 'sample' });
  const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
  const base = `http://127.0.0.1:${running.port}`;
  try {
    const foreign = await fetch(`${base}/api/projects/new`, { method: 'POST', headers: { origin: 'http://elsewhere.example', 'content-type': 'text/plain' }, body: JSON.stringify({ path: join(directory, 'x') }) });
    assert.equal(foreign.status, 403);
    const { request } = await import('node:http');
    const rebound = await new Promise((done, fail) => { const sent = request(`${base}/api/bootstrap`, { headers: { host: 'elsewhere.example' } }, (answer) => { answer.resume(); done(answer.statusCode); }); sent.on('error', fail); sent.end(); });
    assert.equal(rebound, 403);
    const editor = await (await fetch(`${base}/api/project/document`)).json();
    const save = (mark, hash) => fetch(`${base}/api/project/document`, { method: 'PUT', body: JSON.stringify({ modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind, baseContentHash: hash, document: { ...editor.document, metadata: { mark } } }) });
    const first = await save('one', editor.contentHash);
    assert.equal(first.status, 200);
    assert.equal((await save('two', editor.contentHash)).status, 409);
    assert.equal((await save('two', (await first.json()).contentHash)).status, 200);
  } finally { await new Promise((done) => running.server.close(done)); service.close(); rmSync(directory, { recursive: true, force: true }); }
});
