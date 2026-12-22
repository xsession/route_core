// Drawing sets over several sheets: tags, cross-references, terminals, PLC lists, numbering and the printed book.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PlantModel, parseTag, plantReports, plcAddress, renumber } from '../apps/studio/public/js/plant.js';
import { emptyWorkbench, mountDevices, PLATE_RULES } from '../apps/studio/public/js/workbench.js';
import { CABLING_DEFAULTS } from '../apps/studio/public/js/cabling.js';
import { deriveNets, validateProject } from '../apps/studio/server/design-rules.mjs';
import { availableExports, generateExport } from '../apps/studio/server/exporters.mjs';
import { createProjectFromNetlist } from '../apps/studio/server/netlist.mjs';
import { movePlant, numberPlant, plantOverview } from '../apps/studio/server/plant.mjs';
import { ProjectDatabase } from '../apps/studio/server/project-database.mjs';

const pins = (...list) => list.map((item) => { const [id, side = 'west', fn = '', label = id] = item.split('|'); return { id, side, function: fn, label, class: 'passive' }; });
const part = (id, x, list, electrical, designator = id) => ({ id, designator, kind: 'device', x, y: 0, pins: pins(...list), electrical });
const wire = (id, from, to, metadata = {}, signal = '') => ({ id, label: '', signal, from: { component: from[0], pin: from[1] }, to: { component: to[0], pin: to[1] }, metadata });
/** The editor document of a small netlist, with the electrical data set. */
function drawing(directory, name, components, wires, sheet = {}) {
  const path = join(directory, `${name}.routecore`);
  createProjectFromNetlist({ name, components, wires }, path);
  const project = new ProjectDatabase(path);
  const { document } = project.loadEditorDocument({ viewKind: 'layout' });
  project.close();
  for (const item of components) {
    const component = document.components[item.id];
    component.designator = item.designator;
    component.metadata = { ...component.metadata, electrical: item.electrical };
    for (const pin of component.ports) { const given = item.pins.find((entry) => entry.id === pin.id || pin.id.endsWith(`:${entry.id}`) || pin.label === entry.id); pin.label = given.label; pin.function = given.function; pin.side = given.side; }
  }
  for (const item of wires) Object.assign(document.wires[item.id], { label: item.label, signal: item.signal, metadata: { ...document.wires[item.id].metadata, ...item.metadata } });
  document.metadata = { ...document.metadata, sheet };
  return document;
}
const core = (cable, label) => ({ cableTag: cable, cableCoreLabel: label, cableName: 'Control cable 4 x 0.75' });

/**
 * Sheet 1: PLC output Q0.0 → terminal X1:1 → coil K1; Q0.1 to the interruption point MOTOR. Sheet 2: contact 13-14 of K1,
 * MOTOR again, and a sensor behind terminal X1:2, which is on sheet 2 only, to PLC input I0.0 of the same card.
 */
function plant(directory) {
  const one = drawing(directory, 'one', [
    part('A1', 0, ['1|east|Q0.0', '2|east|Q0.1'], { role: 'plc' }),
    part('X1', 300, ['a|west||1', 'b|east||1'], { role: 'terminal' }),
    part('K1', 600, ['A1|west', 'A2|east'], { role: 'device' }),
    part('L1', 300, ['1|west'], { role: 'link' }, 'MOTOR'),
  ], [wire('w1', ['A1', '1'], ['X1', 'a']), wire('w2', ['X1', 'b'], ['K1', 'A1'], core('W1', '1')), wire('w3', ['A1', '2'], ['L1', '1'])], { plant: 'PUMP', location: 'CAB' });
  const two = drawing(directory, 'two', [
    part('K1c', 0, ['13|west', '14|east'], { role: 'part', contact: 'NO' }, 'K1'),
    part('L2', 300, ['1|west'], { role: 'link' }, 'MOTOR'),
    part('A1b', 0, ['11|east|%E0.0'], { role: 'plc' }, 'A1'),
    part('X1b', 300, ['a|west||2', 'b|east||2'], { role: 'terminal' }, 'X1'),
    part('B7', 600, ['1|west'], { role: 'device', location: 'FIELD' }),
  ], [wire('v1', ['K1c', '14'], ['L2', '1']), wire('v2', ['A1b', '11'], ['X1b', 'a']), wire('v3', ['X1b', 'b'], ['B7', '1'], core('W1', '2'))], { plant: 'PUMP', location: 'CAB' });
  return [{ id: 'p1', name: 'Control', document: one }, { id: 'p2', name: 'Field', document: two }];
}
const report = (model, id) => plantReports(model, CABLING_DEFAULTS).find((item) => item.id === id).rows.map((row) => row.cells);
const inFolder = (work) => () => { const directory = mkdtempSync(join(tmpdir(), 'routecore-plant-')); try { return work(directory); } finally { rmSync(directory, { recursive: true, force: true }); } };

