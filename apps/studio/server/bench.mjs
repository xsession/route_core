// The 3D bench of a new project, from the netlist's "bodies": each board at its size (or as its GLB model) on a table,
// its connectors at the edge that looks to the other board, and a length for the cables that have none.
import { readFileSync } from 'node:fs';
import { benchCables, emptyWorkbench, lengthToCut, newPanel, testCable, vec } from '../public/js/workbench.js';
import { catalogueCables } from './catalogue.mjs';

const GAP = 150;                // between two boards, when no cable says how far they are
const PLUG = 12;                // from a connector to where its wires leave, when its part is not known
const FEET = 8;                 // a board stands on feet, so that a cable can lie under its edge
const positive = (value, otherwise) => (Number(value) > 0 ? Number(value) : otherwise);

/** A GLB file the netlist names. Only the command line reads files: a netlist from the browser names none of this computer's. */
function modelOf(project, item, warnings) {
  try {
    const data = readFileSync(item.model);
    if (data.subarray(0, 4).toString('latin1') !== 'glTF' || data.length > 16 * 1024 * 1024) throw new Error('not a GLB file of up to 16 MB');
    const name = `${String(item.name || item.id).replace(/[\\/:*?"<>|]+/g, '-')}.glb`;
    const asset = project.saveEmbeddedAsset({ data, mediaType: 'model/gltf-binary', originalFilename: name, role: 'bench-model' });
    return { assetId: asset.id, name, contentHash: asset.sha256, unitMm: 1000 };
  } catch (error) {
    warnings.push(`the 3D model of ${item.name || item.id}: ${error.message}; a plain board stands for it`);
    return null;
  }
}

/** Where a connector sits: at the edge towards the boards its cables go to; at the front when they go to both sides. */
function edgeTowards(body, others) {
  const ways = others.map((other) => {
    const x = other.position.x - body.position.x, z = other.position.z - body.position.z;
    return Math.abs(x) >= Math.abs(z) ? vec(Math.sign(x) || 1) : vec(0, 0, Math.sign(z));
  });
  return ways.length && ways.every((way) => way.x === ways[0].x && way.z === ways[0].z) ? ways[0] : vec(0, 0, 1);
}

/**
 * Puts the netlist's bodies on the bench of the document and gives cables without a length the one they need there.
 * `kept`: the bench of the project this one replaces; what stands on both stays where the person put it.
 */
