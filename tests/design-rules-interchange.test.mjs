import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';
import { deriveNets, runDesignRules, setWaiver, validateProject } from '../apps/studio/server/design-rules.mjs';
import { availableExports, generateExport } from '../apps/studio/server/exporters.mjs';
import { detectFormat, netlistFromKicad, parseCsv, parseYaml, stageImport } from '../apps/studio/server/importers.mjs';
import { createProjectFromNetlist } from '../apps/studio/server/netlist.mjs';
import { ProjectDatabase } from '../apps/studio/server/project-database.mjs';
import { ProjectService } from '../apps/studio/server/project-service.mjs';
import { createStudioServer } from '../apps/studio/server/http-server.mjs';
import { buildWorkbook } from '../apps/studio/server/xlsx.mjs';
import { createTools, handleMessage } from '../scripts/mcp-server.mjs';

const cli = fileURLToPath(new URL('../scripts/routecore.mjs', import.meta.url));
const mcp = fileURLToPath(new URL('../scripts/mcp-server.mjs', import.meta.url));

const NETLIST = {
  name: 'Rule fixture',
  components: [
    { id: 'PSU', pins: [{ id: 'V', label: '+24V', class: 'power-output' }, { id: 'G', label: 'GND', class: 'ground' }] },
    { id: 'ECU', pins: [{ id: '1', label: 'VIN', class: 'power-input', side: 'west' }, { id: '2', label: 'GND', class: 'ground', side: 'west' },
      { id: '3', label: 'TX', class: 'signal-output' }, { id: '4', label: 'SPARE', class: 'power-input' }] },
    { id: 'SNS', pins: [{ id: 'o', label: 'OUT', class: 'signal-output', side: 'west' }, { id: 'p', label: 'OUT', class: 'passive' }] },
  ],
  wires: [
    { id: 'W1', label: 'V24', from: { component: 'PSU', pin: 'V' }, to: { component: 'ECU', pin: '1' } },
    { id: 'W2', label: 'GND', from: { component: 'PSU', pin: 'G' }, to: { component: 'ECU', pin: '2' } },
    { id: 'W3', label: 'TX', from: { component: 'ECU', pin: '3' }, to: { component: 'SNS', pin: 'o' } },
    { id: 'W4', label: 'V24', from: { component: 'ECU', pin: '1' }, to: { component: 'ECU', pin: '2' } },
  ],
};

