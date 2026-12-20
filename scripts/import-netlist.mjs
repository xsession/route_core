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
// Optional, for parts and links: a component's "manufacturer", "mpn", "description", "contact" (crimp contact MPN),
// "bom": false (listed in its own origin's BOM), "links": [{ "label", "app", ... }]; a wire's "part": { "mpn",
// "manufacturer" | "partId" }, "length_mm", "gauge_awg", "links". The BOM of the harness (POST /api/bom/NAME/harness)
// reads them.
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