export function arrangeBench(project, document, netlist, { kept = null, models = false } = {}) {
  const warnings = [];
  const items = (Array.isArray(netlist.bodies) ? netlist.bodies : []).filter((item) => item?.id && Array.isArray(item.components));
  if (!items.length) return { bodies: 0, estimated: 0, warnings };
  const bench = emptyWorkbench(), config = project.getCablingConfig();
  const library = new Map(catalogueCables().map((cable) => [cable.id, cable.definition]));
  const cables = benchCables(document, config, library);
  const bodyOf = new Map(), sizes = new Map();
  for (const item of items) for (const id of item.components) if (document.components[id]) bodyOf.set(id, `body:${item.id}`);
  const between = (a, b) => cables.filter((cable) => [[a, b], [b, a]].some(([from, to]) => bodyOf.get(cable.a) === from && bodyOf.get(cable.b) === to));

  const columns = items.length > 4 ? Math.ceil(Math.sqrt(items.length)) : items.length;
  let z = 0;
  for (let row = 0; row * columns < items.length; row += 1) {
    const line = items.slice(row * columns, (row + 1) * columns);
    if (row % 2) line.reverse();                          // there and back, so that neighbours stay neighbours
    let x = 0, last = null, deep = 0;
    for (const item of line) {
      const id = `body:${item.id}`, width = positive(item.width_mm, 80), height = positive(item.height_mm, 60);
      if (last) x += Math.max(GAP, ...between(last, id).map((cable) => Math.min(2000, 0.75 * (cable.lengthMm || 0) - 2 * PLUG)));
      const model = models && item.model ? modelOf(project, item, warnings) : null;
      const board = { ...newPanel(bench, width, height), id, name: String(item.name || item.id), color: '#14603f', panel: { width, height, thickness: 1.6, cutouts: [] } };
      if (model) { delete board.panel; Object.assign(board, { color: '#9aa8ba', model }); }
      board.position = vec(x + width / 2, FEET, z + height / 2);
      bench.bodies.push(board);
      sizes.set(id, { width, height });
      x += width;
      deep = Math.max(deep, height);
      last = id;
    }
    z += deep + GAP;
  }
  const spread = (axis, side) => bench.bodies.flatMap((body) => [body.position[axis] - sizes.get(body.id)[side] / 2, body.position[axis] + sizes.get(body.id)[side] / 2]);
  const [left, right, back, front] = [Math.min(...spread('x', 'width')), Math.max(...spread('x', 'width')), Math.min(...spread('z', 'height')), Math.max(...spread('z', 'height'))];
  for (const body of bench.bodies) { body.position.x -= (left + right) / 2; body.position.z -= (back + front) / 2; }

  const before = new Map((kept?.bodies || []).map((body) => [body.id, body]));
  for (const body of bench.bodies) {
    const old = before.get(body.id);
    if (old) for (const key of ['position', 'rotationDeg', 'hinge', 'hidden', 'opacity']) if (old[key] !== undefined) body[key] = structuredClone(old[key]);
  }
  const edges = new Map();
  for (const [id, bodyId] of bodyOf) {
    const body = bench.bodies.find((item) => item.id === bodyId);
    const others = cables.filter((cable) => cable.a === id || cable.b === id).map((cable) => bodyOf.get(cable.a === id ? cable.b : cable.a)).map((other) => bench.bodies.find((item) => item.id === other)).filter((other) => other && other !== body);
    if (!others.length) continue;
    const axis = edgeTowards(body, others), key = `${bodyId}|${axis.x}|${axis.z}`;
    edges.set(key, [...(edges.get(key) || []), { id, body, axis }]);
  }
  for (const list of edges.values()) list.forEach(({ id, body, axis }, k) => {
    const { width, height } = sizes.get(body.id), along = ((k + 1) / (list.length + 1) - 0.5) * (axis.x ? height : width);
    bench.mounts[id] = { bodyId: body.id, position: axis.x ? vec(axis.x * (width / 2 - 3), 1.6, along) : vec(along, 1.6, axis.z * (height / 2 - 3)), axis, up: vec(0, 1, 0), plugMm: PLUG };
  });
  if (kept) {
    bench.bodies.unshift(...[...before.values()].filter((body) => body.panel && !bench.bodies.some((item) => item.id === body.id) && !String(body.id).startsWith('body:')));
    const there = new Set(bench.bodies.map((body) => body.id));
    for (const [id, mount] of Object.entries(kept.mounts || {})) if (document.components[id] && there.has(mount.bodyId)) bench.mounts[id] = mount;
    const keys = new Set(cables.map((cable) => cable.key));
    for (const [key, cable] of Object.entries(kept.cables || {})) if (keys.has(key)) bench.cables[key] = { ...cable, clips: (cable.clips || []).filter((clip) => !clip.bodyId || there.has(clip.bodyId)) };
    Object.assign(bench.settings, kept.settings);
  } else {
    bench.bodies.unshift({ ...newPanel(bench, Math.ceil(right - left + 120), Math.ceil(front - back + 160)), id: 'table', name: 'Table', position: vec(0, -2, 0), color: '#b8bec7' });
  }

  let estimated = 0;
  for (const cable of cables) {
    if (cable.lengthMm || !bench.mounts[cable.a] || !bench.mounts[cable.b]) continue;
    const report = testCable(bench, cable, new Map(), { sweep: false });
    if (!report) continue;
    const lengthMm = lengthToCut(report, bench.settings.sparePercent, config.setLengthStepMm);
    // the same number twice: once a person enters or takes another length, it is no estimate any more
    for (const id of cable.wireIds) document.wires[id].metadata = { ...(document.wires[id].metadata || {}), lengthMm, estimatedLengthMm: lengthMm };
    estimated += 1;
  }
  document.metadata = { ...(document.metadata || {}), workbench: bench };
  return { bodies: items.length, estimated, warnings };
}