function fixture(t, netlist = NETLIST) {
  const directory = mkdtempSync(join(tmpdir(), 'routecore-rules-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'fixture.routecore');
  createProjectFromNetlist(netlist, path);
  return { directory, path };
}

function unzip(buffer) {
  const files = new Map();
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = buffer.readUInt32LE(end + 16);
  for (let n = buffer.readUInt16LE(end + 10); n > 0; n -= 1) {
    const nameLength = buffer.readUInt16LE(at + 28);
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const local = buffer.readUInt32LE(at + 42);
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    files.set(name, inflateRawSync(buffer.subarray(start, start + buffer.readUInt32LE(at + 20))).toString('utf8'));
    at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
  }
  return files;
}

test('nets follow continuity through shared pins and the rules find what is wrong', (t) => {
  const { path } = fixture(t);
  const project = new ProjectDatabase(path);
  t.after(() => project.close());
  const document = project.loadEditorDocument({}).document;
  const nets = deriveNets(document);
  // W1, W2 and W4 meet on ECU.1 and ECU.2: one net with two signals. W3 is its own net.
  assert.equal(nets.length, 2);
  const joined = nets.find((net) => net.wireIds.includes('W1'));
  assert.deepEqual([...joined.wireIds].sort(), ['W1', 'W2', 'W4']);
  assert.deepEqual(joined.signals, ['GND', 'V24']);
  assert.equal(joined.pins.length, 4);

  const { findings, summary } = runDesignRules(document);
  const ids = (rule) => findings.filter((finding) => finding.ruleId === rule);
  assert.equal(ids('RC-STR-001').length, 0);
  assert.equal(ids('RC-STR-003').length, 1, 'SNS has the label OUT twice');
  assert.equal(ids('RC-ELE-001').length, 1, 'V24 and GND are joined');
  assert.equal(ids('RC-ELE-002').length, 2, 'power output on ground, and two outputs on TX');
  assert.equal(ids('RC-ELE-003').length, 1, 'ECU.SPARE is a power input without a conductor');
  assert.match(ids('RC-ELE-003')[0].message, /SPARE/);
  assert.equal(ids('RC-BOM-001').length, 3);
  assert.equal(summary.error, 3);
  const copy = structuredClone(document);
  copy.components.SNS.designator = 'ECU';              // a project file refuses this; an editor document can hold it
  assert.equal(runDesignRules(copy).findings.filter((finding) => finding.ruleId === 'RC-STR-001').length, 1);
  assert.deepEqual(runDesignRules(document, { severity: { 'RC-BOM-001': 'off', 'RC-ELE-001': 'warning' } }).findings.filter((f) => f.ruleId === 'RC-BOM-001' || (f.ruleId === 'RC-ELE-001' && f.severity !== 'warning')), []);

  const report = validateProject(project);
  assert.equal(report.schema, 'routecore-validation/1');
  assert.equal(report.passed, false);
  const target = report.findings.find((finding) => finding.ruleId === 'RC-ELE-001');
  setWaiver(project, target.fingerprint, 'bench fixture');
  const waived = validateProject(project);
  assert.equal(waived.summary.waived, 1);
  assert.equal(waived.summary.error, report.summary.error - 1);
  assert.equal(waived.findings.find((finding) => finding.fingerprint === target.fingerprint).waiverReason, 'bench fixture');
  setWaiver(project, target.fingerprint, null);
  assert.equal(validateProject(project).summary.waived, 0);
});

test('a clean two-connector cable passes', (t) => {
  const { path } = fixture(t, {
    name: 'Clean',
    components: [{ id: 'J1', kind: 'connector', pins: [{ id: '1', class: 'passive' }, { id: '2', class: 'passive' }] }, { id: 'J2', kind: 'connector', pins: [{ id: '1', class: 'passive', side: 'west' }, { id: '2', class: 'passive', side: 'west' }] }],
    wires: [{ id: 'W1', label: 'A', from: { component: 'J1', pin: '1' }, to: { component: 'J2', pin: '1' } }, { id: 'W2', label: 'B', from: { component: 'J1', pin: '2' }, to: { component: 'J2', pin: '2' } }],
  });
  const project = new ProjectDatabase(path);
  t.after(() => project.close());
  const report = validateProject(project);
  assert.equal(report.passed, true, JSON.stringify(report.findings.filter((finding) => finding.severity === 'error')));
  assert.deepEqual(report.findings.filter((finding) => finding.group !== 'geometry').map((finding) => finding.ruleId), ['RC-BOM-001', 'RC-BOM-001', 'RC-CAB-001', 'RC-CAB-007']);
});

test('every export format produces output, and the new tables hold the model', (t) => {
  const { path } = fixture(t);
  const project = new ProjectDatabase(path);
  t.after(() => project.close());
  for (const entry of availableExports()) {
    const output = generateExport(project, entry.id);
    assert.ok(Buffer.byteLength(output.body) > 20, entry.id);
    assert.ok(output.filename.endsWith(`.${entry.extension}`), `${entry.id}: ${output.filename}`);
  }
  const wires = parseCsv(generateExport(project, 'wire-list-csv').body);
  assert.equal(wires.length, 5);
  const header = wires[0];
  const w1 = Object.fromEntries(wires[1].map((cell, index) => [header[index], cell]));
  assert.equal(w1['Wire ID'], 'W1');
  assert.equal(w1.From, 'PSU');
  assert.equal(w1['From pin'], '+24V');
  assert.equal(w1['To pin'], 'VIN');
  assert.ok(Number(w1['Set length']) >= Number(w1['Routed length']) && Number(w1['Routed length']) > 0);
  assert.equal(parseCsv(generateExport(project, 'termination-schedule-csv').body).length, 1 + 8, 'two ends per conductor');
  const nets = parseCsv(generateExport(project, 'net-table-csv').body);
  assert.equal(nets.length, 3);
  assert.equal(JSON.parse(generateExport(project, 'netlist-json').body).nets.length, 2);
  assert.equal(JSON.parse(generateExport(project, 'cut-list-json').body).wires.length, 4);
  assert.equal(JSON.parse(generateExport(project, 'bom-json').body).schema, 'routecore-bom/1');
  assert.equal(JSON.parse(generateExport(project, 'validation-json').body).passed, false);

  const workbook = unzip(generateExport(project, 'workbook-xlsx').body);
  assert.ok(workbook.has('[Content_Types].xml') && workbook.has('xl/workbook.xml') && workbook.has('xl/styles.xml'));
  const sheetNames = [...workbook.get('xl/workbook.xml').matchAll(/<sheet name="([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(sheetNames, ['BOM', 'Connection Table', 'Wire List', 'Cut List', 'Termination Schedule', 'Pinout', 'Net Table', 'Cabling', 'Wire Labels', 'Harness Test', 'Continuity', 'Tools', 'Validation', 'Revision Summary']);
  assert.match(workbook.get('xl/worksheets/sheet3.xml'), /<t xml:space="preserve">Wire ID<\/t>/);
  assert.match(workbook.get('xl/worksheets/sheet3.xml'), /<c r="A2"><v>1<\/v><\/c>/, 'numbers are numeric cells');
});

test('the workbook writer escapes text and keeps sheet names legal', () => {
  const files = unzip(buildWorkbook([{ name: 'A/B:C*', rows: [['x<y', 'n'], ['a & "b"', 1.5]] }, { name: 'a b c ', rows: [] }]));
  assert.match(files.get('xl/workbook.xml'), /<sheet name="A B C "/);
  assert.match(files.get('xl/workbook.xml'), /sheetId="2"/);
  assert.match(files.get('xl/worksheets/sheet1.xml'), /x&lt;y/);
  assert.match(files.get('xl/worksheets/sheet1.xml'), /a &amp; &quot;b&quot;/);
  assert.match(files.get('xl/worksheets/sheet1.xml'), /<v>1\.5<\/v>/);
});

test('a wiring schedule is staged, checked and committed as a whole', (t) => {
  const staged = stageImport('csv', 'Wire;From;From pin;To;To pin;Signal;Colour\r\nW1;J1;1;J2;A;VBAT;red\r\nW2;J1.2;;U1:GND;;"GND; chassis";bk\r\nW3;J1;;J2;1;X;mauve\r\n');
  assert.deepEqual(staged.summary, { components: 3, pins: 4, wires: 2, skipped: 0 });
  assert.equal(staged.warnings.length, 1);
  assert.match(staged.warnings[0], /row 4/);
  assert.equal(staged.netlist.wires[1].label, 'GND; chassis');
  assert.equal(staged.netlist.wires[0].color, '#dc2626');
  assert.equal(staged.netlist.components.find((component) => component.id === 'J2').pins[0].side, 'west');
  assert.throws(() => stageImport('csv', 'a,b\n1,2\n'), /From/);
  assert.throws(() => stageImport('netlist', '{"x":1}'), /components/);
  assert.equal(detectFormat('x.net', '(export (version "E"))'), 'kicad');
  assert.equal(detectFormat('x.yml', 'connectors:\n'), 'wireviz');
  assert.equal(detectFormat('x.csv', 'From,To\n'), 'csv');
  assert.equal(detectFormat('x.json', '{"components":[]}'), 'netlist');
});

test('a KiCad netlist becomes components and chained conductors', () => {
  const text = `(export (version "E") (design (source "/work/board.kicad_sch"))
    (components (comp (ref "J1") (value "Conn_01x02")) (comp (ref "J2") (value "Conn_01x02")) (comp (ref "U1") (value "MCU")) (comp (ref "R1") (value "1k")))
    (nets
      (net (code "1") (name "/CAN_H") (node (ref "J1") (pin "1") (pinfunction "Pin_1") (pintype "passive")) (node (ref "U1") (pin "7") (pinfunction "CANH") (pintype "bidirectional")) (node (ref "J2") (pin "1") (pintype "passive")))
      (net (code "2") (name "GND") (node (ref "J1") (pin "2") (pintype "power_in")) (node (ref "J2") (pin "2") (pintype "passive")))
      (net (code "3") (name "unconnected-(U1-Pad9)") (node (ref "U1") (pin "9") (pintype "output")))))`;
  const all = netlistFromKicad(text);
  assert.equal(all.netlist.name, 'board');
  assert.deepEqual(all.netlist.components.map((component) => component.id), ['J1', 'J2', 'U1']);
  assert.equal(all.netlist.wires.length, 3);
  assert.equal(all.netlist.components.find((component) => component.id === 'U1').pins[0].class, 'bidirectional');
  assert.equal(all.netlist.components.find((component) => component.id === 'J1').pins[1].class, 'power-input');
  assert.match(all.warnings.join('\n'), /CAN_H: 3 pins/);
  const connectors = netlistFromKicad(text, { refs: '^J' });
  assert.deepEqual(connectors.netlist.wires.map((wire) => [wire.label, wire.from.component, wire.to.component]), [['CAN_H', 'J1', 'J2'], ['GND', 'J1', 'J2']]);
  assert.throws(() => netlistFromKicad('(kicad_sch)'), /not a KiCad netlist/);
});

test('WireViz: the YAML reader, the import, and a round trip through the export', (t) => {
  const yaml = `# demo
connectors:
  X1:
    type: D-Sub   # nine pins
    subtype: female
    pinlabels: [DCD, RX, TX, DTR, GND]
  X2:
    type: "Molex: KK 254"
    pincount: 3
    pinlabels:
      - GND
      - RX
      - TX
cables:
  W1:
    gauge: 0.25 mm2
    length: 0.2
    wirecount: 3
    colors: [BK, RD, GN]
    shield: true
connections:
  -
    - X1: [5, 2, 3]
    - W1: [1-3]
    - X2: [1, 3, 2]
  - - X1: 1
    - X2: GND
`;
  const data = parseYaml(yaml);
  assert.equal(data.connectors.X1.type, 'D-Sub');
  assert.equal(data.connectors.X2.type, 'Molex: KK 254');
  assert.deepEqual(data.connectors.X2.pinlabels, ['GND', 'RX', 'TX']);
  assert.equal(data.cables.W1.length, 0.2);
  assert.equal(data.cables.W1.shield, true);
  assert.deepEqual(data.connections[0][1], { W1: ['1-3'] });
  assert.deepEqual(data.connections[1], [{ X1: 1 }, { X2: 'GND' }]);
  assert.deepEqual(parseYaml('a: {b: [1, "x, y"], c: null}\nd: \'it\'\'s\'\n'), { a: { b: [1, 'x, y'], c: null }, d: "it's" });
  assert.throws(() => parseYaml('a:\n\tb: 1\n'), /tabs/);

  const staged = stageImport('wireviz', yaml);
  assert.deepEqual(staged.summary, { components: 2, pins: 8, wires: 4, skipped: 0 });
  assert.deepEqual(staged.netlist.wires.map((wire) => [wire.id, wire.from.pin, wire.to.pin, wire.color]), [
    ['W1.1', '5', '1', '#111827'], ['W1.2', '2', '3', '#dc2626'], ['W1.3', '3', '2', '#16a34a'], ['W4', '1', '1', undefined]]);

  const { directory, path } = fixture(t, staged.netlist);
  const project = new ProjectDatabase(path);
  const exported = generateExport(project, 'wireviz-yaml').body;
  project.close();
  const again = stageImport('wireviz', exported);
  assert.equal(again.summary.wires, 4);
  const ends = (netlist) => netlist.wires.map((wire) => `${wire.from.component}.${wire.from.pin}-${wire.to.component}.${wire.to.pin}`).sort();
  // The export numbers pins by position; X1 has pins 1..5 and X2 1..3, so positions equal the ids here.
  assert.deepEqual(ends(again.netlist), ends(staged.netlist));
  assert.ok(existsSync(directory));
});

test('the HTTP API validates, previews an import and commits it into the open model or a new project', async (t) => {
  const { directory, path } = fixture(t);
  mkdirSync(join(directory, 'home'));
  const service = new ProjectService({ home: join(directory, 'home') });
  service.openInitial(path);
  const running = await createStudioServer(service, { host: '127.0.0.1', port: 0 });
  t.after(() => new Promise((resolve) => running.server.close(() => { service.close(); resolve(); })));
  const base = `http://127.0.0.1:${running.port}`;
  const call = async (method, route, body) => {
    const response = await fetch(base + route, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    return [response.status, await response.json()];
  };
  const [status, report] = await call('GET', '/api/project/validation');
  assert.equal(status, 200);
  assert.equal(report.passed, false);
  const [, rules] = await call('GET', '/api/project/design-rules');
  assert.ok(rules.rules.some((rule) => rule.id === 'RC-ELE-001'));
  const finding = report.findings.find((entry) => entry.ruleId === 'RC-ELE-001');
  await call('PUT', '/api/project/design-rules/waiver', { fingerprint: finding.fingerprint, reason: 'legacy drawing' });
  assert.equal((await call('GET', '/api/project/validation'))[1].summary.waived, 1);

  const text = 'From,From pin,To,To pin,Signal\nJ9,1,ECU,3,AUX\n';
  const [previewStatus, preview] = await call('POST', '/api/import/preview', { text, filename: 'aux.csv' });
  assert.equal(previewStatus, 200);
  assert.equal(preview.format, 'csv');
  assert.deepEqual(preview.summary, { components: 2, pins: 2, wires: 1, skipped: 0 });
  const before = (await call('GET', '/api/project/document'))[1].document.componentOrder.length;
  const [, committed] = await call('POST', '/api/import/commit', { text, filename: 'aux.csv', target: 'current' });
  assert.equal(committed.target, 'current');
  const after = (await call('GET', '/api/project/document'))[1].document;
  assert.equal(after.componentOrder.length, before + 1, 'J9 is new, ECU exists and is kept');
  assert.match(committed.warnings.join('\n'), /duplicate id ECU/);
  assert.equal(committed.wires, 5, 'the new conductor lands on the pin ECU already has');
  assert.deepEqual(after.wires[after.wireOrder.at(-1)].target, { kind: 'port', componentId: 'ECU', portId: 'ECU:3' });

  const [badStatus] = await call('POST', '/api/import/preview', { text: 'nothing', format: 'kicad' });
  assert.ok(badStatus >= 400);
  const target = join(directory, 'second.routecore');
  const [, created] = await call('POST', '/api/import/commit', { text, format: 'csv', path: target, name: 'Second' });
  assert.equal(created.target, 'new');
  assert.ok(existsSync(target));
  assert.equal((await call('GET', '/api/project/workspace'))[1].path, target);
  assert.equal((await call('GET', '/api/imports'))[1].length, 4);
});

test('the command line tool: import, summary, validate, export, diff, with its exit codes', (t) => {
  const { directory, path } = fixture(t);
  const env = { ...process.env, ROUTECORE_HOME: join(directory, 'home') };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env, cwd: directory });
  const schedule = join(directory, 'schedule.csv');
  writeFileSync(schedule, 'Wire,From,From pin,To,To pin,Signal,Colour\nW1,J1,1,J2,1,VBAT,red\nW2,J1,2,J2,2,GND,black\n');
  const dry = run('import', schedule, '--dry-run', '--json');
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(JSON.parse(dry.stdout).committed, false);
  const target = join(directory, 'cable.routecore');
  assert.equal(run('import', schedule, '--output', target).status, 0);
  assert.equal(run('import', schedule, '--output', target).status, 3, 'the target exists');
  assert.equal(run('import', schedule, '--output', target, '--force').status, 0);
  assert.equal(run('import', join(directory, 'none.csv'), '--output', target).status, 2);
  assert.equal(run('project', 'frobnicate', target).status, 2);

  const summary = JSON.parse(run('project', 'summary', target, '--json').stdout);
  assert.deepEqual(summary.counts, { components: 2, conductors: 2, nets: 2, revisions: 0, bomItems: 0 });
  assert.equal(run('project', 'validate', target).status, 0);
  assert.equal(run('project', 'validate', target, '--fail-on', 'info').status, 1);
  const bad = run('project', 'validate', path, '--jsonl');
  assert.equal(bad.status, 1);
  assert.ok(bad.stdout.trim().split('\n').every((line) => JSON.parse(line).ruleId));

  const out = join(directory, 'out');
  const exported = run('project', 'export', target, '--format', 'wire-list-csv,workbook-xlsx,wireviz-yaml', '--output', out, '--json');
  assert.equal(exported.status, 0, exported.stderr);
  const files = JSON.parse(exported.stdout);
  assert.equal(files.length, 3);
  assert.ok(files.every((file) => existsSync(file.path)));
  assert.equal(readFileSync(files[1].path).subarray(0, 2).toString(), 'PK');
  assert.equal(run('project', 'export', target, '--format', 'nonsense').status, 2);

  const diff = JSON.parse(run('project', 'diff', target, path, '--json').stdout);
  assert.equal(diff.identical, false);
  assert.deepEqual(diff.components.removed.sort(), ['J1', 'J2']);
  assert.equal(JSON.parse(run('project', 'diff', target, target, '--json').stdout).identical, true);
  assert.equal(run('revision', 'create', target, '--name', 'A', '--message', 'first').status, 0);
  assert.equal(JSON.parse(run('project', 'summary', target, '--json').stdout).counts.revisions, 1);
  assert.equal(run('assembly', 'generate', target, '--name', 'Bench cable').status, 0);
  assert.equal(JSON.parse(run('project', 'summary', target, '--json').stdout).models.length, 2);
  assert.match(run('rules').stdout, /RC-ELE-001/);
  assert.match(run('parts', 'search').stdout, /component|cable|No parts/);
  assert.match(run('--help').stdout, /project validate/);
});

test('the MCP server lists its tools, keeps to its root and can run read-only', (t) => {
  const { directory, path } = fixture(t);
  process.env.ROUTECORE_HOME = join(directory, 'home');
  t.after(() => { delete process.env.ROUTECORE_HOME; });
  const tools = createTools({ root: directory });
  const call = (name, args = {}) => {
    const reply = handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, tools);
    return { error: reply.result.isError, value: reply.result.isError ? reply.result.content[0].text : JSON.parse(reply.result.content[0].text) };
  };
  assert.equal(handleMessage({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, tools).result.serverInfo.name, 'routecore');
  assert.equal(handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, tools), null);
  const listed = handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, tools).result.tools;
  for (const name of ['list_projects', 'get_project_summary', 'get_model_state', 'search_local_parts', 'validate_design', 'generate_assembly', 'preview_assembly_sync', 'export_documents', 'undo_batch']) {
    assert.ok(listed.some((tool) => tool.name === name && tool.inputSchema.type === 'object'), name);
  }
  assert.deepEqual(call('list_projects').value.map((item) => item.path), ['fixture.routecore']);
  assert.equal(call('get_project_summary', { project: 'fixture' }).value.counts.conductors, 4);
  assert.equal(call('get_model_state', { project: 'fixture.routecore' }).value.nets.length, 2);
  assert.equal(call('validate_design', { project: 'fixture' }).value.passed, false);
  const outside = call('get_project_summary', { project: '../../etc/passwd' });
  assert.ok(outside.error);
  assert.match(outside.value, /outside the projects root|No project/);
  assert.ok(call('get_project_summary', { project: '/etc/hosts' }).error);

  const csv = 'From,From pin,To,To pin,Signal\nJ1,1,J2,1,A\n';
  assert.equal(call('preview_import', { format: 'csv', text: csv }).value.summary.wires, 1);
  const imported = call('import_design', { format: 'csv', text: csv, project: 'made' });
  assert.equal(imported.value.path, 'made.routecore');
  assert.ok(call('import_design', { format: 'csv', text: csv, project: 'made' }).error, 'no silent overwrite');
  assert.equal(call('import_design', { format: 'csv', text: 'From,From pin,To,To pin\nJ3,1,J1,1\n', project: 'made', into: true }).value.components, 3);
  const log = call('undo_batch', { project: 'made' }).value;
  assert.ok(Array.isArray(log) && log.length >= 2);
  const files = call('export_documents', { project: 'made', formats: ['net-table-csv'] }).value;
  assert.equal(files[0].path, join('exports', 'made', 'Imported-wiring-schedule-net-table.csv'));
  assert.ok(existsSync(join(directory, files[0].path)));
  assert.equal(call('create_revision', { project: 'made', name: 'R1' }).error, false);
  assert.equal(handleMessage({ jsonrpc: '2.0', id: 3, method: 'nope' }, tools).error.code, -32601);

  const readOnly = createTools({ root: directory, readOnly: true });
  assert.ok(!readOnly.some((tool) => tool.write));
  assert.ok(readOnly.some((tool) => tool.name === 'validate_design'));

  const replies = execFileSync(process.execPath, [mcp, '--root', directory, '--read-only'], {
    input: `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\nnot json\n${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_projects', arguments: {} } })}\n`,
    encoding: 'utf8', env: { ...process.env, ROUTECORE_HOME: join(directory, 'home') },
  }).trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(replies.length, 3);
  assert.equal(replies[1].error.code, -32700);
  assert.equal(JSON.parse(replies[2].result.content[0].text).length, 2);
  assert.ok(existsSync(path));
});
