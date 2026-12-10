// The zero-to-hero tutorial: screenshots, short GIFs and the video for docs/TUTORIAL.md.
//
//   ROUTECORE_HOME=<an empty folder> node apps/studio/server/main.mjs --port 4173 &
//   node scripts/docs/tutorial.mjs http://127.0.0.1:4173/ [--out docs/tutorial] [--no-video]
//
// The studio must run on an empty home folder: the script creates the project "Sensor Harness" in it.
// Needs Chrome or Chromium ($CHROME) and ffmpeg. CAPTURE_HIDE="/from=to,…" rewrites folder names shown on screen.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launch, sleep } from './capture.mjs';

const args = process.argv.slice(2);
const STUDIO = args.find((a) => a.startsWith('http')) ?? 'http://127.0.0.1:4173/';
const OUT = path.resolve(args.includes('--out') ? args[args.indexOf('--out') + 1] : 'docs/tutorial');
const VIDEO = !args.includes('--no-video');
const HIDE = (process.env.CAPTURE_HIDE ?? '').split(',').filter((p) => p.includes('=')).map((p) => p.split('='));
const TMP = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'routecore-tutorial-'));
const image = (name) => path.join(OUT, 'images', `${name}.png`);

const { page, close } = await launch({ width: 1600, height: 900 });
const say = (text, detail = '', hold = 2600) => page.caption(text, detail, hold);
const js = (value) => JSON.stringify(value);