test('tags and PLC addresses', () => {
  assert.deepEqual(parseTag('=A1+C2-K3:13'), { plant: 'A1', location: 'C2', device: 'K3', pin: '13' });
  assert.deepEqual(parseTag('K3'), { plant: '', location: '', device: 'K3', pin: '' });
  assert.deepEqual(parseTag('+C2-X1'), { plant: '', location: 'C2', device: 'X1', pin: '' });
  assert.equal(parseTag('  '), null);
  assert.equal(plcAddress('%E1.7').text, 'I1.7');
  assert.equal(plcAddress('A0.2').text, 'Q0.2');
  assert.deepEqual([plcAddress('IW64').bit, plcAddress('IW64').bits], [512, 16]);
  for (const bad of ['I0', 'I0.8', 'IW2.1', 'X0.1', '24V', '']) assert.equal(plcAddress(bad), null, bad);
});

test('potentials run over sheets, terminals and interruption points', inFolder((directory) => {
  const model = new PlantModel(plant(directory));
  const joined = model.potentials.map((item) => item.pins.map((pin) => `${pin.tag}:${pin.label}`).sort());
  assert.deepEqual(joined.sort(), [
    ['=PUMP+CAB-A1:1', '=PUMP+CAB-K1:A1', '=PUMP+CAB-X1:1'],
    ['=PUMP+CAB-A1:11', '=PUMP+CAB-X1:2', '=PUMP+FIELD-B7:1'],
    ['=PUMP+CAB-A1:2', '=PUMP+CAB-K1:14'],
  ].sort());
  assert.equal(model.potentialOfWire(1, 'v1').name, 'MOTOR');
  assert.equal(model.devices.size, 4);
}));

test('lists: terminals, cables, PLC and cross-references', inFolder((directory) => {
  const model = new PlantModel(plant(directory));
  assert.deepEqual(report(model, 'terminals'), [
    ['=PUMP+CAB-X1', '1', '', '', '=PUMP+CAB-A1:1', '', '=PUMP+CAB-K1:A1', 'W1:1', '/1'],
    ['=PUMP+CAB-X1', '2', '', '', '=PUMP+CAB-A1:11', '', '=PUMP+FIELD-B7:1', 'W1:2', '/2'],
  ]);
  const plc = report(model, 'plc');
  assert.deepEqual(plc.map((row) => [row[0], row[5], row[6], row[7]]), [
    ['I0.0', '=PUMP+FIELD-B7:1', '=PUMP+CAB-X1:2', '/2'], ['Q0.0', '=PUMP+CAB-K1:A1', '=PUMP+CAB-X1:1', '/1'], ['Q0.1', '=PUMP+CAB-K1:14', '', '/1']]);
  assert.deepEqual(report(model, 'cables').map((row) => [row[0], row[5], row[9]]), [['W1', 2, '/1 /2']]);
  assert.deepEqual(report(model, 'cross'), [['=PUMP+CAB-K1', '/1', '13-14', 'normally open', '/2'], ['→ MOTOR', '/1', '', 'interruption point', '/2'], ['→ MOTOR', '/2', '', 'interruption point', '/1']]);
  assert.deepEqual(report(model, 'checks'), []);
  assert.equal(model.notes('p1').get('K1').text, 'NO 13-14 /2');
  assert.equal(model.notes('p2').get('K1c').text, '/1');
  assert.equal(model.notes('p1').get('L1').text, '→ /2');
}));

test('checks find what does not add up', inFolder((directory) => {
  const sheets = plant(directory);
  const [one, two] = sheets.map((sheet) => sheet.document);
  const rules = () => report(new PlantModel(sheets), 'checks').map((row) => row[1]);
  two.components.L2.designator = 'MOTR';
  assert.deepEqual(rules(), ['Interruption point alone', 'Interruption point alone']);
  two.components.L2.designator = 'MOTOR';
  two.components.A1b.ports[0].function = 'Q0.1';
  assert.deepEqual(rules(), ['PLC address used twice']);
  two.components.A1b.ports[0].function = 'I0.0';
  two.wires.v3.metadata.cableCoreLabel = '1';
  assert.deepEqual(rules(), ['Core used twice']);
  two.wires.v3.metadata.cableCoreLabel = '2';
  two.components.B7.metadata.electrical = { role: 'device' };
  two.components.B7.designator = 'K1';
  assert.deepEqual(rules(), ['Tag used twice']);
  // and the namesake's pins stay apart: no connection is made up
  assert.ok(new PlantModel(sheets).potentials.every((item) => item.pins.length <= 3));
  two.components.B7.designator = 'B7';
  one.wires.w3.signal = '24V';
  assert.deepEqual(rules(), ['Potentials joined']);
}));

