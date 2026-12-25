#!/usr/bin/env node
// Create a RouteCore project from a neutral netlist: components with pins, and point-to-point wires.
// It is the way in for other tools (a schematic editor, a simulator) that know what is connected to what
// and leave the harness itself (lengths, bundles, routes, parts) to RouteCore.
//
//   node scripts/import-netlist.mjs netlist.json --output harness.routecore [--force [--keep-bench]]
//
// The netlist:
//   { "name": "...", "description": "...", "organization": "...",
//     "components": [ { "id": "A1", "designator": "A1", "kind": "device", "title": "...", "subtitle": "...",
//                       "x": 100, "y": 80,
//                       "pins": [ { "id": "1", "label": "1", "function": "VBAT", "side": "west",
//                                   "class": "power-input" } ] } ],
//     "wires": [ { "id": "W1", "from": { "component": "A1", "pin": "1" }, "to": { "component": "J1", "pin": "3" },
//                  "label": "VBAT", "color": "#dc2626" } ] }
// Optional, for parts and links: a component's "manufacturer", "mpn", "description", "contact" (crimp contact MPN),
// "bom": false (listed in its own origin's BOM), "links": [{ "label", "app", ... }]; a wire's "part": { "mpn",
// "manufacturer" | "partId" }, "length_mm", "gauge_awg", "links", "signal" (its net, when the label is not that),
// "bundle", "key" (how the source knows it), and
// "cable" when it is a core of one: { "tag": "C1", "id", "name", "mpn", "manufacturer", "description", "cores": 2,
// "core": { "id", "label", "color", "stripe", "gauge_awg", "size_mm2" } }; wires with the same tag are one cable. The BOM of the harness (POST /api/bom/NAME/harness)
// reads them.
// "bodies" puts boards on the 3D bench: [{ "id", "name", "width_mm", "height_mm", "components": ["A1"], "model": "a1.glb" }].
// "sockets" of a body are the board's connectors: [{ "id": "J1", "name", "mpn", "x_mm", "y_mm", "faces": "up", "turn": 0, "plug": "P1" }],
// from the top left corner; "faces": up, left, right, top or bottom (where the plug comes out). "plug" is the component plugged in.
// Their cables get the length they need there when the netlist has none. Only this script reads the "model" files.
// A machine stands there in its parts: a body with "place": { "at": [x, y, z], "turn": [rx, ry, rz] } (mm, degrees about x, then y, then z)
// keeps that place. A component with "mount": { "body", "at", "axis": the way its cable leaves, "plug_mm" } sits on a body, in the body's own mm.
// "cables" says how the wires of a "bundle" run: [{ "bundle", "look", "pitch_mm", "diameter_mm", "bend_mm", "straight_mm",
// "clips": [{ "id", "body", "at" }] }], the clips from where the wires begin ("from"). The bodies are not in the way of such a cable:
// its clips say where it runs. Both are taken as they are, also when the bench is kept.
// kind: connector, device, passive, terminal-point, ... (device when absent). side: west, east, north, south.
// class: an electrical class of the editor (unknown when absent). Positions are in layout units; components
// without one are placed on a grid.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyNetlist, createProjectFromNetlist } from '../apps/studio/server/netlist.mjs';

export { applyNetlist, createProjectFromNetlist };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const input = args.find((arg) => !arg.startsWith('--') && args[args.indexOf(arg) - 1] !== '--output');
  const output = args.includes('--output') ? args[args.indexOf('--output') + 1] : null;
  if (!input || !output) {
    console.error('Usage: node scripts/import-netlist.mjs netlist.json --output harness.routecore [--force [--keep-bench]]');
    process.exit(2);
  }
  try {
    const report = createProjectFromNetlist(JSON.parse(readFileSync(input, 'utf8')), output, { force: args.includes('--force'), keepBench: args.includes('--keep-bench'), models: true });
    console.log(JSON.stringify(report));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
