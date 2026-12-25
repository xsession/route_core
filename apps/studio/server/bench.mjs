// The 3D bench of a new project, from the netlist's "bodies": each board at its size (or as its GLB model) on a table,
// its connectors at the edge that looks to the other board, and a length for the cables that have none.
import { readFileSync } from 'node:fs';
import { benchCables, emptyWorkbench, lengthToCut, newPanel, plugIn, testCable, vec } from '../public/js/workbench.js';
import { catalogueCables, catalogueParts } from './catalogue.mjs';

const GAP = 150;                // between two boards, when no cable says how far they are
const PLUG = 12;                // from a connector to where its wires leave, when its part is not known
const FEET = 8;                 // a board stands on feet, so that a cable can lie under its edge
/** [x, y, z] of the netlist, in millimetres or degrees. */
const point = (list) => vec(...[0, 1, 2].map((k) => Number(list?.[k]) || 0));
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

const FACES = { up: vec(0, 1, 0), left: vec(-1), right: vec(1), top: vec(0, 0, -1), bottom: vec(0, 0, 1) };
/** The board's own connectors, from millimetres of its picture (from the top left corner) to places on the body. */
function socketsOn(item, width, height, document) {
  return (Array.isArray(item.sockets) ? item.sockets : []).filter((socket) => socket?.id && Number.isFinite(Number(socket.x_mm)) && Number.isFinite(Number(socket.y_mm))).map((socket) => ({
    id: String(socket.id), name: String(socket.name || socket.id), ...(socket.mpn ? { mpn: String(socket.mpn) } : {}), position: vec(Number(socket.x_mm) - width / 2, 1.6, Number(socket.y_mm) - height / 2),
    axis: { ...(FACES[socket.faces] || FACES.up) }, up: vec(0, 1, 0), ...(Number(socket.turn) ? { rollDeg: Number(socket.turn) } : {}),
    ...(socket.plug && document.components[socket.plug] ? { plug: String(socket.plug) } : {}), ...(socket.drawn ? { drawn: true } : {}), ...(socket.assumed ? { assumed: true } : {}),
  }));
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

  // a body with a place of its own is a part of a machine: it stands there, not in the rows of boards
  const placed = items.filter((item) => item.place), loose = items.filter((item) => !item.place);
  for (const item of placed) {
    const id = `body:${item.id}`, model = models && item.model ? modelOf(project, item, warnings) : null, size = positive(item.size_mm, 10);
    bench.bodies.push({ ...newPanel(bench, size, size), id, name: String(item.name || item.id), color: '#9aa8ba', position: point(item.place.at), rotationDeg: point(item.place.turn),
      ...(model ? { panel: undefined, model } : { panel: { width: size, height: size, thickness: 1, cutouts: [] } }) });
  }
  const machine = bench.bodies.length ? Math.max(...bench.bodies.map((body) => body.position.z)) + 2 * GAP : 0;
  const columns = loose.length > 4 ? Math.ceil(Math.sqrt(loose.length)) : loose.length;
  let z = 0;
  for (let row = 0; row * columns < loose.length; row += 1) {
    const line = loose.slice(row * columns, (row + 1) * columns);
    if (row % 2) line.reverse();                          // there and back, so that neighbours stay neighbours
    let x = 0, last = null, deep = 0;
    for (const item of line) {
      const id = `body:${item.id}`, width = positive(item.width_mm, 80), height = positive(item.height_mm, 60);
      if (last) x += Math.max(GAP, ...between(last, id).map((cable) => Math.min(2000, 0.75 * (cable.lengthMm || 0) - 2 * PLUG)));
      const model = models && item.model ? modelOf(project, item, warnings) : null;
      const board = { ...newPanel(bench, width, height), id, name: String(item.name || item.id), color: '#14603f', panel: { width, height, thickness: 1.6, cutouts: [] } };
      if (model) { delete board.panel; Object.assign(board, { color: '#9aa8ba', model }); }
      const sockets = socketsOn(item, width, height, document);
      if (sockets.length) board.sockets = sockets;
      board.position = vec(x + width / 2, FEET, z + height / 2);
      bench.bodies.push(board);
      sizes.set(id, { width, height });
      x += width;
      deep = Math.max(deep, height);
      last = id;
    }
    z += deep + GAP;
  }
  const boards = bench.bodies.filter((body) => sizes.has(body.id));
  const spread = (axis, side) => boards.flatMap((body) => [body.position[axis] - sizes.get(body.id)[side] / 2, body.position[axis] + sizes.get(body.id)[side] / 2]);
  const [left, right, back, front] = !boards.length ? [0, 0, 0, 0] : [Math.min(...spread('x', 'width')), Math.max(...spread('x', 'width')), Math.min(...spread('z', 'height')), Math.max(...spread('z', 'height'))];
  for (const body of boards) { body.position.x -= (left + right) / 2; body.position.z -= machine ? back - machine : (back + front) / 2; }

  const before = new Map((kept?.bodies || []).map((body) => [body.id, body]));
  for (const body of boards) {
    const old = before.get(body.id);
    if (old) for (const key of ['position', 'rotationDeg', 'hinge', 'hidden', 'opacity']) if (old[key] !== undefined) body[key] = structuredClone(old[key]);
  }
  // a plug that the netlist wires to a connector of the board sits in it
  const catalogue = bench.bodies.some((body) => body.sockets) ? catalogueParts() : [], part = (mpn) => catalogue.find((one) => one.mpn === mpn);
  for (const body of bench.bodies) for (const socket of body.sockets || []) {
    if (!socket.plug) continue;
    const plug = part(document.components[socket.plug].labels.partNumber)?.specs.model;
    plugIn(bench, socket.plug, { body, socket }, plug ? { plug } : undefined, part(socket.mpn)?.specs.model || undefined);
  }
  // the ends of a machine's cables, and where they are held: as the netlist says it, whatever the old bench had
  const own = new Set(), there = new Set(bench.bodies.map((body) => body.id));
  for (const item of Array.isArray(netlist.components) ? netlist.components : []) {
    if (!item?.mount || !document.components[item.id] || !there.has(`body:${item.mount.body}`)) continue;
    own.add(item.id);
    bench.mounts[item.id] = { bodyId: `body:${item.mount.body}`, position: point(item.mount.at), axis: point(item.mount.axis), plugMm: Math.max(0, Number(item.mount.plug_mm) || 0) };
  }
  for (const item of Array.isArray(netlist.cables) ? netlist.cables : []) {
    const cable = cables.find((one) => one.key.startsWith(`${item?.bundle}|`));
    if (!cable) continue;
    own.add(cable.key);
    bench.cables[cable.key] = {
      held: true,
      ...(item.look ? { look: String(item.look) } : {}), ...(Number(item.pitch_mm) > 0 ? { pitchMm: Number(item.pitch_mm) } : {}), ...(Number(item.diameter_mm) > 0 ? { diameterMm: Number(item.diameter_mm) } : {}), ...(Number(item.bend_mm) > 0 ? { bendRadiusMm: Number(item.bend_mm) } : {}), ...(Number(item.straight_mm) > 0 ? { straightMm: Number(item.straight_mm) } : {}),
      clips: (Array.isArray(item.clips) ? item.clips : []).filter((clip) => there.has(`body:${clip?.body}`)).map((clip) => ({ id: String(clip.id), bodyId: `body:${clip.body}`, position: point(clip.at) })),
    };
    if (document.wires[cable.wireIds[0]].source.componentId !== cable.a) bench.cables[cable.key].clips.reverse();       // the netlist names them from where its wires begin
  }
  const edges = new Map();
  for (const [id, bodyId] of bodyOf) {
    if (bench.mounts[id]) continue;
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
    for (const body of bench.bodies) there.add(body.id);
    for (const [id, mount] of Object.entries(kept.mounts || {})) {
      if (own.has(id) || !document.components[id] || (mount.bodyId && !there.has(mount.bodyId))) continue;
      const home = bench.mounts[id]?.socket, sockets = bench.bodies.find((body) => body.id === mount.bodyId)?.sockets || [];
      if (mount.socket && !sockets.some((socket) => socket.id === mount.socket)) continue;            // that connector is gone
      if (home && !before.get(bench.mounts[id].bodyId)?.sockets) continue;                            // the old bench knew no connectors
      bench.mounts[id] = mount;
    }
    const keys = new Set(cables.map((cable) => cable.key));
    for (const [key, cable] of Object.entries(kept.cables || {})) if (keys.has(key) && !own.has(key)) bench.cables[key] = { ...cable, clips: (cable.clips || []).filter((clip) => !clip.bodyId || there.has(clip.bodyId)) };
    Object.assign(bench.settings, kept.settings);
  } else if (boards.length) {
    bench.bodies.unshift({ ...newPanel(bench, Math.ceil(right - left + 120), Math.ceil(front - back + 160)), id: 'table', name: 'Table', position: vec(0, -2, 0), color: '#b8bec7' });
  }

  let estimated = 0;
  // a board with a 3D model is here its outline: the page has the model itself
  const solid = { ...bench, bodies: bench.bodies.map((body) => (sizes.has(body.id) && !body.panel ? { ...body, model: undefined, panel: { ...sizes.get(body.id), thickness: 1.6, cutouts: [] } } : body)) };
  for (const cable of cables) {
    if (cable.lengthMm || !bench.mounts[cable.a] || !bench.mounts[cable.b]) continue;
    const report = testCable(solid, cable, new Map(), { sweep: false });
    if (!report) continue;
    const least = lengthToCut(report, bench.settings.sparePercent, config.setLengthStepMm), step = Math.max(10, config.setLengthStepMm || 0);
    let lengthMm = least;                       // long enough is not all: a stiff or flat cable may need more to bend gently
    for (let k = 0; k < 8; k += 1) {
      const tried = testCable(solid, { ...cable, lengthMm: least + k * step }, new Map(), { sweep: false });
      if (!tried.findings.some((item) => item.level === 'error')) { lengthMm = least + k * step; break; }
    }
    // the same number twice: once a person enters or takes another length, it is no estimate any more
    for (const id of cable.wireIds) document.wires[id].metadata = { ...(document.wires[id].metadata || {}), lengthMm, estimatedLengthMm: lengthMm };
    estimated += 1;
  }
  document.metadata = { ...(document.metadata || {}), workbench: bench };
  return { bodies: items.length, estimated, warnings };
}
