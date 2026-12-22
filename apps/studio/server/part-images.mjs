// Pictures of the library's parts, drawn here from their 3D models (public/src/part-models.ts): a small software
// renderer (depth buffer, two lights, dark edges, smoothed) and a PNG writer. No browser or graphics card is needed, and
// no maker's photo is used.
import { deflateSync } from 'node:zlib';
import { boundsOf, buildModel, joined, lies, matedPair, moved } from '../public/js/part-models.js';

/** Where the eye is, for each view: [turn about y, tilt], degrees. `mate` looks into the mating face, `wire` at the wires. */
const EYES = { iso: [32, 28], mate: [28, -42], wire: [-28, 52], back: [212, 28], pair: [32, 22] };
export const VIEWS = Object.keys(EYES);
const SMOOTH = 3;

const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc(bytes) { let c = 0xffffffff; for (const byte of bytes) c = TABLE[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export function png(width, height, rgba) {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4); return out; };
  const head = Buffer.alloc(13), rows = Buffer.alloc(height * (width * 4 + 1));
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
  for (let y = 0; y < height; y += 1) Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(rows, y * (width * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** Draws a mesh, fitted into the picture, on a clear ground. */
export function drawMesh(mesh, view = 'iso', width = 320, height = 240) {
  const W = width * SMOOTH, H = height * SMOOTH, [turn, tilt] = (EYES[view] || EYES.iso).map((a) => (a * Math.PI) / 180);
  const right = [Math.cos(turn), 0, -Math.sin(turn)], toEye = [Math.sin(turn) * Math.cos(tilt), Math.sin(tilt), Math.cos(turn) * Math.cos(tilt)];
  const up = [toEye[1] * right[2] - toEye[2] * right[1], toEye[2] * right[0] - toEye[0] * right[2], toEye[0] * right[1] - toEye[1] * right[0]];
  const dot = (a, x, y, z) => a[0] * x + a[1] * y + a[2] * z, P = mesh.positions, N = mesh.normals, C = mesh.colors, count = P.length / 3;
  const X = new Float64Array(count), Y = new Float64Array(count), Z = new Float64Array(count);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let k = 0; k < count; k += 1) {
    const x = P[k * 3], y = P[k * 3 + 1], z = P[k * 3 + 2];
    X[k] = dot(right, x, y, z); Y[k] = dot(up, x, y, z); Z[k] = dot(toEye, x, y, z);
    if (X[k] < x0) x0 = X[k]; if (X[k] > x1) x1 = X[k]; if (Y[k] < y0) y0 = Y[k]; if (Y[k] > y1) y1 = Y[k];
  }
  const scale = Math.min((W * 0.9) / Math.max(1e-6, x1 - x0), (H * 0.9) / Math.max(1e-6, y1 - y0)), size = Math.hypot(x1 - x0, y1 - y0);
  for (let k = 0; k < count; k += 1) { X[k] = W / 2 + (X[k] - (x0 + x1) / 2) * scale; Y[k] = H / 2 - (Y[k] - (y0 + y1) / 2) * scale; }
  const depth = new Float32Array(W * H).fill(-Infinity), color = new Float32Array(W * H * 3), facing = new Int16Array(W * H).fill(-1);
  const sun = [0.35, 0.8, 0.48], fill = toEye;
  for (let t = 0; t < count; t += 3) {
    const a = t, b = t + 1, c = t + 2, area = (X[b] - X[a]) * (Y[c] - Y[a]) - (X[c] - X[a]) * (Y[b] - Y[a]);
    if (Math.abs(area) < 1e-9) continue;
    const light = [a, b, c].map((k) => 0.42 + 0.4 * Math.max(0, dot(sun, N[k * 3], N[k * 3 + 1], N[k * 3 + 2])) + 0.28 * Math.max(0, dot(fill, N[k * 3], N[k * 3 + 1], N[k * 3 + 2])));
    const flat = N[a * 3] === N[b * 3] && N[a * 3 + 1] === N[b * 3 + 1] && N[a * 3 + 2] === N[b * 3 + 2], face = flat ? Math.round(N[a * 3] * 9 + 10) * 400 + Math.round(N[a * 3 + 1] * 9 + 10) * 20 + Math.round(N[a * 3 + 2] * 9 + 10) : 1;
    const left = Math.max(0, Math.floor(Math.min(X[a], X[b], X[c]))), end = Math.min(W - 1, Math.ceil(Math.max(X[a], X[b], X[c]))), top = Math.max(0, Math.floor(Math.min(Y[a], Y[b], Y[c]))), low = Math.min(H - 1, Math.ceil(Math.max(Y[a], Y[b], Y[c])));
    for (let py = top; py <= low; py += 1) for (let px = left; px <= end; px += 1) {
      const qx = px + 0.5, qy = py + 0.5, wb = ((qx - X[a]) * (Y[c] - Y[a]) - (X[c] - X[a]) * (qy - Y[a])) / area, wc = ((X[b] - X[a]) * (qy - Y[a]) - (qx - X[a]) * (Y[b] - Y[a])) / area, wa = 1 - wb - wc;
      if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
      const z = wa * Z[a] + wb * Z[b] + wc * Z[c], at = py * W + px;
      if (z <= depth[at]) continue;
      depth[at] = z; facing[at] = face;
      const shine = wa * light[0] + wb * light[1] + wc * light[2];
      for (let k = 0; k < 3; k += 1) color[at * 3 + k] = Math.min(1, C[a * 3 + k] * shine);
    }
  }
  const out = new Uint8Array(width * height * 4), step = size * 0.012, part = SMOOTH * SMOOTH;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    let r = 0, g = 0, b = 0, seen = 0;
    for (let j = 0; j < SMOOTH; j += 1) for (let i = 0; i < SMOOTH; i += 1) {
      const px = x * SMOOTH + i, py = y * SMOOTH + j, at = py * W + px;
      if (facing[at] < 0) continue;
      let edge = 1;                                                      // a line where the depth jumps or the face turns
      for (const near of [px + 1 < W ? at + 1 : -1, py + 1 < H ? at + W : -1, px ? at - 1 : -1, py ? at - W : -1]) {
        if (near < 0 || facing[near] < 0 || depth[at] - depth[near] > step) { edge = 0.35; break; }
        if (facing[near] !== facing[at]) edge = Math.min(edge, 0.66);
      }
      r += color[at * 3] * edge; g += color[at * 3 + 1] * edge; b += color[at * 3 + 2] * edge; seen += 1;
    }
    if (seen) out.set([(r / seen) * 255, (g / seen) * 255, (b / seen) * 255, (seen / part) * 255], (y * width + x) * 4);
  }
  return png(width, height, out);
}

const laid = (mesh) => moved(mesh, ([x, y, z]) => [y * 0.94 + x * 0.34, y * 0.34 - x * 0.94, z]);
const cache = new Map();
/** A part's picture, or null when it has no model. `mate` is the other half, for the view "pair". */
export function partImage(part, { view = 'iso', width = 320, height = 240, mate = null } = {}) {
  const model = part?.specs?.model;
  if (!model) return null;
  const w = Math.max(32, Math.min(1200, Math.round(Number(width)) || 320)), h = Math.max(32, Math.min(900, Math.round(Number(height)) || 240)), other = view === 'pair' ? mate?.specs?.model : null;
  const key = JSON.stringify([model, other || null, view, w, h]);
  if (!cache.has(key)) {
    if (cache.size > 400) cache.delete(cache.keys().next().value);
    cache.set(key, drawMesh(other ? pairMesh(part, mate) : lies(model) ? laid(buildModel(model)) : buildModel(model), view, w, h));
  }
  return cache.get(key);
}
/** The two halves, drawn apart so that both can be seen. */
export function pairMesh(part, mate, apart) {
  const [plug, header] = part.specs.mount === 'board' ? [mate, part] : [part, mate];
  return matedPair(plug.specs.model, header.specs.model, apart ?? plug.specs.model.heightMm * 0.9);
}
export { boundsOf, buildModel, joined };
