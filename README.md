# RouteCore Offline Studio

RouteCore Offline Studio is a working offline-first wiring-harness visual editor built from the clean-room specification in `docs/`. It combines a framework-neutral TypeScript editor kernel with a local Node.js application server and a single-file SQLite `.routecore` project database.

**New here? [The tutorial](docs/TUTORIAL.md)** goes from an empty project to exported manufacturing documents,
with a [video](docs/tutorial/routecore-tutorial.mp4).

| Document | What it holds |
|---|---|
| [User guide](docs/USER_GUIDE.md) | install and start, where the data is, every menu, tab and key |
| [Tutorial](docs/TUTORIAL.md) | one small job from an empty project to the exported documents |
| [Automation](docs/AUTOMATION.md) | design rules, imports, exports, command line, MCP server, parts store |
| [File format](docs/FILE_FORMAT_SPECIFICATION.md) | the `.routecore` project file and the JSON forms |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | the messages you may meet and what to do |

![Drawing conductors from pin to pin](docs/tutorial/draw-wires.gif)

![The design-rule findings in the Problems tab](docs/tutorial/images/08-problems.png)

## Implemented

- Dense CAD shell with Explorer, local Library, BOM, Properties, Style, Rules, Problems, Connectivity, History, and Output docks.
- Dynamic components with measured collision-safe four-sided pin banks, automatic body sizing, stable pin identities, rotation, mirroring, pin-matrix rebuilds, and connected-pin detach handling.
- Interactive component dragging, marquee selection, panning, focal zoom, snapping, port-to-port wire creation, route-segment manipulation, labels, undo/redo, context menus, and keyboard commands.
- Direct, orthogonal, dogleg, trunk, horizontal-first, vertical-first, and manual routing with lead-ins, obstacle clearance, deterministic rounded bends, route constraints, and diagnostics.
- Solid, stripe, tracer, dual, shield, and layered wire appearances with engineering colors preserved under selection and validation overlays.
- Background-aware label contrast keeps default annotations readable in both light and dark application themes while preserving explicit engineering colors.
- Local component and cable libraries, reusable Cable Creator and Component Creator, core-to-conductor assignment, BOM assignments, and manufacturing metadata.
- Plan Layout and Schematic views, generated Assembly models with stable origin mappings, immutable revisions, non-destructive command-history checkout, project checkpoints and integrity checks.
- Design-rule checking with derived nets, a severity policy and waivers; findings in the Problems tab and in the exports.
- Imports of wiring schedules (CSV), KiCad netlists, WireViz files and neutral netlists, checked before they are committed as one change.
- Thirty-five exports, among them wire list, termination schedule, net table, a manufacturing workbook (XLSX) and WireViz.
- Electrical drawings on several sheets: contacts and coils of one device with cross-references by sheet, interruption points, terminal strips, PLC cards, structured tags, wire numbering, lists of terminals, cables, connections and PLC points, and a printable drawing set. See [Drawings and lists](#drawings-and-lists).
- A 3D bench: boards, housings and mounting plates in space, cables that hang and bend between them, their length and the direction of each plug. See [The 3D bench](#the-3d-bench).
- A library of real connectors, contacts, wires and cables, and a reader that fills a new part in from its data sheet. See [Parts from data sheets](#parts-from-data-sheets).
- A command line tool and a local MCP server for scripts and agents. See [docs/AUTOMATION.md](docs/AUTOMATION.md).
- Loopback-only HTTP runtime, strict CSP, no telemetry, no accounts, no cloud API, no external fonts, and no runtime package dependencies.

## Run

Requirements: Node.js 22.5 or newer (RouteCore uses Node's built-in SQLite). The packaged release already includes compiled frontend and editor-core JavaScript; no `npm install` step is required.

Clone the authoritative editor engine with the repository:

```bash
git clone --recurse-submodules <routecore-repository-url>
# Existing checkout:
git submodule update --init --recursive
```

`references/editor-core` is the source of truth for reusable editor behavior. RouteCore compiles and vendors its pinned runtime during every build; `packages/harness-editor-core` is only a compatibility distribution. See `references/editor-core/docs/ROUTECORE_CAPABILITY_REVIEW.md` for the ownership boundary.

Portable launchers:

```text
Windows:        run.cmd
Linux / macOS: ./run.sh
```

The launchers keep application settings and the local reusable-part libraries in the extracted release folder under `data/`. See `START_HERE.md` for the shortest setup path.

![RouteCore deterministic editor sample](packages/harness-editor-core/examples/sample-output.png)

```bash
node apps/studio/server/main.mjs --open
```

Use a specific project:

```bash
node apps/studio/server/main.mjs --open --project ./RouteCore-Demonstration.routecore
```

The server binds only to `127.0.0.1` or `::1`, on a free port that it prints at the start; `--port 4173` fixes the port.
`RouteCore-Demonstration.routecore` is part of a packaged release; in a fresh clone leave `--project` out (a
demonstration project is made at the first start) or make the file with
`npm run demo:project -- --output ./RouteCore-Demonstration.routecore`. By default, non-portable direct launches keep settings and libraries in `~/.routecore`; set `ROUTECORE_HOME` to choose another local directory. RouteCore writes new projects as `.routecore` files and can open legacy `.ohcad` project files without conversion.

## Working on the canvas

Drag with the middle mouse button to move the drawing, turn the wheel to zoom. The right mouse button opens a menu for
what is under it: a component, a pin, a wire, a label, several selected parts or the empty sheet.
Drop-down lists are drawn in the page and can be searched; questions are too, so both also work where a browser
shows no windows of its own (the browser pane of an editor, a VS Code web view).

## Drawings and lists

A project has as many sheets as it needs. Right-click the empty sheet to place contacts of a device, a relay with its
contacts, an interruption point, a terminal strip or a PLC card. A coil shows on which sheets its contacts are, and each
contact names the sheet of its coil. **Lists** has the terminal, cable, connection and PLC lists; **Number…** numbers
devices and wires; **Drawing set** makes one file to print, with a title block on every sheet and all lists after them.

- A cross-reference names the sheet, not the column on it.
- The exports of a single drawing (SVG, PNG, DXF) hold the sheet that is open; the drawing set holds all of them.
- Only the usual sizes of cabinet parts are known. Check those that are marked *typical* and type in the others from
  the data sheet.

## The 3D bench

The bench shows the open sheet in space: each connector on its board, housing or mounting plate, and a cable for each
bundle of wires. Move and turn the parts, load a panel or a housing as a GLB or STL file (export STEP to one of them
first), and read the length of every cable. Ribbon, flat flexible (FFC), round and single-core cables each have their
own look, thickness and smallest bending radius.

- A length includes 5 % to spare unless it is changed. It was within a few percent of a hand calculation, and 0 to 2 %
  short in tight bends.
- The thickness and bending radius of ribbon and flat flexible cables are assumed values: replace them with those of the
  cable that is bought.
- Wide flat cables are tested for touching along their middle line only, and a loaded model is a surface without an inside.
- On a mounting plate the wires end at the lower front edge of the device.

## Parts from data sheets

Give the library a PDF of a connector or cable data sheet. It reads the maker, order numbers, pitch, contacts, ratings,
wire range and sizes, shows each with the place it was found, and asks for what it did not find: depth and height are
often only in a drawing. Nothing is stored before it is confirmed. A value that was guessed is marked.
The pictures and 3D models of the parts are drawn from their sizes. They are not photographs or CAD files of the maker.

## Import a netlist

Another tool that knows what is connected to what (a schematic editor, a simulator) can hand that over as a
small JSON netlist; RouteCore makes a project of it, with a component for every part, a pin bank per side and a
wire for every connection:

```bash
node scripts/import-netlist.mjs netlist.json --output harness.routecore [--force]
```

```json
{ "name": "Drive",
  "components": [
    { "id": "A1", "kind": "device", "title": "Controller", "x": 100, "y": 80,
      "pins": [ { "id": "pwm", "function": "PWM", "side": "east", "class": "signal-output" } ] },
    { "id": "M1", "kind": "passive", "pins": [ { "id": "in", "side": "west", "class": "signal-input" } ] } ],
  "wires": [ { "from": { "component": "A1", "pin": "pwm" }, "to": { "component": "M1", "pin": "in" },
               "label": "pwm", "color": "#2563eb" } ] }
```

Components without a position are placed on a grid; a pin carries as many wires as the netlist gives it; wires
that name a missing pin are skipped and reported. `createProjectFromNetlist` and `applyNetlist` are exported for
use from Node.

## Command line and MCP

```bash
node scripts/routecore.mjs import schedule.csv --output cable.routecore
node scripts/routecore.mjs project validate cable.routecore --fail-on warning
node scripts/routecore.mjs project export cable.routecore --format workbook-xlsx,wire-list-csv --output out
node scripts/mcp-server.mjs --read-only          # a Model Context Protocol server over stdio
```

Other sources: `--format kicad` (a KiCad `.net` file; `--refs '^J'` keeps the connectors), `--format wireviz`.
`--into project.routecore` adds to an existing project instead of writing a new one. Commands, exit codes, the
rules and the MCP tools are in [docs/AUTOMATION.md](docs/AUTOMATION.md).

## Showing the studio inside another local application

The studio refuses to be shown in a frame (`X-Frame-Options: DENY`, `frame-ancestors 'none'`). A host
application on the same computer can be allowed by its origin:

```bash
ROUTECORE_EMBED_ORIGINS="http://127.0.0.1:8700 http://localhost:8700" node apps/studio/server/main.mjs
```

Only loopback HTTP origins with a port are accepted; anything else in the list is ignored, so a remote page can
never frame the studio.

## Build and test

TypeScript 5.8 or newer is needed only to rebuild from source.

```bash
npm run build
npm test
npm run check
```

Create the included reference project:

```bash
npm run demo:project
```

## Project layout

- `apps/studio/public` — offline browser UI and compiled frontend.
- `apps/studio/server` — loopback HTTP API, project service, SQLite persistence, and exporters.
- `packages/harness-editor-core` — RouteCore compatibility distribution and examples.
- `database` — baseline, editor, and application schemas.
- `docs` — clean-room editor, interaction, routing, and command specifications.
- `references/editor-core` — authoritative reusable editor engine, tests, docs, and performance runtimes.
- `tests` — application, database, API, export, security, and offline-runtime tests.
- `START_HERE.md`, `run.cmd`, `run.sh` — portable release launch path.
- `docs/VALIDATION_REPORT.md` — release qualification evidence and boundaries.

## Licence

MIT. See [LICENSE](LICENSE).

## Scope

This release is a substantial runnable implementation and reference architecture. It is not represented as a byte-for-byte clone of any commercial product. Production certification still requires organization-specific manufacturing rules, format qualification against target ERP/PLM systems, accessibility audits, and profiling on extremely large harnesses.