test('bridged terminals are one potential, also for the design rules', inFolder((directory) => {
  const document = drawing(directory, 'bridge', [
    part('X1', 300, ['a|west||1', 'b|west||2', 'c|east||3'], { role: 'terminal', jumpers: [['1', '2', '3']] }), part('F1', 0, ['1|east']), part('H1', 600, ['1|west']), part('H2', 600, ['1|west'])],
  [wire('w1', ['F1', '1'], ['X1', 'a']), wire('w2', ['X1', 'b'], ['H1', '1']), wire('w3', ['X1', 'c'], ['H2', '1'])]);
  const model = new PlantModel([{ id: 'p', name: 'p', document }]);
  assert.equal(model.potentials.length, 1);
  assert.equal(deriveNets(document).length, 1);
  document.components.X1.metadata.electrical.jumpers = [];
  assert.equal(deriveNets(document).length, 3);
}));

test('numbering: one number a potential, devices with all their parts', inFolder((directory) => {
  const sheets = plant(directory);
  const by = (list) => Object.fromEntries(list.map((change) => [change.id, change.to]));
  assert.deepEqual(by(renumber(new PlantModel(sheets), { what: 'wires', start: 100, step: 10 })), { w1: '100', w2: '100', w3: 'MOTOR', v1: 'MOTOR', v2: '110', v3: '110' });
  sheets[0].document.wires.w1.label = '100';
  assert.deepEqual(by(renumber(new PlantModel(sheets), { what: 'wires', start: 100, onlyEmpty: true, useNames: false })), { w2: '100', w3: '101', v1: '101', v2: '102', v3: '102' });
  assert.deepEqual(by(renumber(new PlantModel(sheets), { what: 'devices', start: 5 })), { K1: 'K5', K1c: 'K5', A1: 'A5', A1b: 'A5', B7: 'B5' });
}));

