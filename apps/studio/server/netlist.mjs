// The neutral netlist (components with pins, point-to-point wires) and how it becomes an editor document.
// The format is described in scripts/import-netlist.mjs and the README.
import { existsSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { ComponentBuilder, DEFAULT_WIRE_STYLE } from '../../../packages/harness-editor-core/dist/index.js';
import { arrangeBench } from './bench.mjs';
import { ProjectDatabase } from './project-database.mjs';

const KINDS = new Set(['connector', 'terminal-point', 'termination', 'device', 'inline-device', 'passive', 'branch-point', 'custom']);
const CLASSES = new Set(['passive', 'power-input', 'power-output', 'signal-input', 'signal-output', 'bidirectional', 'ground', 'shield', 'unknown']);
const SIDES = new Set(['west', 'east', 'north', 'south']);
const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#f97316', '#7c3aed', '#0891b2', '#ca8a04', '#db2777', '#475569', '#65a30d'];

const text = (value, fallback = '') => (value === undefined || value === null ? fallback : String(value));

const links = (value) => (Array.isArray(value) ? value.filter((l) => l && typeof l === 'object' && typeof l.label === 'string').slice(0, 12) : []);

/** What a netlist component carries beyond its drawing: links back to its source, the catalogue part, BOM choices. */
function componentMetadata(item) {
  const meta = {};
  if (links(item.links).length) meta.links = links(item.links);
  if (item.bom === false) meta.bom = false;               // listed in the BOM of its own origin (a board, a module)
  if (item.contact) meta.contact = text(item.contact);    // the crimp contact chosen for its pins
  if (item.source && typeof item.source === 'object') meta.source = item.source;
  return Object.keys(meta).length ? meta : null;
}

/** A netlist wire's part (mpn, manufacturer or partId of the parts store), its cut length and links. */
function wireMetadata(item) {
  const meta = {};
  const part = item.part && typeof item.part === 'object' ? item.part : {};
  if (part.partId) meta.partId = text(part.partId);
  if (part.mpn) meta.mpn = text(part.mpn);
  if (part.manufacturer) meta.manufacturer = text(part.manufacturer);
  if (part.description) meta.description = text(part.description);
  if (Number(item.length_mm) > 0) meta.lengthMm = Number(item.length_mm);
  if (item.gauge_awg) meta.gaugeAwg = Number(item.gauge_awg);
  for (const [key, name] of [['size_mm2', 'sizeMm2'], ['current_a', 'currentA'], ['voltage_v', 'voltageV'], ['fuse_a', 'fuseA']]) if (Number(item[key]) > 0) meta[name] = Number(item[key]);
  if (item.bundle) meta.bundle = text(item.bundle);
  if (item.key) meta.cableKey = text(item.key);            // how its source knows the cable
  const { tag, core } = cableOf(item);
  if (tag) {                                              // what "Make cable" gives a wire in the studio
    const cable = item.cable;
    Object.assign(meta, { cableTag: tag, cableCoreId: text(core.id), cableCoreLabel: text(core.label) });
    for (const [key, name] of [['id', 'cableDefinitionId'], ['name', 'cableName'], ['mpn', 'cablePartNumber'], ['manufacturer', 'cableManufacturer'], ['description', 'cableDescription']]) if (cable[key]) meta[name] = text(cable[key]);
    for (const [value, name] of [[cable.cores, 'cableCores'], [core.gauge_awg, 'gaugeAwg'], [core.size_mm2, 'crossSectionMm2'], [core.size_mm2, 'sizeMm2']]) if (Number(value) > 0) meta[name] = Number(value);
  }
  if (links(item.links).length) meta.links = links(item.links);
  return Object.keys(meta).length ? meta : null;
}

/** The cable a netlist wire is a core of: { tag, core }, both empty for a wire of its own. */
function cableOf(item) {
  const cable = item.cable && typeof item.cable === 'object' ? item.cable : {};
  const core = cable.core && typeof cable.core === 'object' ? cable.core : null;
  return core && text(cable.tag).trim() ? { tag: text(cable.tag).trim(), core } : { tag: '', core: {} };
}

/** Put the netlist's components and wires into an editor document (changed in place). Returns what was skipped. */
export function applyNetlist(document, netlist) {
  const warnings = [];
  const pins = new Map();                               // "component:pin" → the port it is in the document
  // Pins that are in the document already can be wired to: by port id, and by pin label.
  for (const componentId of document.componentOrder) {
    for (const port of document.components[componentId].ports) {
      pins.set(port.id, { componentId, portId: port.id });
      if (port.label && !pins.has(`${componentId}:${port.label}`)) pins.set(`${componentId}:${port.label}`, { componentId, portId: port.id });
    }
  }
  const components = Array.isArray(netlist.components) ? netlist.components : [];
  const fanout = new Map();                             // wires on each pin: a pin may carry as many as the netlist gives it
  for (const wire of Array.isArray(netlist.wires) ? netlist.wires : []) {
    for (const end of [wire.from, wire.to]) {
      const key = `${text(end?.component)}:${text(end?.pin)}`;
      fanout.set(key, (fanout.get(key) || 0) + 1);
    }
  }
  components.forEach((item, index) => {
    const id = text(item.id).trim();
    if (!id || document.components[id]) {
      warnings.push(`component ${index + 1}: ${id ? `duplicate id ${id}` : 'no id'}, skipped`);
      for (const pin of id && Array.isArray(item.pins) ? item.pins : []) {
        if (!pins.has(`${id}:${text(pin.id).trim()}`)) warnings.push(`component ${id}: it has no pin ${text(pin.id).trim()}; wires to it are skipped`);
      }
      return;
    }
    const kind = KINDS.has(item.kind) ? item.kind : 'device';
    const x = Number.isFinite(Number(item.x)) && item.x !== null && item.x !== undefined ? Number(item.x) : 120 + (index % 4) * 320;
    const y = Number.isFinite(Number(item.y)) && item.y !== null && item.y !== undefined ? Number(item.y) : 100 + Math.floor(index / 4) * 260;
    const builder = new ComponentBuilder(id, text(item.designator, id), kind).at(x, y)
      .withLabels({ title: text(item.title, text(item.designator, id)), subtitle: text(item.subtitle),
        ...(item.manufacturer ? { manufacturer: text(item.manufacturer) } : {}), ...(item.mpn ? { partNumber: text(item.mpn) } : {}),
        ...(item.description ? { description: text(item.description) } : {}) });
    const list = Array.isArray(item.pins) ? item.pins : [];
    for (const side of SIDES) {
      if (list.some((pin) => (SIDES.has(pin.side) ? pin.side : 'east') === side)) {
        builder.addBank({ id: `${id}:${side}`, side, flow: 'forward', rowGap: 2, edgePadding: 12, collapseEmpty: false });
      }
    }
    for (const pin of list) {
      const name = text(pin.id).trim();
      const portId = `${id}:${name}`;
      if (!name || pins.has(portId)) {
        warnings.push(`component ${id}: ${name ? `duplicate pin ${name}` : 'a pin without id'}, skipped`);
        continue;
      }
      const side = SIDES.has(pin.side) ? pin.side : 'east';
      builder.addPort({ id: portId, label: text(pin.label, name), function: text(pin.function) || undefined, side,
        bankId: `${id}:${side}`, electricalClass: CLASSES.has(pin.class) ? pin.class : 'unknown',
        connectionPolicy: { maximumConnections: Math.max(1, fanout.get(portId) || 0) } });
      pins.set(portId, { componentId: id, portId });
    }
    const component = builder.build();
    const metadata = componentMetadata(item);
    if (metadata) component.metadata = { ...(component.metadata || {}), ...metadata };
    document.components[component.id] = component;
    document.componentOrder.push(component.id);
  });

  const colours = new Map();
  const given = new Set();
  const wires = Array.isArray(netlist.wires) ? netlist.wires : [];
  wires.forEach((item, index) => {
    const wanted = text(item.id, `W${index + 1}`);
    const ends = [item.from, item.to].map((end) => `${text(end?.component)}:${text(end?.pin)}`);
    const missing = ends.find((end) => !pins.has(end));
    if (missing || given.has(wanted)) {
      warnings.push(`wire ${wanted}: ${missing ? `no pin ${missing}` : 'duplicate id'}, skipped`);
      return;
    }
    given.add(wanted);
    let id = wanted;                                    // an id the document has already gets a new one
    for (let n = 2; document.wires[id]; n += 1) id = `${wanted}_${n}`;
    if (id !== wanted) warnings.push(`wire ${wanted}: the id is in use, imported as ${id}`);
    const label = text(item.label, id);
    if (!colours.has(label)) colours.set(label, PALETTE[colours.size % PALETTE.length]);
    const hex = (value) => /^#[0-9a-f]{6}$/i.test(text(value));
    const { tag, core } = cableOf(item);
    const colour = hex(item.color) ? item.color : hex(core.color) ? core.color : colours.get(label);
    const pattern = hex(core.stripe) ? { kind: 'stripe', base: colour, stripe: core.stripe, stripeWidth: Math.max(1, DEFAULT_WIRE_STYLE.width * 0.32), repeat: 14 } : { kind: 'solid', color: colour };
    document.wires[id] = {
      id, kind: tag ? 'cable-core' : 'discrete', label, signal: text(item.signal, label),
      source: { kind: 'port', ...pins.get(ends[0]) },
      target: { kind: 'port', ...pins.get(ends[1]) },
      routing: { ...document.settings.defaultRouting, pattern: 'orthogonal', constraints: [] },
      style: { ...structuredClone(DEFAULT_WIRE_STYLE), pattern, zIndex: document.wireOrder.length },
      locked: false, hidden: false,
      ...(wireMetadata(item) ? { metadata: wireMetadata(item) } : {}),
    };
    document.wireOrder.push(id);
  });
  return { components: document.componentOrder.length, wires: document.wireOrder.length, warnings };
}

/** The 3D bench of a project file, or null. */
function benchOf(path) {
  let project;
  try {
    project = new ProjectDatabase(path);
    return project.loadEditorDocument({ viewKind: 'layout' }).document.metadata?.workbench || null;
  } catch { return null; } finally { project?.close(); }
}

/** Write a new project file with the netlist as its layout, and its bodies on the 3D bench. `keepBench`: what stands on the bench of the replaced project stays there. */
export function createProjectFromNetlist(netlist, output, { force = false, keepBench = false, models = false } = {}) {
  const path = resolve(output);
  let kept = null;
  if (existsSync(path)) {
    if (!force) throw new Error(`${path} exists: pass --force to replace it`);
    if (keepBench) kept = benchOf(path);
    for (const suffix of ['', '-shm', '-wal']) rmSync(`${path}${suffix}`, { force: true });
  }
  const project = ProjectDatabase.create(path, {
    name: text(netlist.name, 'Imported harness'), description: text(netlist.description),
    organization: text(netlist.organization), template: 'blank',
  });
  try {
    const editor = project.loadEditorDocument({});
    const report = applyNetlist(editor.document, netlist);
    const bench = arrangeBench(project, editor.document, netlist, { kept, models });
    report.warnings.push(...bench.warnings);
    if (bench.bodies) Object.assign(report, { bodies: bench.bodies, estimated: bench.estimated });
    editor.document.metadata = { ...(editor.document.metadata || {}), title: text(netlist.name, 'Layout'), source: text(netlist.source, 'netlist') };
    project.saveEditorDocument({ modelId: editor.modelId, pageId: editor.pageId, viewKind: editor.viewKind,
      document: editor.document, selectedEntities: [], reason: 'import netlist' });
    const integrity = project.integrityCheck();
    if (!integrity.ok) throw new Error('The imported project failed the integrity check.');
    return { path, ...report };
  } finally {
    project.close();
  }
}

