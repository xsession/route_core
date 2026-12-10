#!/usr/bin/env node
// Create a RouteCore project from a neutral netlist: components with pins, and point-to-point wires.
// It is the way in for other tools (a schematic editor, a simulator) that know what is connected to what
// and leave the harness itself (lengths, bundles, routes, parts) to RouteCore.
//
//   node scripts/import-netlist.mjs netlist.json --output harness.routecore [--force]
//
// The netlist:
//   { "name": "...", "description": "...", "organization": "...",
//     "components": [ { "id": "A1", "designator": "A1", "kind": "device", "title": "...", "subtitle": "...",
//                       "x": 100, "y": 80,
//                       "pins": [ { "id": "1", "label": "1", "function": "VBAT", "side": "west",
//                                   "class": "power-input" } ] } ],
//     "wires": [ { "id": "W1", "from": { "component": "A1", "pin": "1" }, "to": { "component": "J1", "pin": "3" },
//                  "label": "VBAT", "color": "#dc2626" } ] }
// kind: connector, device, passive, terminal-point, ... (device when absent). side: west, east, north, south.
// class: an electrical class of the editor (unknown when absent). Positions are in layout units; components
// without one are placed on a grid.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ComponentBuilder, DEFAULT_WIRE_STYLE } from '../packages/harness-editor-core/dist/index.js';
import { ProjectDatabase } from '../apps/studio/server/project-database.mjs';

const KINDS = new Set(['connector', 'terminal-point', 'termination', 'device', 'inline-device', 'passive', 'branch-point', 'custom']);
const CLASSES = new Set(['passive', 'power-input', 'power-output', 'signal-input', 'signal-output', 'bidirectional', 'ground', 'shield', 'unknown']);
const SIDES = new Set(['west', 'east', 'north', 'south']);
const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#f97316', '#7c3aed', '#0891b2', '#ca8a04', '#db2777', '#475569', '#65a30d'];

const text = (value, fallback = '') => (value === undefined || value === null ? fallback : String(value));

/** Put the netlist's components and wires into an editor document (changed in place). Returns what was skipped. */
export function applyNetlist(document, netlist) {
  const warnings = [];
  const pins = new Map();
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
      return;
    }
    const kind = KINDS.has(item.kind) ? item.kind : 'device';
    const x = Number.isFinite(Number(item.x)) && item.x !== null && item.x !== undefined ? Number(item.x) : 120 + (index % 4) * 320;
    const y = Number.isFinite(Number(item.y)) && item.y !== null && item.y !== undefined ? Number(item.y) : 100 + Math.floor(index / 4) * 260;
    const builder = new ComponentBuilder(id, text(item.designator, id), kind).at(x, y)
      .withLabels({ title: text(item.title, text(item.designator, id)), subtitle: text(item.subtitle) });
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
      pins.set(portId, id);
    }
    const component = builder.build();
    document.components[component.id] = component;
    document.componentOrder.push(component.id);
  });

  const colours = new Map();
  const wires = Array.isArray(netlist.wires) ? netlist.wires : [];
  wires.forEach((item, index) => {
    const id = text(item.id, `W${index + 1}`);
    const ends = [item.from, item.to].map((end) => `${text(end?.component)}:${text(end?.pin)}`);
    const missing = ends.find((end) => !pins.has(end));
    if (missing || document.wires[id]) {
      warnings.push(`wire ${id}: ${missing ? `no pin ${missing}` : 'duplicate id'}, skipped`);
      return;
    }
    const label = text(item.label, id);
    if (!colours.has(label)) colours.set(label, PALETTE[colours.size % PALETTE.length]);
    const colour = /^#[0-9a-f]{6}$/i.test(text(item.color)) ? item.color : colours.get(label);
    document.wires[id] = {
      id, kind: 'discrete', label, signal: label,
      source: { kind: 'port', componentId: pins.get(ends[0]), portId: ends[0] },
      target: { kind: 'port', componentId: pins.get(ends[1]), portId: ends[1] },
      routing: { ...document.settings.defaultRouting, pattern: 'orthogonal', constraints: [] },
      style: { ...structuredClone(DEFAULT_WIRE_STYLE), pattern: { kind: 'solid', color: colour }, zIndex: document.wireOrder.length },
      locked: false, hidden: false,
    };
    document.wireOrder.push(id);
  });
  return { components: document.componentOrder.length, wires: document.wireOrder.length, warnings };
}

/** Write a new project file with the netlist as its layout. */
export function createProjectFromNetlist(netlist, output, { force = false } = {}) {
  const path = resolve(output);
  if (existsSync(path)) {
    if (!force) throw new Error(`${path} exists: pass --force to replace it`);
    for (const suffix of ['', '-shm', '-wal']) rmSync(`${path}${suffix}`, { force: true });
  }
  const project = ProjectDatabase.create(path, {
    name: text(netlist.name, 'Imported harness'), description: text(netlist.description),
    organization: text(netlist.organization), template: 'blank',
  });
  try {
    const editor = project.loadEditorDocument({});
    const report = applyNetlist(editor.document, netlist);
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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const input = args.find((arg) => !arg.startsWith('--') && args[args.indexOf(arg) - 1] !== '--output');
  const output = args.includes('--output') ? args[args.indexOf('--output') + 1] : null;
  if (!input || !output) {
    console.error('Usage: node scripts/import-netlist.mjs netlist.json --output harness.routecore [--force]');
    process.exit(2);
  }
  try {
    const report = createProjectFromNetlist(JSON.parse(readFileSync(input, 'utf8')), output, { force: args.includes('--force') });
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