/** Type into a field as a person would: click it, replace its text. */
async function fill(selector, text) {
  await page.click(selector);
  await page.type(text);
  await page.eval(`document.querySelector(${js(selector)}).dispatchEvent(new Event('change', { bubbles: true }))`);
  await sleep(150);
}
/** Choose an option of a select, or set a colour field: no typing to show. */
async function choose(selector, value) {
  const box = await page.locate(selector);
  await page.pointer(box.cx, box.cy, 350);
  await page.eval(`(() => { const e = document.querySelector(${js(selector)}); e.value = ${js(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(350);
}
async function menu(name, label) {
  await page.click(`[data-menu="${name}"]`);
  await sleep(350);
  await page.eval(`[...document.querySelectorAll('.menu-item')].find((e) => e.textContent.includes(${js(label)}))?.setAttribute('data-cap-target', '1')`);
  await page.click('[data-cap-target]');
  await page.eval(`document.querySelector('[data-cap-target]')?.removeAttribute('data-cap-target')`);
  await sleep(700);
}
const confirm = async (settle = 1200) => { await page.click('[data-modal-confirm]'); await sleep(settle); };
const ports = () => page.eval(`Object.fromEntries([...document.querySelectorAll('circle[data-port-id]')].map((e) => { const r = e.getBoundingClientRect(); return [e.dataset.portId, [r.x + r.width / 2, r.y + r.height / 2]]; }))`);
const treeRow = (kind, nth) => page.locate(`[data-tree-kind="${kind}"]`, { nth });

/** Record what happens during `work` as a GIF of the drawing area (frames taken beside the video). */
async function gif(name, work, { clip = { x: 270, y: 105, width: 1004, height: 604 }, every = 140 } = {}) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  let running = true;
  let count = 0;
  const loop = (async () => {
    while (running) {
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 80, clip: { ...clip, scale: 0.8 } });
      fs.writeFileSync(path.join(dir, `${String(count).padStart(5, '0')}.jpg`), Buffer.from(data, 'base64'));
      count += 1;
      await sleep(every);
    }
  })();
  try { await work(); await sleep(900); } finally { running = false; await loop; }
  const target = path.join(OUT, `${name}.gif`);
  fs.mkdirSync(OUT, { recursive: true });
  const result = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '7', '-i', path.join(dir, '%05d.jpg'),
    '-vf', 'split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', target], { encoding: 'utf8' });
  if (result.status !== 0) console.error(`gif ${name}: ${result.stderr}`);
}

try {
  await page.goto(STUDIO, 3000);
  await page.scrub(HIDE);
  if (VIDEO) await page.startVideo(path.join(TMP, 'frames'));
  await page.card('RouteCore from zero to a manufacturing package', 'A wiring harness: components, conductors, checks, an assembly and its documents, all offline', 4500);
  await page.card('');

  // 1 a project
  await say('RouteCore opens with a demonstration harness', 'Everything is in one local project file; there is no account and no server elsewhere', 3200);
  await page.shot(image('01-demo'));
  await say('Start a project of your own', 'New asks for a name, a file and a template');
  await page.click('#new-project');
  await sleep(500);
  await fill('#new-project-name', 'Sensor Harness');
  const projectFile = (await page.eval(`document.getElementById('new-project-path').value`)).replace(/[^/\\]+$/, 'sensor-harness.routecore');
  await page.eval(`(() => { const e = document.getElementById('new-project-path'); e.value = ${js(projectFile)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await choose('#new-project-template', 'blank');
  await page.hold(900);
  await confirm(1800);

  // 2 a component of your own
  await say('Make a component: the Component Creator', 'A reusable definition: name, kind, and a pin table');
  await page.click('#component-creator');
  await sleep(700);
  await fill('#creator-name', 'Pressure Sensor');
  await fill('#creator-prefix', 'B');
  await choose('#creator-kind', 'device');
  await fill('#creator-subtitle', '0-10 bar, 4-20 mA');
  await fill('#creator-manufacturer', 'Example Sensors');
  await fill('#creator-part-number', 'PS-410');
  const pinRows = await page.eval(`(() => { const rows = [...document.querySelectorAll('.modal tbody tr')]; return rows.length; })()`);
  const pins = [['V+', 'Supply', 'east', 'power-input'], ['GND', 'Return', 'east', 'ground'], ['OUT', 'Signal', 'east', 'signal-output'], ['SHD', 'Shield', 'east', 'shield']];
  await say('Four pins', 'label, function, the side of the symbol and the electrical class of each', 1200);
  await page.eval(`(() => {
    const pins = ${js(pins)};
    [...document.querySelectorAll('.modal tbody tr')].slice(0, pins.length).forEach((row, index) => {
      const fields = row.querySelectorAll('input, select');
      pins[index].forEach((value, at) => { fields[at].value = value; fields[at].dispatchEvent(new Event('input', { bubbles: true })); fields[at].dispatchEvent(new Event('change', { bubbles: true })); });
    });
  })()`);
  await page.hold(2600);
  await page.shot(image('02-component-creator'));
  if (pinRows < 4) console.error('the creator did not start with four pins');
  await confirm(1500);

  // 3 place
  await say('Place components from the local library', 'Pick one, then click the drawing');
  await page.click('[data-left-tab="library"]');
  await sleep(500);
  await gif('place-components', async () => {
    await page.eval(`[...document.querySelectorAll('.library-card')].find((e) => e.textContent.includes('Pressure Sensor')).setAttribute('data-cap-target', '1')`);
    await page.click('[data-cap-target]');
    await page.clickAt(480, 300);
    await sleep(500);
    await page.eval(`document.querySelector('[data-cap-target]')?.removeAttribute('data-cap-target')`);
    await page.click('[data-library-component="LIB-ECU-8"]');
    await page.clickAt(900, 330);
    await sleep(500);
    await page.click('[data-library-component="LIB-CONN-2"]');
    await page.clickAt(480, 560);
    await sleep(500);
  });
  await page.click('[data-tool="select"]');
  await page.click('#fit-view');
  await sleep(700);
  await page.shot(image('03-placed'));

  // 4 wire
  await say('Draw conductors: the Wire tool', 'Drag from one pin to another; the router finds the path and rounds the bends');
  let p = await ports();
  const byComponent = {};
  for (const [id, at] of Object.entries(p)) (byComponent[id.split(':port:')[0]] ??= []).push([id, ...at]);
  const groups = Object.values(byComponent).map((list) => list.sort((a, b) => a[2] - b[2] || a[1] - b[1]));
  const sensor = groups.find((list) => list.length === 4);
  const supply = groups.find((list) => list.length === 2);
  const module = groups.find((list) => list.length === 8);
  const west = module.filter((port) => port[1] === Math.min(...module.map((q) => q[1])));
  const east = module.filter((port) => port[1] !== west[0][1]);
  const pairs = [[sensor[0], west[0]], [sensor[1], west[1]], [sensor[2], west[2]], [sensor[3], west[3]], [supply[0], east[0]], [supply[1], east[1]]];
  await page.click('[data-tool="wire"]');
  await gif('draw-wires', async () => {
    for (const [from, to] of pairs.slice(0, 4)) { await page.drag(from[1], from[2], to[1], to[2]); await sleep(450); }
  });
  await page.lapse(2, async () => { for (const [from, to] of pairs.slice(4)) { await page.drag(from[1], from[2], to[1], to[2]); await sleep(400); } });
  await page.click('[data-tool="select"]');
  await page.click('[data-left-tab="explorer"]');
  await sleep(500);
  await page.shot(image('04-wired'));

  // 5 name and colour
  await say('Name each conductor and give it its colour', 'Properties holds label and signal, Style the colour and pattern');
  const wires = [['VBAT', '#dc2626', 'solid'], ['GND', '#111827', 'solid'], ['P_OUT', '#16a34a', 'stripe'], ['SHIELD', '#6b7280', 'shield'], ['SUP_IN', '#f97316', 'solid'], ['SUP_RET', '#2563eb', 'solid']];
  for (let index = 0; index < wires.length; index += 1) {
    const [name, colour, pattern] = wires[index];
    const work = async () => {
      const row = await treeRow('wire', index);
      await page.clickAt(row.cx, row.cy);
      await page.click('[data-right-tab="properties"]');
      if (index === 0) { await fill('#wire-label', name); await fill('#wire-signal', name); } else {
        await page.eval(`(() => { for (const id of ['wire-label', 'wire-signal']) { const e = document.getElementById(id); e.value = ${js(name)}; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); } })()`);
        await sleep(250);
      }
      await page.click('[data-right-tab="style"]');
      await choose('#wire-primary-color', colour);
      if (pattern !== 'solid') await choose('#wire-color-pattern', pattern);
      if (index === 0) { await page.hold(1500); await page.shot(image('05-style')); }
    };
    if (index === 0) await work(); else await page.lapse(3, work);
  }
  await page.click('[data-right-tab="rules"]');
  await say('Routing is a property too', 'pattern, clearance, lead-in and bend radius per conductor; Auto-route rebuilds the view', 2400);
  await page.shot(image('06-routing-rules'));
  await page.clickAt(760, 660);
  await page.click('#auto-route');
  await sleep(900);

  // 6 views
  await say('Product fit: the same conductors as cables in 3-D', 'Drag control points, check bend radius, import a GLB model of the product');
  await page.click('[data-spatial-view]');
  await page.hold(3200);
  await page.shot(image('07-product-fit'));
  await page.click('[data-view-kind="layout"]');
  await sleep(1200);

  // 7 checks
  await say('Problems: the design rules read the saved model', 'unconnected supply pins, signals joined on one net, outputs that drive each other, parts without a number');
  await page.eval(`document.getElementById('bottom-content')?.scrollTo(0, 0)`);
  await page.click('[data-bottom-tab="problems"]');
  await page.hold(3000);
  await page.shot(image('08-problems'));
  await say('A finding selects what it is about', 'Fix it in the drawing, or waive it with a reason that stays in the project', 1200);
  const finding = await page.locate('[data-finding]');
  await page.clickAt(finding.x + 420, finding.cy);
  await page.hold(1800);
  await page.click('#fit-view');
  await sleep(600);

  // 8 parts
  await say('Assign a part: the BOM', 'A manufacturer and a part number for the selected component');
  const first = await treeRow('component', 0);
  await page.clickAt(first.cx, first.cy);
  await page.click('[data-left-tab="bom"]');
  await page.click('[data-bom-add]');
  await sleep(600);
  await fill('#bom-manufacturer', 'Example Sensors');
  await fill('#bom-part-number', 'PS-410');
  await page.hold(1200);
  await page.shot(image('09-bom'));
  await confirm(1200);

  // 9 revision and assembly
  await say('Record a revision', 'An immutable snapshot of the model that can be restored');
  await menu('file', 'Create revision');
  await fill('#revision-name', 'A');
  await fill('#revision-message', 'First complete sensor harness');
  await page.hold(1000);
  await confirm(1300);
  await say('Generate an assembly', 'A manufacturing model made from the plan, linked back to it');
  await page.click('[data-left-tab="explorer"]');
  await page.clickAt(1180, 650);                        // an empty place: with nothing selected the whole plan is taken
  await page.click('#generate-assembly');
  await sleep(700);
  await page.eval(`document.querySelector('[data-assembly-select="all"]')?.click()`);
  await fill('#assembly-name', 'Sensor Harness Assembly');
  await page.hold(1500);
  await page.shot(image('10-generate-assembly'));
  await confirm(2500);
  await page.click('[data-left-tab="explorer"]');
  await page.click('#fit-view');
  await page.hold(2200);
  await page.shot(image('11-assembly'));
  await say('The formboard: cut lengths and panels', 'Routed and set length per conductor, to scale on a board of your size');
  await menu('tools', 'Formboard');
  await page.hold(3000);
  await page.shot(image('12-formboard'));
  await page.key('Escape');
  await sleep(400);

  // 10 documents
  await say('Export the documents', 'Drawings, BOM, cut list, wire list, a workbook with every table, WireViz and more');
  await menu('file', 'Export');
  await page.hold(3200);
  await page.shot(image('13-export'));
  await page.key('Escape');
  await sleep(400);

  // 11 import
  await say('Or start from data you already have', 'Import a wiring schedule, a KiCad netlist or a WireViz file: it is checked before anything is written');
  const schedule = path.join(TMP, 'door-schedule.csv');
  fs.writeFileSync(schedule, ['Wire,From,From pin,To,To pin,Signal,Colour', 'W1,J10,1,S1,A,DOOR_SW,yellow', 'W2,J10,2,S1,B,GND,black', 'W3,J10,3,M1,+,LOCK+,red', 'W4,J10,4,M1,-,LOCK-,blue', ''].join('\n'));
  await menu('file', 'Import wiring data');
  const { result } = await page.send('Runtime.evaluate', { expression: `document.getElementById('import-wiring-file')` });
  await page.send('DOM.setFileInputFiles', { files: [schedule], objectId: result.objectId });
  await choose('#import-wiring-target', 'new');
  await page.hold(1500);
  await page.shot(image('14-import-step1'));
  await confirm(1200);
  await page.hold(2600);
  await page.shot(image('15-import-step2'));
  await confirm(2500);
  await page.click('#fit-view');
  await page.click('#auto-route');
  await page.hold(2600);
  await page.shot(image('16-imported'));

  await page.caption('');
  await page.card('The same from a terminal', '<code>routecore import schedule.csv --output door.routecore</code><br><code>routecore project validate door.routecore</code><br><code>routecore project export door.routecore --format workbook-xlsx</code><br>and an MCP server for agents: scripts/mcp-server.mjs', 6500);
  await page.card('RouteCore', 'docs/TUTORIAL.md has every step of this video in text', 3200);
  if (VIDEO) {
    const video = path.join(OUT, 'routecore-tutorial.mp4');
    await page.stopVideo(video, { subtitles: path.join(OUT, 'routecore-tutorial.vtt') });
    console.log(`video ${video}`);
  }
} finally {
  await close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