test('sheets in a project: add, name, order, remove, bring back; lists, numbering and the book over all', inFolder((directory) => {
  const [one, two] = plant(directory);
  const project = ProjectDatabase.create(join(directory, 'set.routecore'), { name: 'Pump <station>' });
  try {
    const modelId = project.getWorkspaceState().activeModelId;
    const first = project.listSheets(modelId, 'schematic')[0];
    project.saveEditorDocument({ modelId, pageId: first.id, viewKind: 'schematic', document: one.document });
    let workspace = project.addSheet({ modelId, viewKind: 'schematic', name: 'Field' });
    const second = workspace.workspace.activePageId;
    assert.equal(workspace.editor.document.componentOrder.length, 0);
    assert.equal(workspace.editor.document.metadata.sheet.plant, 'PUMP', 'a new sheet belongs where the one before does');
    project.saveEditorDocument({ modelId, pageId: second, viewKind: 'schematic', document: two.document });
    assert.throws(() => project.addSheet({ modelId, viewKind: 'schematic', name: 'Field' }), /already/);

    const options = { modelId, viewKind: 'schematic' };
    const overview = plantOverview(project, options);
    assert.deepEqual([overview.links, overview.cables], [['MOTOR'], ['W1']]);
    assert.equal(overview.notes[first.id].K1.to[0].pageId, second);

    const numbered = numberPlant(project, { ...options, what: 'wires', start: 1, apply: true });
    assert.equal(numbered.changes.length, 6);
    assert.equal(numbered.workspace.workspace.activePageId, second, 'the sheet on the screen stays');
    assert.equal(project.listSheets(modelId, 'schematic')[0].document.wires.w3.label, 'MOTOR');

    for (const item of availableExports().filter((entry) => entry.id.startsWith('plant-'))) {
      const made = generateExport(project, item.id, { ...options, pageId: second });
      assert.ok(made.body.length > 20, item.id);
    }
    const bought = JSON.parse(generateExport(project, 'bom-json', { ...options, pageId: second }).body).items.filter((item) => item.entityKind === 'component').map((item) => item.designator);
    assert.deepEqual(bought.sort(), ['A1', 'B7', 'K1', 'X1'], 'all sheets, and no contact or second piece of a strip');
    const book = generateExport(project, 'plant-book-html', { ...options, pageId: second }).body;
    assert.ok(book.includes('Pump &lt;station&gt;') && !book.includes('Pump <station>'));
    const ids = [...book.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, 'every id once');
    for (const [, id] of book.matchAll(/(?:href="|url\()#([^")]+)/g)) assert.ok(ids.includes(id), `#${id}`);
    assert.ok(!validateProject(project, { ...options, pageId: second }).findings.some((finding) => ['RC-STR-001', 'RC-STR-003'].includes(finding.ruleId)));

    // the sensor and its terminals go to sheet 1 with the wire between them; the wire to the card is cut
    const moved = movePlant(project, { ...options, pageId: second, toPageId: first.id, componentIds: ['X1b', 'B7'] });
    assert.equal(moved.cut.length, 1);
    const [a, b] = project.listSheets(modelId, 'schematic').map((sheet) => sheet.document);
    assert.deepEqual([Boolean(a.wires.v3), Boolean(b.wires.v3), Boolean(b.wires.v2), b.componentOrder], [true, false, false, ['K1c', 'L2', 'A1b']]);
    movePlant(project, { ...options, pageId: first.id, toPageId: second, componentIds: ['X1b', 'B7'] });
    assert.throws(() => movePlant(project, { ...options, pageId: first.id, toPageId: first.id, componentIds: ['K1'] }), /another sheet/);

    const order = () => project.getWorkspace().pages.filter((page) => page.viewKind === 'schematic').map((page) => page.name);
    project.changeSheet(second, { move: -1, name: 'Field side' });
    assert.deepEqual(order(), ['Field side', 'Schematic 1']);
    workspace = project.removeSheet(second);
    assert.deepEqual([order(), workspace.workspace.activePageId, workspace.removedPages[0].name], [['Schematic 1'], first.id, 'Field side']);
    assert.equal(project.listEditorDocuments(modelId).length, 2);
    assert.throws(() => project.removeSheet(first.id), /last sheet/);
    project.addSheet({ modelId, viewKind: 'schematic', name: 'Field side' });
    project.restoreSheet(second);
    assert.deepEqual(order(), ['Schematic 1', 'Field side', 'Field side (2)']);
    assert.equal(project.loadEditorDocument().document.componentOrder.length, 5);
    const copy = project.addSheet({ modelId, viewKind: 'schematic', copyOf: second });
    const made = copy.editor.document, from = project.listSheets(modelId, 'schematic').find((sheet) => sheet.id === second).document;
    assert.equal(made.componentOrder.length, 5);
    assert.ok(made.componentOrder.every((id) => !from.components[id] && made.components[id].id === id));
    for (const wire of Object.values(made.wires)) for (const end of [wire.source, wire.target]) assert.ok(made.components[end.componentId].ports.some((port) => port.id === end.portId));
    made.metadata.sheet.plant = 'PUMP2';
    project.saveEditorDocument({ modelId, pageId: copy.workspace.activePageId, viewKind: 'schematic', document: made });
    assert.ok(plantOverview(project, options).devices.some((device) => device.tag === '=PUMP2+CAB-X1'));
  } finally { project.close(); }
}));

test('a mounting plate: devices row by row on rails, none over another, the wires end on their device', () => {
  const bench = emptyWorkbench();
  const devices = Array.from({ length: 12 }, (_, index) => ({ tag: `-K${index}`, name: `K${index}`, widthMm: 90, heightMm: 80 + index, depthMm: 60, components: index ? [] : ['coil', 'contact'] }));
  const plate = mountDevices(bench, devices, { ...PLATE_RULES, widthMm: 500, rowGapMm: 40 });
  const boxes = bench.bodies.filter((body) => body.device);
  assert.equal(boxes.length, 12);
  assert.equal(bench.bodies.filter((body) => body.id.startsWith('rail')).length, 3, '4 of 90 mm fit on 440 mm');
  for (const [index, a] of boxes.entries()) {
    assert.ok(Math.abs(a.position.x) + a.panel.width / 2 <= plate.panel.width / 2 && Math.abs(a.position.z) + a.panel.height / 2 <= plate.panel.height / 2, 'on the plate');
    for (const b of boxes.slice(index + 1)) assert.ok(Math.abs(a.position.x - b.position.x) >= (a.panel.width + b.panel.width) / 2 || Math.abs(a.position.z - b.position.z) >= (a.panel.height + b.panel.height) / 2, `${a.name} and ${b.name}`);
  }
  assert.deepEqual([bench.mounts.coil.bodyId, bench.mounts.contact.bodyId], [boxes[0].id, boxes[0].id]);
  assert.notEqual(bench.mounts.coil.position.x, bench.mounts.contact.position.x);
  assert.throws(() => mountDevices(emptyWorkbench(), [{ ...devices[0], widthMm: 900 }]), /wide/);
  const second = mountDevices(bench, [devices[1]]);
  assert.ok(second.position.x - 250 > 250, 'the next plate stands beside the first');
});
