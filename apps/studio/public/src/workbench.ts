// The 3D workbench: panels, boards and models with connectors on them, and cables of a real length between the
// connectors. A cable is a chain of short links that cannot stretch, does not bend tighter than its smallest radius,
// leaves each connector straight along its axis, hangs, and lies on what it touches (position-based dynamics). From
// where it comes to rest follow the answers a real sample would give: is it long enough, how much is spare, is a bend
// too tight, does a connector point the wrong way, is there room to plug it, and does it still fit with the door open.
//
// Pure functions over plain data, in millimetres; y is up. The view (workbench-view.ts) draws it, the tests run it in Node.

import type { PartModel } from './part-models.js';
import { bundleOf, computeCabling, type CablingConfig } from './cabling.js';
import type { EditorDocument } from '../vendor/editor-core/index.js';

export interface Vec { x: number; y: number; z: number }
export interface PanelCutout { x: number; z: number; width: number; height: number; round?: boolean }
/** A flat plate: width along x, height along z, both from its middle; it is `thickness` high and its outer face looks up (+y). */
export interface PanelShape { width: number; height: number; thickness: number; cutouts: PanelCutout[] }
export interface ModelAsset { assetId: string; name: string; contentHash: string; unitMm: number }
/** A hinge turns the body about a line through `at` (of the body, before it is placed). */
export interface Hinge { at: Vec; axis: 'x' | 'y' | 'z'; fromDeg: number; toDeg: number; angleDeg: number }
export interface WorkbenchBody {
  id: string; name: string; position: Vec; rotationDeg: Vec; color: string; opacity: number;
  panel?: PanelShape; model?: ModelAsset; hinge?: Hinge; hidden?: boolean;
  /** The device of the drawing set this box stands for. */
  device?: string;
  /** The board's own connectors, that plugs go into. */
  sockets?: BoardSocket[];
}
/** A connector soldered on a board: where its foot is, the way its plug comes out (`axis`) and the way the board looks there (`up`). */
export interface BoardSocket {
  id: string; name: string; mpn?: string; position: Vec; axis: Vec; up: Vec; rollDeg?: number;
  /** The plug that the drawing wires to it (a component's id). */
  plug?: string;
  /** The board's model shows it already. */
  drawn?: boolean;
  /** Nobody said where it is on the board. */
  assumed?: boolean;
}
/** A connector: where it sits, on a body or free in the room. Its cable leaves along `axis`, `plugMm` from there: behind the mated plug. */
export interface WorkbenchMount { bodyId: string | null; position: Vec; axis: Vec; plugMm: number; /** The connector of the body it is plugged into. */ socket?: string; /** Turned about its axis. */ rollDeg?: number;
  /** How high the wires leave a lying connector above its surface: half the thickness of the real part. */
  riseMm?: number; /** The way the surface looks that it sits on; a connector whose axis is square to it lies on the surface. */ up?: Vec }
/** A place the cable is held: a tie or a clip. It slides through, as through an open clip. */
export interface CableClip { id: string; bodyId: string | null; position: Vec }
/** Flat ribbon, flexible flat cable (FFC), round with a jacket, or loose wires. */
export type CableLook = 'ribbon' | 'ffc' | 'round' | 'wires';
export interface WorkbenchCable { look?: CableLook; pitchMm?: number; jacket?: string; clips: CableClip[]; lengthMm?: number; diameterMm?: number; bendRadiusMm?: number; /** what stays straight at its ends, when it is not the 10 mm of the bench */ straightMm?: number; /** a cable of a machine: its clips say where it runs, between and in the parts, which are not in its way; whoever made the machine knows what length lasts */ held?: boolean }
export interface WorkbenchDocument {
  version: 1; bodies: WorkbenchBody[]; mounts: Record<string, WorkbenchMount>; cables: Record<string, WorkbenchCable>;
  settings: { gravity: boolean; sparePercent: number; straightMm: number };
}
export const emptyWorkbench = (): WorkbenchDocument => ({ version: 1, bodies: [], mounts: {}, cables: {}, settings: { gravity: true, sparePercent: 5, straightMm: 10 } });

export const vec = (x = 0, y = 0, z = 0): Vec => ({ x, y, z });
export const add = (a: Vec, b: Vec, k = 1): Vec => ({ x: a.x + b.x * k, y: a.y + b.y * k, z: a.z + b.z * k });
export const sub = (a: Vec, b: Vec): Vec => add(a, b, -1);
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const size = (a: Vec): number => Math.hypot(a.x, a.y, a.z);
export const unit = (a: Vec, otherwise: Vec = { x: 0, y: 1, z: 0 }): Vec => { const l = size(a); return l > 1e-9 ? { x: a.x / l, y: a.y / l, z: a.z / l } : { ...otherwise }; };
const cross = (a: Vec, b: Vec): Vec => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const RAD = Math.PI / 180;

/** Rows of a turn about x, then y, then z of the room fixed to the body (three.js' Euler order XYZ). */
type Turn = [number, number, number, number, number, number, number, number, number];
export function turnOf(deg: Vec): Turn {
  const a = Math.cos(deg.x * RAD), b = Math.sin(deg.x * RAD), c = Math.cos(deg.y * RAD), d = Math.sin(deg.y * RAD), e = Math.cos(deg.z * RAD), f = Math.sin(deg.z * RAD);
  return [c * e, -c * f, d, a * f + b * e * d, a * e - b * f * d, -b * c, b * f - a * e * d, b * e + a * f * d, a * c];
}
const apply = (m: Turn, p: Vec): Vec => ({ x: m[0] * p.x + m[1] * p.y + m[2] * p.z, y: m[3] * p.x + m[4] * p.y + m[5] * p.z, z: m[6] * p.x + m[7] * p.y + m[8] * p.z });
const back = (m: Turn, p: Vec): Vec => ({ x: m[0] * p.x + m[3] * p.y + m[6] * p.z, y: m[1] * p.x + m[4] * p.y + m[7] * p.z, z: m[2] * p.x + m[5] * p.y + m[8] * p.z });

/** Between a body's own coordinates and the room, with its hinge at `angleDeg`. */
export interface Pose { toRoom(p: Vec): Vec; toBody(p: Vec): Vec; turn(v: Vec): Vec; turnBack(v: Vec): Vec }
export function poseOf(body: WorkbenchBody | undefined, angleDeg = body?.hinge?.angleDeg ?? 0): Pose {
  if (!body) return { toRoom: (p) => p, toBody: (p) => p, turn: (v) => v, turnBack: (v) => v };
  const placed = turnOf(body.rotationDeg);
  const hinge = body.hinge ? turnOf({ x: 0, y: 0, z: 0, [body.hinge.axis]: angleDeg }) : null;
  const at = body.hinge?.at || vec();
  const turn = (v: Vec): Vec => apply(placed, hinge ? apply(hinge, v) : v);
  const turnBack = (v: Vec): Vec => { const u = back(placed, v); return hinge ? back(hinge, u) : u; };
  return {
    turn, turnBack,
    toRoom: (p) => add(apply(placed, hinge ? add(at, apply(hinge, sub(p, at))) : p), body.position),
    toBody: (p) => { const u = back(placed, sub(p, body.position)); return hinge ? add(at, back(hinge, sub(u, at))) : u; },
  };
}

/** A connector that lies on its board or panel: its cable leaves along the surface. */
export const liesFlat = (mount: WorkbenchMount): boolean => Boolean(mount.up) && Math.abs(dot(unit(mount.axis), unit(mount.up!))) < 0.2;
/** How high above the surface the cable of a lying connector leaves it. */
export const riseOf = (mount: WorkbenchMount, dress: Pick<Dress, 'look' | 'diameterMm'>): number => (!liesFlat(mount) ? 0 : mount.riseMm && dress.look !== 'ffc' ? Math.max(mount.riseMm, dress.diameterMm / 2 + 0.3) : dress.look === 'ffc' ? 1 : Math.max(4, dress.diameterMm / 2 + 0.5));
/** Lays a connector on its surface, looking towards a point of its body, along the nearest edge. */
export function layFlat(mount: WorkbenchMount, towards: Vec): void {
  const up = unit(mount.up || mount.axis), way = sub(towards, mount.position), flat = add(way, up, -dot(way, up));
  let best = vec(1, 0, 0), most = -Infinity;
  for (const axis of [vec(1, 0, 0), vec(-1, 0, 0), vec(0, 1, 0), vec(0, -1, 0), vec(0, 0, 1), vec(0, 0, -1)]) { if (Math.abs(dot(axis, up)) > 0.2) continue; const score = dot(axis, flat); if (score > most) { most = score; best = axis; } }
  mount.up = up;
  mount.axis = unit(add(best, up, -dot(best, up)));
}

/** The way the long side of a connector lies, in its body: level where it can be, and turned by `rollDeg`. */
export function wideOf(mount: WorkbenchMount): Vec {
  const axis = unit(mount.axis), flat = liesFlat(mount) ? cross(axis, mount.up!) : Math.abs(axis.y) > 0.99 ? { x: 1, y: 0, z: 0 } : cross({ x: 0, y: 1, z: 0 }, axis), wide = unit(add(flat, axis, -dot(flat, axis))), roll = (mount.rollDeg || 0) * RAD;
  return add(add(vec(), wide, Math.cos(roll)), cross(axis, wide), Math.sin(roll));
}

// --- what a cable can lie on -------------------------------------------------------------------------------------------

/** Something solid: how far a point is outside its surface (inside: negative) and which way out. Null: farther than `reach`. */
export interface Solid { bodyId: string; near(p: Vec, reach: number): { gap: number; out: Vec } | null;
  /** Where the way from one point to another goes through it, and the side it came from: a thin plate is not jumped over. */
  crossed(from: Vec, to: Vec): Crossing | null;
  /** Places to pass on the way around it: past its edges and through its cut-outs. */
  around?(at: Vec, room: number): Vec[];
}
/** `deep`: how far it is from there to the nearest edge or cut-out. */
export interface Crossing { at: Vec; out: Vec; deep: number }

/** Distance to a rectangle (or ellipse) around (x, z); negative inside. */
function flat(px: number, pz: number, c: PanelCutout): number {
  const x = Math.abs(px - c.x), z = Math.abs(pz - c.z), a = c.width / 2, b = c.height / 2;
  if (c.round) { const k = Math.hypot(x / a, z / b); return (k - 1) * Math.min(a, b); }
  const dx = x - a, dz = z - b;
  return Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0);
}
function inPlane(shape: PanelShape, p: Vec): number {
  let distance = flat(p.x, p.z, { x: 0, z: 0, width: shape.width, height: shape.height });
  for (const cut of shape.cutouts) distance = Math.max(distance, -flat(p.x, p.z, cut));
  return distance;
}
export function panelDistance(shape: PanelShape, p: Vec): number {
  const beside = inPlane(shape, p);
  const through = Math.abs(p.y - shape.thickness / 2) - shape.thickness / 2;
  return Math.hypot(Math.max(beside, 0), Math.max(through, 0)) + Math.min(Math.max(beside, through), 0);
}
export function panelSolid(bodyId: string, shape: PanelShape, pose: Pose): Solid {
  return {
    bodyId,
    near(point, reach) {
      const p = pose.toBody(point), gap = panelDistance(shape, p);
      if (gap > reach) return null;
      const h = 0.01, slope = (d: Vec): number => panelDistance(shape, add(p, d)) - panelDistance(shape, add(p, d, -1));
      return { gap, out: pose.turn(unit({ x: slope({ x: h, y: 0, z: 0 }), y: slope({ x: 0, y: h, z: 0 }), z: slope({ x: 0, y: 0, z: h }) })) };
    },
    crossed(from, to) {
      const a = pose.toBody(from), b = pose.toBody(to), middle = shape.thickness / 2, side = a.y >= middle ? 1 : -1;
      if ((b.y - middle) * side >= 0) return null;
      const face = middle + side * middle, t = Math.max(0, Math.min(1, (a.y - face) / (a.y - b.y || 1))), at = add(a, sub(b, a), t);
      const deep = -inPlane(shape, at);
      return deep <= 0 ? null : { at: pose.toRoom({ x: b.x, y: face, z: b.z }), out: pose.turn({ x: 0, y: side, z: 0 }), deep };
    },
    around(point, room) {
      const p = pose.toBody(point), w = shape.width / 2 + room, h = shape.height / 2 + room, y = shape.thickness / 2;
      return [{ x: w, y, z: p.z }, { x: -w, y, z: p.z }, { x: p.x, y, z: h }, { x: p.x, y, z: -h }, ...shape.cutouts.map((cut) => ({ x: cut.x, y, z: cut.z }))].map(pose.toRoom);
    },
  };
}

/** Triangles of a model in its body's coordinates, nine numbers each, found by the cell they touch. */
export class TriangleGrid {
  private readonly cells = new Map<number, number[]>();
  private readonly seen: Int32Array;
  private pass = 0;
  public readonly cell: number;
  public constructor(public readonly triangles: Float32Array) {
    const count = triangles.length / 9;
    this.seen = new Int32Array(count).fill(-1);
    let span = 0;
    for (let k = 0; k < triangles.length; k += 9) for (let a = 0; a < 3; a += 1) span += Math.max(triangles[k + a]!, triangles[k + 3 + a]!, triangles[k + 6 + a]!) - Math.min(triangles[k + a]!, triangles[k + 3 + a]!, triangles[k + 6 + a]!);
    this.cell = Math.max(2, Math.min(50, (span / Math.max(1, count * 3)) * 1.5));
    for (let t = 0; t < count; t += 1) {
      const lo = [0, 1, 2].map((a) => Math.floor(Math.min(triangles[t * 9 + a]!, triangles[t * 9 + 3 + a]!, triangles[t * 9 + 6 + a]!) / this.cell));
      const hi = [0, 1, 2].map((a) => Math.floor(Math.max(triangles[t * 9 + a]!, triangles[t * 9 + 3 + a]!, triangles[t * 9 + 6 + a]!) / this.cell));
      for (let x = lo[0]!; x <= hi[0]!; x += 1) for (let y = lo[1]!; y <= hi[1]!; y += 1) for (let z = lo[2]!; z <= hi[2]!; z += 1) {
        const key = this.key(x, y, z), list = this.cells.get(key);
        if (list) list.push(t); else this.cells.set(key, [t]);
      }
    }
  }
  private key(x: number, y: number, z: number): number { return (x + 50000) * 1e10 + (y + 50000) * 1e5 + (z + 50000); }
  /** The first triangle the way from a to b goes through. */
  public crossing(a: Vec, b: Vec): { at: Vec; out: Vec } | null {
    this.pass += 1;
    const c = this.cell, T = this.triangles, d = sub(b, a);
    let first = 1, found: Vec | null = null;
    for (let x = Math.floor(Math.min(a.x, b.x) / c); x <= Math.floor(Math.max(a.x, b.x) / c); x += 1) for (let y = Math.floor(Math.min(a.y, b.y) / c); y <= Math.floor(Math.max(a.y, b.y) / c); y += 1) for (let z = Math.floor(Math.min(a.z, b.z) / c); z <= Math.floor(Math.max(a.z, b.z) / c); z += 1) {
      for (const t of this.cells.get(this.key(x, y, z)) || []) {
        if (this.seen[t] === this.pass) continue;
        this.seen[t] = this.pass;
        const k = t * 9, p = vec(T[k], T[k + 1], T[k + 2]), u = sub(vec(T[k + 3], T[k + 4], T[k + 5]), p), v = sub(vec(T[k + 6], T[k + 7], T[k + 8]), p), h = cross(d, v), det = dot(u, h);
        if (Math.abs(det) < 1e-12) continue;
        const s = sub(a, p), m = dot(s, h) / det, q = cross(s, u), n = dot(d, q) / det, w = dot(v, q) / det;
        if (m < 0 || n < 0 || m + n > 1 || w < 0 || w > first) continue;
        first = w;
        found = unit(cross(u, v));
      }
    }
    return found && { at: add(a, d, first), out: dot(found, d) > 0 ? { x: -found.x, y: -found.y, z: -found.z } : found };
  }
  /** The nearest point of the surface within `reach`, and the way its triangle looks. */
  public nearest(p: Vec, reach: number): { distance: number; point: Vec; normal: Vec } | null {
    this.pass += 1;
    let best = reach * reach, found: Vec | null = null, triangle = 0;
    const c = this.cell, T = this.triangles;
    for (let x = Math.floor((p.x - reach) / c); x <= Math.floor((p.x + reach) / c); x += 1) for (let y = Math.floor((p.y - reach) / c); y <= Math.floor((p.y + reach) / c); y += 1) for (let z = Math.floor((p.z - reach) / c); z <= Math.floor((p.z + reach) / c); z += 1) {
      for (const t of this.cells.get(this.key(x, y, z)) || []) {
        if (this.seen[t] === this.pass) continue;
        this.seen[t] = this.pass;
        const k = t * 9, q = closest(p, vec(T[k], T[k + 1], T[k + 2]), vec(T[k + 3], T[k + 4], T[k + 5]), vec(T[k + 6], T[k + 7], T[k + 8]));
        const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 + (q.z - p.z) ** 2;
        if (d < best) { best = d; found = q; triangle = k; }
      }
    }
    if (!found) return null;
    const a = vec(T[triangle], T[triangle + 1], T[triangle + 2]);
    return { distance: Math.sqrt(best), point: found, normal: unit(cross(sub(vec(T[triangle + 3], T[triangle + 4], T[triangle + 5]), a), sub(vec(T[triangle + 6], T[triangle + 7], T[triangle + 8]), a))) };
  }
}
function closest(p: Vec, a: Vec, b: Vec, c: Vec): Vec {
  const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, ab, d1 / (d1 - d3 || 1));
  const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, ac, d2 / (d2 - d6 || 1));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, sub(c, b), (d4 - d3) / (d4 - d3 + (d5 - d6) || 1));
  const k = 1 / (va + vb + vc || 1);
  return add(add(a, ab, vb * k), ac, vc * k);
}
/** A model's surface. It is taken as a skin, not as a filled solid: a housing keeps its inside free for cables. */
export function modelSolid(bodyId: string, grid: TriangleGrid, pose: Pose): Solid {
  return {
    bodyId,
    near(point, reach) {
      const p = pose.toBody(point), hit = grid.nearest(p, reach);
      if (!hit) return null;
      return { gap: hit.distance, out: pose.turn(hit.distance > 1e-6 ? unit(sub(p, hit.point)) : hit.normal) };
    },
    crossed(from, to) {
      const hit = grid.crossing(pose.toBody(from), pose.toBody(to));
      return hit && { at: pose.toRoom(hit.at), out: pose.turn(hit.out), deep: Infinity };
    },
  };
}

// --- the cable ---------------------------------------------------------------------------------------------------------

export interface CableEnd { at: Vec; axis: Vec; bodyId: string | null }
export interface CableInput {
  lengthMm: number; diameterMm: number; bendRadiusMm: number; straightMm: number;
  a: CableEnd; b: CableEnd; clips: Vec[]; solids: Solid[]; gravity: boolean;
}
export interface CableShape {
  points: Vec[];
  /** How much the links had to give for the ends to meet: the length that is missing. */
  shortMm: number;
  steps: number;
}

const pathLength = (points: readonly Vec[]): number => { let sum = 0; for (let k = 1; k < points.length; k += 1) sum += size(sub(points[k]!, points[k - 1]!)); return sum; };
export { pathLength };

function resample(points: readonly Vec[], count: number): Vec[] {
  const total = pathLength(points), out: Vec[] = [{ ...points[0]! }];
  let k = 1, done = 0;
  for (let n = 1; n < count - 1; n += 1) {
    const want = (total * n) / (count - 1);
    let part = size(sub(points[k]!, points[k - 1]!));
    while (done + part < want && k < points.length - 1) { done += part; k += 1; part = size(sub(points[k]!, points[k - 1]!)); }
    out.push(add(points[k - 1]!, sub(points[k]!, points[k - 1]!), part > 1e-9 ? (want - done) / part : 0));
  }
  out.push({ ...points[points.length - 1]! });
  return out;
}

/** The corners of the way: ends, clips, and past the panels that stand between them. */
function wayOf(input: CableInput): Vec[] {
  const { a, b, straightMm: s } = input, way = [a.at, add(a.at, a.axis, s), ...input.clips, add(b.at, b.axis, s), b.at], room = Math.max(input.diameterMm, input.bendRadiusMm * 0.4);
  for (let k = 1, added = 0; k < way.length - 2 && added < 12; k += 1) {
    const from = way[k]!, to = way[k + 1]!, blocks = (p: Vec, q: Vec): Solid | undefined => input.solids.find((solid) => (solid.crossed(p, q)?.deep ?? 0) > input.diameterMm / 2);
    const solid = blocks(from, to);
    if (!solid?.around) continue;
    // where the straight way meets it, found by halving
    let low = from, high = to;
    for (let n = 0; n < 30; n += 1) { const middle = add(low, sub(high, low), 0.5); if (solid.crossed(from, middle)) high = middle; else low = middle; }
    const cost = (p: Vec): number => size(sub(p, from)) + size(sub(to, p)) + ([[from, p], [p, to]] as Array<[Vec, Vec]>).reduce((sum, [u, v]) => sum + (blocks(u, v) ? (blocks(u, v) === solid ? 1e6 : 200) : 0), 0);
    const best = solid.around(low, room).map((p) => ({ p, cost: cost(p) })).sort((u, v) => u.cost - v.cost)[0];
    if (!best || best.cost >= 1e6) continue;
    way.splice(k + 1, 0, best.p);
    added += 1;
    k -= 1;                                                          // the way to the new corner may meet something else
  }
  return way;
}

/** The way through ends and clips, a hair out of line so that a cable that is longer knows where to go. */
function firstShape(input: CableInput, count: number): Vec[] {
  const { a, b, straightMm: s } = input;
  const line = resample(wayOf(input), count);
  if (input.lengthMm - pathLength(line) <= 0.5) return line;
  const along = unit(sub(b.at, a.at), vec(1, 0, 0));
  let side = add(a.axis, b.axis);                                  // out where the connectors look, else down
  side = add(side, along, -dot(side, along));
  if (size(side) < 0.2) side = input.gravity ? vec(0, -1, 0) : cross(along, vec(0, 1, 0));
  side = add(side, along, -dot(side, along));
  side = unit(size(side) < 0.05 ? cross(along, vec(0, 0, 1)) : side, vec(1, 0, 0));
  return line.map((p, k) => add(p, side, Math.min(1.5, input.lengthMm / 100) * Math.sin((Math.PI * k) / (count - 1))));
}

/** Lets the cable come to rest. `from`: where it lay before, so that it follows when something moves. */
export function settleCable(input: CableInput, from?: readonly Vec[], maxSteps = 400): CableShape {
  const length = Math.max(input.lengthMm, 1), radius = input.diameterMm / 2;
  const count = Math.max(8, Math.min(120, Math.round(length / Math.max(2.5, Math.min(input.bendRadiusMm / 3, length / 24))) + 1));
  let link = length / (count - 1);
  const P = from && from.length > 3 ? resample(from, count) : firstShape(input, count);
  const before = P.map((p) => ({ ...p }));
  // nodes in the straight part at each connector do not move
  const held = Math.min(Math.floor(count / 3), Math.max(1, Math.ceil(input.straightMm / link - 0.2)));
  const fix = (): void => {
    for (let k = 0; k <= held; k += 1) { P[k] = add(input.a.at, input.a.axis, k * link); P[count - 1 - k] = add(input.b.at, input.b.axis, k * link); }
  };
  const free = (k: number): boolean => k > held && k < count - 1 - held;
  // paid out little by little: so it grows around what is in the way, not through it
  const full = link, first = Math.min(full, pathLength(P) / (count - 1)), paying = first < full * 0.999 ? Math.min(maxSteps * 0.5, 20 + ((full - first) * (count - 1)) / 2) : 0;
  // Of three points s links apart, the middle one may stand out of the line of the others by no more than on a circle of
  // the smallest radius; wide triples pass a bend on along the cable, narrow ones round it.
  const bend = (s: number, forth: boolean): void => {
    const most = input.bendRadiusMm * (1 - Math.cos(Math.min((s * link) / input.bendRadiusMm, 1.4)));
    for (let n = s; n < count - s; n += 1) {
      const k = forth ? n : count - 1 - n, m = P[k]!, a = P[k - s]!, c = P[k + s]!;
      const dx = m.x - (a.x + c.x) / 2, dy = m.y - (a.y + c.y) / 2, dz = m.z - (a.z + c.z) / 2, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d <= most) continue;
      const fm = free(k) ? 1 : 0, fa = free(k - s) ? 0.5 : 0, fc = free(k + s) ? 0.5 : 0, all = fm + (fa + fc) / 2;
      if (!all) continue;
      const e = (d - most) / d / all;
      if (fm) { m.x -= dx * e; m.y -= dy * e; m.z -= dz * e; }
      if (fa) { a.x += dx * e * fa; a.y += dy * e * fa; a.z += dz * e * fa; }
      if (fc) { c.x += dx * e * fc; c.y += dy * e * fc; c.z += dz * e * fc; }
    }
  };
  const last = input.clips.map((_, k) => Math.round(((k + 1) * (count - 1)) / (input.clips.length + 1)));
  const hold = (): void => {
    let after = held;
    input.clips.forEach((clip, n) => {
      let best = Infinity, at = last[n]!, t = 0;
      for (let k = after; k < count - 1 - held; k += 1) {
        if (!from && Math.abs(k - last[n]!) > count / 3) continue;
        const p = P[k]!, d = sub(P[k + 1]!, p), w = Math.max(0, Math.min(1, dot(sub(clip, p), d) / (dot(d, d) || 1))), gap = size(sub(clip, add(p, d, w)));
        if (gap < best) { best = gap; at = k; t = w; }
      }
      last[n] = at;
      after = at;
      const p = P[at]!, q = P[at + 1]!, move = sub(clip, add(p, sub(q, p), t)), share = 1 / ((1 - t) ** 2 + t ** 2);
      if (free(at)) P[at] = add(p, move, (1 - t) * share);
      if (free(at + 1)) P[at + 1] = add(q, move, t * share);
    });
  };
  const nearby = Math.max(radius, link / 2) + 2;
  const touch = (): void => {
    for (let k = held + 1; k < count - 1 - held; k += 1) for (const solid of input.solids) {
      const jumped = solid.crossed(before[k]!, P[k]!);
      if (jumped) { P[k] = add(jumped.at, jumped.out, radius); continue; }
      const hit = solid.near(P[k]!, nearby);
      if (hit && hit.gap < radius) P[k] = add(P[k]!, hit.out, Math.min(radius - hit.gap, nearby));
    }
    // and between the nodes: a link lies over an edge
    for (let k = held + 1; k < count - 2 - held; k += 1) for (const solid of input.solids) {
      const hit = solid.near(add(P[k]!, sub(P[k + 1]!, P[k]!), 0.5), nearby);
      if (hit && hit.gap < radius) for (const n of [k, k + 1]) P[n] = add(P[n]!, hit.out, Math.min(radius - hit.gap, nearby));
    }
  };
  // All links at once (a tridiagonal system): one by one, a long chain would need thousands of rounds to pass a pull on.
  const n = count - 1, dir: Vec[] = new Array(n), upper = new Float64Array(n), pulls = new Float64Array(n);
  const links = (): void => {
    for (let k = 0; k < n; k += 1) {
      const d = sub(P[k + 1]!, P[k]!), l = size(d) || 1e-9;
      dir[k] = { x: d.x / l, y: d.y / l, z: d.z / l };
      const side = k > 0 && free(k) ? -dot(dir[k - 1]!, dir[k]!) : 0;
      const middle = (free(k) ? 1 : 0) + (free(k + 1) ? 1 : 0) + 1e-3 - (k > 0 ? side * upper[k - 1]! : 0);
      upper[k] = free(k + 1) && k + 1 < n ? -dot(d, sub(P[k + 2]!, P[k + 1]!)) / (l * (size(sub(P[k + 2]!, P[k + 1]!)) || 1e-9)) / middle : 0;
      pulls[k] = ((free(k) || free(k + 1) ? l - link : 0) - (k > 0 ? side * pulls[k - 1]! : 0)) / middle;
    }
    for (let k = n - 2; k >= 0; k -= 1) pulls[k]! -= upper[k]! * pulls[k + 1]!;
    for (let k = 1; k < n; k += 1) if (free(k)) {
      const move = sub({ x: dir[k]!.x * pulls[k]!, y: dir[k]!.y * pulls[k]!, z: dir[k]!.z * pulls[k]! }, { x: dir[k - 1]!.x * pulls[k - 1]!, y: dir[k - 1]!.y * pulls[k - 1]!, z: dir[k - 1]!.z * pulls[k - 1]! });
      const far = size(move);
      P[k] = add(P[k]!, move, far > 2 * link ? (2 * link) / far : 1);
    }
  };
  const solve = (rounds: number): void => {
    for (let round = 0; round < rounds; round += 1) {
      fix();
      for (const s of [4, 2, 1]) if (s === 1 || s * link < 1.4 * input.bendRadiusMm) bend(s, round % 2 === 0);
      links();
      hold();
      if (round % 3 === 2) touch();
    }
  };
  let steps = 0;
  for (; steps < maxSteps; steps += 1) {
    let moved = 0;
    const cool = steps < paying ? 1 : Math.max(0.15, 1 - (steps - paying) / (maxSteps - paying));
    if (steps <= paying) { link = paying ? first + (full - first) * Math.min(1, (steps + 1) / paying) : full; }
    for (let k = 0; k < count; k += 1) {
      const p = P[k]!, o = before[k]!, vx = (p.x - o.x) * 0.9 * cool, vy = (p.y - o.y) * 0.9 * cool, vz = (p.z - o.z) * 0.9 * cool;
      before[k] = { ...p };
      if (!free(k)) continue;
      const limit = Math.max(1, link * 0.6), l = Math.hypot(vx, vy, vz), f = l > limit ? limit / l : 1;
      p.x += vx * f; p.y += vy * f - (input.gravity && link <= full * 1.001 ? 0.12 * cool : 0); p.z += vz * f;
    }
    solve(12);
    const stretched = pathLength(P) / n;                             // it does not reach: let it give evenly
    if (steps > paying && stretched > link * 1.002) link += (stretched - link) * 0.5;
    for (let k = 0; k < count; k += 1) moved = Math.max(moved, size(sub(P[k]!, before[k]!)));
    if (steps > paying + 30 && moved < 0.02) break;
  }
  solve(60);                                                        // at rest: what gravity still stretched goes back
  return { points: P.map((p) => ({ ...p })), shortMm: Math.max(0, pathLength(P) - length), steps };
}

/** The shortest cable that reaches from connector to connector, past the clips and around what is in the way. */
export function neededLength(input: CableInput): { lengthMm: number; shape: CableShape } {
  const s = input.straightMm;
  let length = pathLength(wayOf(input));
  // a turn back needs the length of its bend before it can be tried
  const next = input.clips[0] || add(input.b.at, input.b.axis, s), previous = input.clips[input.clips.length - 1] || add(input.a.at, input.a.axis, s);
  const angle = (axis: Vec, from: Vec, to: Vec): number => Math.acos(Math.max(-1, Math.min(1, dot(axis, unit(sub(to, from), axis)))));
  let shape = settleCable({ ...input, lengthMm: length, gravity: false });
  for (let n = 0; n < 8 && shape.shortMm > 0.004 * length + 0.2; n += 1) {
    length += shape.shortMm;
    shape = settleCable({ ...input, lengthMm: length, gravity: false }, shape.points, 200);
  }
  const bends = angle(input.a.axis, add(input.a.at, input.a.axis, s), next) + angle(input.b.axis, add(input.b.at, input.b.axis, s), previous);
  // links pushed together by a tight bend still show it: give the bend its room
  for (let n = 0; n < 12 && bends > 0.2 && smallestBend(shape.points, s) < input.bendRadiusMm * 0.9; n += 1) {
    length += Math.max(0.5, input.bendRadiusMm * 0.15);
    shape = settleCable({ ...input, lengthMm: length, gravity: false }, shape.points, 200);
  }
  return { lengthMm: length + shape.shortMm, shape };
}

/** Radius of the circle through three points. */
function radiusOf(a: Vec, b: Vec, c: Vec): number {
  const u = sub(b, a), v = sub(c, b), w = sub(c, a), area = size(cross(u, v));
  return area < 1e-9 ? (dot(u, v) < 0 ? 0 : Infinity) : (size(u) * size(v) * size(w)) / (2 * area);
}
/** The tightest bend, measured over about two links so that one kink between links does not count as a corner. */
export function smallestBend(points: readonly Vec[], _straightMm = 0): number {
  let least = Infinity;
  for (let k = 2; k < points.length - 2; k += 1) least = Math.min(least, radiusOf(points[k - 2]!, points[k]!, points[k + 2]!));
  return least;
}

/** The body a cable would have to go through to lie like this. Across an edge, a link may cut the corner. */
/** A straight step of a cable that lies around an edge cuts the corner a little: in through one face, out through one that
 * meets it. A cable that goes through a plate crosses two faces that look away from each other, through a skin one. */
function cutsCorner(solid: Solid, p: Vec, q: Vec, diameterMm: number): boolean {
  const into = solid.crossed(p, q), from = solid.crossed(q, p);
  return Boolean(into && from) && size(sub(into!.at, from!.at)) < 2 * diameterMm && dot(into!.out, from!.out) > -0.5;
}
function through(points: readonly Vec[], solids: readonly Solid[], diameterMm: number, straightMm: number): string | null {
  let along = 0;
  const total = pathLength(points);
  for (let k = 1; k < points.length; k += 1) {
    const p = points[k - 1]!, q = points[k]!, step = size(sub(q, p));
    along += step;
    if (along - step < straightMm || along > total - straightMm) continue;
    for (const solid of solids) if (((solid.crossed(p, q)?.deep ?? 0) > step && !cutsCorner(solid, p, q, diameterMm)) || (solid.near(q, diameterMm)?.gap ?? 1) < -diameterMm / 2) return solid.bodyId;
  }
  return null;
}

/**
 * The way the width of a ribbon lies at each point: along the connectors' long sides at the ends, between them so that
 * it bends over its flat side. (For other cables: the same without a twist of its own.)
 */
export function widthsAlong(points: readonly Vec[], start: Vec, end: Vec): Vec[] {
  const n = points.length, way = points.map((_, k) => unit(sub(points[Math.min(n - 1, k + 1)]!, points[Math.max(0, k - 1)]!), vec(1, 0, 0)));
  const square = (v: Vec, k: number, otherwise: Vec): Vec => unit(add(v, way[k]!, -dot(v, way[k]!)), otherwise);
  const out: Vec[] = [square(start, 0, cross(way[0]!, vec(0, 1, 0)))];
  for (let k = 1; k < n; k += 1) out.push(square(out[k - 1]!, k, out[k - 1]!));
  let goal = square(end, n - 1, out[n - 1]!);
  if (dot(goal, out[n - 1]!) < 0) goal = { x: -goal.x, y: -goal.y, z: -goal.z };
  const off = Math.atan2(dot(cross(out[n - 1]!, goal), way[n - 1]!), dot(out[n - 1]!, goal));
  for (let k = 1; k < n; k += 1) { const angle = (off * k) / (n - 1), w = out[k]!; out[k] = add(add(vec(), w, Math.cos(angle)), cross(way[k]!, w), Math.sin(angle)); }
  const curl = points.map((_, k) => (k && k < n - 1 ? cross(unit(sub(points[k]!, points[k - 1]!)), unit(sub(points[k + 1]!, points[k]!))) : vec()));
  for (let round = 0; round < 80; round += 1) for (let k = 1; k < n - 1; k += 1) {
    const over = curl[k]!, side = dot(over, out[k]!) < 0 ? -3 : 3;
    out[k] = square(add(add(out[k - 1]!, out[k + 1]!), over, side), k, out[k]!);
  }
  return out;
}
/** The tightest bend over the edge of a ribbon, in the plane of its width: it cannot do that, it buckles or tears. */
export function edgeBend(points: readonly Vec[], widths: readonly Vec[]): number {
  let least = Infinity;
  for (let k = 2; k < points.length - 2; k += 1) {
    const a = sub(points[k]!, points[k - 2]!), b = sub(points[k + 2]!, points[k]!), turn = Math.abs(dot(sub(unit(b), unit(a)), widths[k]!));
    if (turn > 1e-6) least = Math.min(least, (size(a) + size(b)) / 2 / turn);
  }
  return least;
}

/** What a cable is made of, with what was chosen on the bench. */
export interface Dress { look: CableLook; diameterMm: number; bendRadiusMm: number; widthMm: number; pitchMm: number; jacket: string }
export interface CoreLook { color: string; stripe?: string; diameterMm: number; pinA: number; pinB: number }
export function dressOf(cable: CableSpec, own?: WorkbenchCable): Dress {
  const look = own?.look ?? cable.look ?? 'wires', changed = look !== (cable.look ?? 'wires'), flat = look === 'ribbon' || look === 'ffc', pitchMm = own?.pitchMm ?? (changed ? undefined : cable.pitchMm) ?? (look === 'ffc' ? 0.5 : 1.27);
  // where the catalogue says nothing: a ribbon is 0.9 mm thick and may be laid over 5 mm; an FFC 0.3 mm (at its ends) and 3 mm; a jacket is 0.8 mm, and 4 times the diameter
  const diameterMm = own?.diameterMm ?? (look === 'ribbon' ? 0.9 : look === 'ffc' ? 0.3 : look === 'round' && changed ? cable.diameterMm + 1.6 : cable.diameterMm);
  return { look, diameterMm, pitchMm, bendRadiusMm: own?.bendRadiusMm ?? (look === 'ribbon' ? 5 : look === 'ffc' ? 3 : changed ? diameterMm * 4 : cable.bendRadiusMm), widthMm: flat ? ((cable.cores?.length || 1) + (look === 'ffc' ? 1 : 0)) * pitchMm : diameterMm, jacket: own?.jacket ?? '#2b3038' };
}

export interface CableFinding { level: 'error' | 'warning'; text: string }
export interface CableReport {
  key: string; lengthMm: number | null; neededMm: number; spareMm: number | null; bendMm: number; bendRadiusMm: number; diameterMm: number;
  /** Between the way a connector looks and the way its cable has to go, in degrees. */
  turnA: number; turnB: number;
  /** The way its width lies at each point. */
  widths: Vec[];
  /** An FFC between two lying connectors that both touch it from below: are its contacts on the same side at both ends? */
  contacts?: 'same' | 'opposite';
  /** The hinge position that needs the longest cable. */
  worst?: { bodyId: string; angleDeg: number; neededMm: number };
  findings: CableFinding[]; points: Vec[];
}
export interface CableSpec { key: string; a: string; b: string; diameterMm: number; bendRadiusMm: number; lengthMm: number | null; nameA?: string; nameB?: string; look?: CableLook; pitchMm?: number; cores?: CoreLook[] }

const nextTo = (body: WorkbenchBody | undefined): string => (body ? body.name : 'the room');
export function solidsOf(bench: WorkbenchDocument, grids: ReadonlyMap<string, TriangleGrid>, angles: Readonly<Record<string, number>> = {}): Solid[] {
  const out: Solid[] = [];
  for (const body of bench.bodies) {
    if (body.hidden) continue;
    const pose = poseOf(body, angles[body.id] ?? body.hinge?.angleDeg), grid = grids.get(body.id);
    if (body.panel) out.push(panelSolid(body.id, body.panel, pose)); else if (grid) out.push(modelSolid(body.id, grid, pose));
  }
  return out;
}
export function cableInput(bench: WorkbenchDocument, cable: CableSpec, solids: Solid[], angles: Readonly<Record<string, number>> = {}): CableInput | null {
  const own = bench.cables[cable.key], a = bench.mounts[cable.a], b = bench.mounts[cable.b];
  if (!a || !b) return null;
  const dress = dressOf(cable, own);
  const place = (id: string | null): Pose => { const body = bench.bodies.find((item) => item.id === id); return poseOf(body, (id && angles[id] !== undefined ? angles[id] : body?.hinge?.angleDeg)); };
  const end = (mount: WorkbenchMount): CableEnd => { const pose = place(mount.bodyId); const axis = unit(pose.turn(mount.axis)); return { at: add(add(pose.toRoom(mount.position), axis, mount.plugMm), pose.turn(mount.up || mount.axis), riseOf(mount, dress)), axis, bodyId: mount.bodyId }; };
  return {
    lengthMm: own?.lengthMm ?? cable.lengthMm ?? 0, diameterMm: dress.diameterMm, bendRadiusMm: dress.bendRadiusMm,
    straightMm: own?.straightMm ?? bench.settings.straightMm, a: end(a), b: end(b), clips: (own?.clips || []).map((clip) => place(clip.bodyId).toRoom(clip.position)), solids: own?.held ? [] : solids, gravity: bench.settings.gravity,
  };
}

/** Everything the bench can tell about one cable. `sweep`: also with every hinge in all its positions. */
export function testCable(bench: WorkbenchDocument, cable: CableSpec, grids: ReadonlyMap<string, TriangleGrid>, options: { sweep?: boolean; from?: readonly Vec[] } = {}): CableReport | null {
  const held = Boolean(bench.cables[cable.key]?.held), solids = held ? [] : solidsOf(bench, grids), input = cableInput(bench, cable, solids);
  if (!input) return null;
  const nameA = cable.nameA || cable.a, nameB = cable.nameB || cable.b, findings: CableFinding[] = [];
  const need = neededLength(input), given = input.lengthMm > 0 ? input.lengthMm : null;
  const shape = given ? settleCable(input, options.from) : need.shape;
  const spare = given === null ? null : given - need.lengthMm;
  const mm = (value: number): string => `${Math.round(value)} mm`;
  if (given === null) findings.push({ level: 'warning', text: `No length entered: it needs ${mm(need.lengthMm)}.` });
  else if (spare! < -Math.max(held ? 2 : 0.5, given * (held ? 0.02 : 0.005))) findings.push({ level: 'error', text: `Too short by ${mm(-spare!)}: ${mm(given)} given, ${mm(need.lengthMm)} needed.` });
  else if (!held && spare! < need.lengthMm * bench.settings.sparePercent / 100) findings.push({ level: 'warning', text: `Only ${mm(Math.max(0, spare!))} spare: ${bench.settings.sparePercent} % of ${mm(need.lengthMm)} is wanted.` });
  const bend = Math.min(smallestBend(shape.points), 1e6);
  if (bend < input.bendRadiusMm * 0.85 && !(spare !== null && spare < 0)) findings.push({ level: 'error', text: `Bent to ${bend.toFixed(1)} mm: the smallest radius is ${input.bendRadiusMm.toFixed(1)} mm.` });
  const wideAt = (id: string): Vec => { const mount = bench.mounts[id]!; return poseOf(bench.bodies.find((body) => body.id === mount.bodyId)).turn(wideOf(mount)); };
  const widths = widthsAlong(shape.points, wideAt(cable.a), wideAt(cable.b)), dress = dressOf(cable, bench.cables[cable.key]);
  let contacts: CableReport['contacts'];
  if (dress.look === 'ffc') {
    const side = (id: string, k: number, next: number): number => { const mount = bench.mounts[id]!, up = poseOf(bench.bodies.find((body) => body.id === mount.bodyId)).turn(mount.up || mount.axis); return dot(cross(sub(shape.points[next]!, shape.points[k]!), widths[k]!), up); };
    const n = shape.points.length;
    if (liesFlat(bench.mounts[cable.a]!) && liesFlat(bench.mounts[cable.b]!)) contacts = side(cable.a, 0, 1) * side(cable.b, n - 2, n - 1) > 0 ? 'same' : 'opposite';
  }
  if ((dress.look === 'ribbon' || dress.look === 'ffc') && !(spare !== null && spare < 0)) {
    const edge = edgeBend(shape.points, widths);
    if (edge < dress.widthMm * 5) findings.push({ level: 'warning', text: `The ${dress.look === 'ffc' ? 'FFC' : 'ribbon'} would have to bend on its edge (${mm(edge)}, it is ${mm(dress.widthMm)} wide): turn or shift a connector, or hold it so that it folds over its flat side.` });
  }
  const pierced = through(shape.points, solids, input.diameterMm, input.straightMm);
  if (pierced) findings.push({ level: 'error', text: `It goes through ${nextTo(bench.bodies.find((body) => body.id === pierced))}: hold it on a way around with a clip.` });
  const degrees = (axis: Vec, from: Vec, to: Vec): number => Math.acos(Math.max(-1, Math.min(1, dot(axis, unit(sub(to, from), axis))))) / RAD;
  const turnA = degrees(input.a.axis, input.a.at, input.clips[0] || input.b.at), turnB = degrees(input.b.axis, input.b.at, input.clips[input.clips.length - 1] || input.a.at);
  for (const [name, angle] of [[nameA, turnA], [nameB, turnB]] as Array<[string, number]>) if (angle > 120) findings.push({ level: 'warning', text: `${name} looks away from where its cable goes: it turns back by ${Math.round(angle)}°.` });
  for (const [name, id, end] of [[nameA, cable.a, input.a], [nameB, cable.b, input.b]] as Array<[string, string, CableEnd]>) {
    const plug = bench.mounts[id]!.plugMm, room = plug + input.straightMm;     // the mated plug and its cable, measured from where the connector sits
    let blocked: { by: string; at: number } | null = null;
    for (let d = Math.min(4, room / 4); d <= room && !blocked; d += 2) for (const solid of solids) {
      const hit = solid.near(add(end.at, end.axis, d - plug), input.diameterMm / 2 + 1);
      if (hit && hit.gap < input.diameterMm / 2 && !(solid.bodyId === end.bodyId && d <= input.diameterMm)) { blocked = { by: nextTo(bench.bodies.find((body) => body.id === solid.bodyId)), at: d }; break; }
    }
    if (blocked) findings.push({ level: 'error', text: `${name} cannot be plugged: ${blocked.by} is ${mm(blocked.at)} in front of it, ${mm(room)} are needed.` });
  }
  let worst: CableReport['worst'];
  if (options.sweep !== false) for (const body of bench.bodies) {
    if (!body.hinge) continue;
    const ids = [bench.mounts[cable.a]!.bodyId, bench.mounts[cable.b]!.bodyId, ...(bench.cables[cable.key]?.clips || []).map((clip) => clip.bodyId)];
    if (!ids.includes(body.id) || ids.every((id) => id === body.id)) continue;
    for (let n = 0; n <= 6; n += 1) {
      const angle = body.hinge.fromDeg + ((body.hinge.toDeg - body.hinge.fromDeg) * n) / 6, angles = { [body.id]: angle };
      const at = cableInput(bench, cable, solidsOf(bench, grids, angles), angles)!, needed = neededLength(at).lengthMm;
      if (!worst || needed > worst.neededMm) worst = { bodyId: body.id, angleDeg: angle, neededMm: needed };
    }
  }
  if (worst && given !== null && worst.neededMm > given * 1.005 && spare! >= 0) findings.push({ level: 'error', text: `Too short by ${mm(worst.neededMm - given)} with ${nextTo(bench.bodies.find((body) => body.id === worst!.bodyId))} at ${Math.round(worst.angleDeg)}°.` });
  return { key: cable.key, lengthMm: given, neededMm: need.lengthMm, spareMm: spare, bendMm: bend, bendRadiusMm: input.bendRadiusMm, diameterMm: input.diameterMm, turnA, turnB, worst, findings, points: shape.points, widths, contacts };
}

/** The length to cut: the longest need of all hinge positions, the wanted spare, up to the next step. */
export function lengthToCut(report: CableReport, sparePercent: number, stepMm = 10): number {
  const need = Math.max(report.neededMm, report.worst?.neededMm ?? 0) * (1 + sparePercent / 100);
  return Math.ceil(need / stepMm - 1e-9) * stepMm;
}

// --- from the drawing to the bench and back -----------------------------------------------------------------------------

export interface BenchCable extends CableSpec { name: string; wireIds: string[]; /** Its wires are not all entered with the same length. */ mixed: boolean }
/** The real parts of a connector, when its part number is in the library: the plug on the cable, and the board's half for a plug from above or along the board. */
export interface ConnectorParts { plug?: PartModel; header?: PartModel; side?: PartModel; plugMpn?: string; headerMpn?: string; sideMpn?: string; /** The part numbers it mates with. */ mates?: string[] }
export interface BenchConnector { id: string; name: string; ports: number; x: number; y: number; parts?: ConnectorParts }
/** How far a mated plug reaches from the surface to where its wires leave, standing or lying; null when it is not known. */
export function matedLength(parts: ConnectorParts | undefined, flat: boolean): number | null {
  const half = flat ? parts?.side : parts?.header;
  if (half?.matedMm) return half.matedMm;
  if (!parts?.plug) return null;
  return half ? Math.round((flat ? half.depthMm : half.heightMm) + parts.plug.heightMm * 0.4) : (!flat && parts.plug.matedMm) || Math.ceil(parts.plug.heightMm + 1);
}

// --- plugs and the connectors of the boards -----------------------------------------------------------------------------

export interface SocketPlace { body: WorkbenchBody; socket: BoardSocket; /** The plug in it. */ taken: string | null }
export function socketsOf(bench: WorkbenchDocument): SocketPlace[] {
  const taken = new Map(Object.entries(bench.mounts).filter(([, mount]) => mount.socket && mount.bodyId).map(([id, mount]) => [`${mount.bodyId} ${mount.socket}`, id]));
  return bench.bodies.flatMap((body) => (body.sockets || []).map((socket) => ({ body, socket, taken: taken.get(`${body.id} ${socket.id}`) ?? null })));
}
/** The connector that a plug sits in. */
export const socketOf = (bench: WorkbenchDocument, id: string): SocketPlace | undefined => { const mount = bench.mounts[id]; return mount?.socket ? socketsOf(bench).find((item) => item.body.id === mount.bodyId && item.socket.id === mount.socket) : undefined; };
/** The connector that the drawing wires a plug to. */
export const homeOf = (bench: WorkbenchDocument, id: string): SocketPlace | undefined => socketsOf(bench).find((item) => item.socket.plug === id);
/** Does a plug go into a connector? If not, why; if so, whether it is the one the drawing means. */
export function plugFits(plug: Pick<BenchConnector, 'id' | 'parts'>, place: SocketPlace, name: (id: string) => string = (id) => id, meant?: SocketPlace): { ok: boolean; home: boolean; why: string } {
  const { socket, taken } = place, home = socket.plug === plug.id, mates = plug.parts?.mates || [], type = plug.parts?.plugMpn;
  if (taken && taken !== plug.id) return { ok: false, home, why: `${name(taken)} is in ${socket.name} already` };
  if (home || (socket.mpn && mates.includes(socket.mpn))) return { ok: true, home, why: home || !(socket.plug || meant) ? '' : `The drawing wires ${name(plug.id)} to ${meant ? meant.socket.name : 'another connector'}, not to ${socket.name}: its pins may carry other signals` };
  if (!type) return { ok: false, home, why: `${name(plug.id)} has no part number, so nobody knows whether it goes into ${socket.name}` };
  if (!socket.mpn) return { ok: false, home, why: `${socket.name} has no part number, so nobody knows what goes into it` };
  return { ok: false, home, why: `${type} does not go into ${socket.name} (${socket.mpn})` };
}
/** Pushes a plug into a connector of a board. `half` is the model of that connector. */
export function plugIn(bench: WorkbenchDocument, id: string, { body, socket }: Pick<SocketPlace, 'body' | 'socket'>, parts?: ConnectorParts, half?: PartModel): WorkbenchMount {
  const mount: WorkbenchMount = { bodyId: body.id, socket: socket.id, position: { ...socket.position }, axis: { ...socket.axis }, up: { ...socket.up }, plugMm: 15 }, flat = liesFlat(mount);
  mount.plugMm = matedLength({ ...(parts?.plug ? { plug: parts.plug } : {}), ...(half ? { [flat ? 'side' : 'header']: half } : {}) }, flat) ?? 15;
  if (socket.rollDeg) mount.rollDeg = socket.rollDeg;
  if (flat) mount.riseMm = Math.max(parts?.plug?.depthMm || 0, half?.heightMm || 0) / 2 || 3;
  return (bench.mounts[id] = mount);
}
/** Pulls a plug out: it stays before its connector, `gapMm` away. */
export function pullOut(bench: WorkbenchDocument, id: string, parts?: ConnectorParts, gapMm = 25): void {
  const mount = bench.mounts[id];
  if (!mount?.socket) return;
  const { rollDeg, axis } = mount, plugMm = parts?.plug?.heightMm ?? 10, far = Math.max(0, mount.plugMm - plugMm) + gapMm;
  bench.mounts[id] = { bodyId: mount.bodyId, position: add(add(mount.position, unit(axis), far), unit(mount.up || axis), liesFlat(mount) ? mount.riseMm || 0 : 0), axis, plugMm, ...(rollDeg ? { rollDeg } : {}) };
}
/** Puts every loose plug into the connector the drawing wires it to; how many went in. */
export function plugAll(bench: WorkbenchDocument, connectors: readonly BenchConnector[], halfOf: (mpn: string | undefined) => PartModel | undefined): number {
  let done = 0;
  for (const item of connectors) { const home = homeOf(bench, item.id); if (home && !home.taken) { plugIn(bench, item.id, home, item.parts, halfOf(home.socket.mpn)); done += 1; } }
  return done;
}

/** What the cable library says about a cable: its kind, outside and pitch. */
export interface CableDefinition { kind?: string; nominalOuterDiameterMm?: number; pitchMm?: number }
/** The cables of a drawing: the wires of one bundle between the same two connectors are one cable. */
export function benchCables(document: Readonly<EditorDocument>, config: CablingConfig, library: ReadonlyMap<string, CableDefinition> = new Map()): BenchCable[] {
  const results = new Map(computeCabling(document, config).conductors.map((item) => [item.wireId, item]));
  const groups = new Map<string, { a: string; b: string; bundle: string; ids: string[] }>(), ends = new Map<string, Set<string>>();
  for (const id of document.wireOrder) {
    const wire = document.wires[id];
    if (!wire || wire.source.kind !== 'port' || wire.target.kind !== 'port' || wire.source.componentId === wire.target.componentId) continue;
    const [a, b] = [wire.source.componentId, wire.target.componentId].sort() as [string, string], bundle = bundleOf(document, wire), key = `${bundle}|${a}|${b}`;
    const group = groups.get(key) || { a, b, bundle, ids: [] };
    group.ids.push(id);
    groups.set(key, group);
    ends.set(bundle, (ends.get(bundle) || new Set()).add(`${a}|${b}`));
  }
  const name = (id: string): string => document.components[id]?.designator || id;
  return [...groups].map(([key, group]) => {
    const wires = group.ids.map((id) => results.get(id)!), lengths = wires.filter((wire) => wire.lengthFrom === 'entered').map((wire) => wire.lengthMm);
    const widths = wires.map((wire) => wire.outerDiameterMm ?? 1.5);
    let across = widths.length === 1 ? widths[0]! : 1.2 * Math.sqrt(widths.reduce((sum, d) => sum + d * d, 0));
    const kinds = new Set(group.ids.map((id) => String(document.wires[id]!.metadata?.cableDefinitionId ?? ''))), definition = kinds.size === 1 ? library.get([...kinds][0]!) : undefined;
    const look: CableLook = definition?.kind === 'flat-ribbon' ? 'ribbon' : definition?.kind === 'ffc' ? 'ffc' : definition && definition.kind !== 'discrete' ? 'round' : 'wires';
    if (look === 'round') across = definition!.nominalOuterDiameterMm ?? across + 1.6;
    const pin = (component: string, port: string): number => Math.max(0, document.components[component]?.ports?.findIndex((item) => item.id === port) ?? 0);
    const cores = group.ids.map((id, k): CoreLook => {
      const wire = document.wires[id]!, pattern = wire.style?.pattern as { color?: string; base?: string; stripe?: string } | undefined, ends = [wire.source, wire.target] as Array<{ componentId: string; portId: string }>, at = (component: string): number => pin(component, ends.find((item) => item.componentId === component)!.portId);
      return { color: pattern?.color ?? pattern?.base ?? '#94a3b8', stripe: pattern?.stripe, diameterMm: widths[k]!, pinA: at(group.a), pinB: at(group.b) };
    }).sort((a, b) => a.pinA - b.pinA);
    return {
      look, pitchMm: definition?.pitchMm, cores, key, a: group.a, b: group.b, nameA: name(group.a), nameB: name(group.b), wireIds: group.ids, diameterMm: Number(across.toFixed(2)), bendRadiusMm: Number((across * 4).toFixed(1)),
      lengthMm: lengths.length ? Math.min(...lengths) : null, mixed: lengths.length > 0 && (lengths.length < wires.length || Math.max(...lengths) - Math.min(...lengths) > 0.01),
      name: ends.get(group.bundle)!.size > 1 ? `${group.bundle} (${name(group.a)} – ${name(group.b)})` : group.bundle,
    };
  });
}
/** Puts connectors that are not on the bench yet on a panel, as they stand in the drawing, as far apart as the cables suggest. */
export function placeConnectors(bench: WorkbenchDocument, connectors: readonly BenchConnector[], cables: readonly BenchCable[]): number {
  const left = connectors.filter((item) => !bench.mounts[item.id]);
  if (!left.length) return 0;
  const at = new Map(connectors.map((item) => [item.id, item])), scales: number[] = [];
  for (const cable of cables) {
    const a = at.get(cable.a), b = at.get(cable.b), drawn = a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 0;
    if (drawn > 1 && cable.lengthMm) scales.push((cable.lengthMm * 0.75) / drawn);
  }
  const scale = scales.length ? Math.min(...scales) : 1;
  const xs = left.map((item) => item.x * scale), ys = left.map((item) => item.y * scale), mx = (Math.min(...xs) + Math.max(...xs)) / 2, my = (Math.min(...ys) + Math.max(...ys)) / 2;
  const width = Math.ceil((Math.max(...xs) - Math.min(...xs) + 100) / 10) * 10, height = Math.ceil((Math.max(...ys) - Math.min(...ys) + 100) / 10) * 10;
  const body = newPanel(bench, width, height);
  bench.bodies.push(body);
  left.forEach((item, k) => { bench.mounts[item.id] = { bodyId: body.id, position: { x: Math.round(xs[k]! - mx), y: body.panel!.thickness, z: Math.round(ys[k]! - my) }, axis: { x: 0, y: 1, z: 0 }, up: { x: 0, y: 1, z: 0 }, plugMm: matedLength(item.parts, false) ?? 15 }; });
  return left.length;
}
export function newId(bench: WorkbenchDocument, prefix: string): string {
  const used = new Set([...bench.bodies.map((body) => body.id), ...Object.values(bench.cables).flatMap((cable) => cable.clips.map((clip) => clip.id))]);
  let n = 1;
  while (used.has(`${prefix}${n}`)) n += 1;
  return `${prefix}${n}`;
}
export function newPanel(bench: WorkbenchDocument, width = 300, height = 200): WorkbenchBody {
  const id = newId(bench, 'panel');
  return { id, name: `Panel ${id.slice(5)}`, position: vec(), rotationDeg: vec(), color: '#7d8ca3', opacity: 1, panel: { width, height, thickness: 2, cutouts: [] } };
}

/** A device to be snapped on a rail; `components` are its parts in the drawing, whose wires end on it. */
export interface RailDevice { tag: string; name: string; widthMm: number; heightMm: number; depthMm: number; components: string[] }
export interface PlateRules { widthMm: number; /** Free space above and below each row, for ducts and wires. */ rowGapMm: number; betweenMm: number; edgeMm: number }
export const PLATE_RULES: PlateRules = { widthMm: 500, rowGapMm: 60, betweenMm: 2, edgeMm: 30 };
/**
 * A mounting plate with 35 mm rails and the devices as boxes on them, in the order given, row by row. The plate gets
 * as high as the rows need. Wires of the drawing then end at the front lower edge of their device.
 */
export function mountDevices(bench: WorkbenchDocument, devices: readonly RailDevice[], rules: PlateRules = PLATE_RULES): WorkbenchBody {
  const room = rules.widthMm - 2 * rules.edgeMm, rail = 7.5;
  for (const device of devices) {
    if (![device.widthMm, device.heightMm, device.depthMm].every((value) => value > 0 && value < 5000)) throw new Error(`${device.name} needs a width, a height and a depth.`);
    if (device.widthMm > room) throw new Error(`${device.name} is ${device.widthMm} mm wide, and a rail has ${Math.round(room)} mm.`);
  }
  const rows: Array<{ devices: RailDevice[]; used: number; height: number }> = [];
  for (const device of devices) {
    let row = rows[rows.length - 1];
    if (!row || row.used + rules.betweenMm + device.widthMm > room) { row = { devices: [], used: -rules.betweenMm, height: 35 }; rows.push(row); }
    row.devices.push(device);
    row.used += rules.betweenMm + device.widthMm;
    row.height = Math.max(row.height, device.heightMm);
  }
  const height = Math.ceil(rows.reduce((sum, row) => sum + row.height + 2 * rules.rowGapMm, 0) || 200);
  const plate = newPanel(bench, rules.widthMm, height);
  plate.name = `Mounting plate ${rules.widthMm} × ${height}`;
  plate.color = '#b8bec7';
  // beside what is there already
  const right = Math.max(...bench.bodies.map((body) => body.position.x + (body.panel?.width || 300) / 2));
  if (bench.bodies.length) plate.position.x = Math.round(right + 100 + rules.widthMm / 2);
  bench.bodies.push(plate);
  const top = plate.panel!.thickness;
  const box = (name: string, prefix: string, x: number, y: number, z: number, width: number, high: number, deep: number, color: string): WorkbenchBody => {
    const body: WorkbenchBody = { ...newPanel(bench), id: newId(bench, prefix), name, color, position: vec(plate.position.x + x, plate.position.y + y, plate.position.z + z), panel: { width, height: high, thickness: deep, cutouts: [] } };
    bench.bodies.push(body);
    return body;
  };
  let z = -height / 2;
  rows.forEach((row, index) => {
    const middle = z + rules.rowGapMm + row.height / 2;
    z += row.height + 2 * rules.rowGapMm;
    box(`Rail ${index + 1}`, 'rail', 0, top, middle, room, 35, rail, '#d6dae0');
    let x = -room / 2;
    for (const device of row.devices) {
      const body = box(device.name, 'device', x + device.widthMm / 2, top + rail, middle, device.widthMm, device.heightMm, device.depthMm, '#5b6675');
      body.device = device.tag;
      x += device.widthMm + rules.betweenMm;
      device.components.forEach((id, k) => { bench.mounts[id] = { bodyId: body.id, position: vec(Number((((k + 1) / (device.components.length + 1) - 0.5) * device.widthMm).toFixed(2)), device.depthMm, Number((device.heightMm / 2 - Math.min(5, device.heightMm / 4)).toFixed(2))), axis: vec(0, 1, 0), up: vec(0, 1, 0), plugMm: 0 }; });
    }
  });
  return plate;
}

/** A bare printed circuit board: a panel of FR4. */
export function newBoard(bench: WorkbenchDocument, width = 80, height = 60): WorkbenchBody {
  const id = newId(bench, 'pcb');
  return { ...newPanel(bench, width, height), id, name: `PCB ${id.slice(3)}`, color: '#14603f', panel: { width, height, thickness: 1.6, cutouts: [] } };
}

/** Where along a resting cable a point is, and how far from it. */
export function alongCable(points: readonly Vec[], p: Vec): { index: number; gap: number } {
  let best = { index: 0, gap: Infinity };
  points.forEach((q, index) => { const gap = size(sub(p, q)); if (gap < best.gap) best = { index, gap }; });
  return best;
}

/** The corners of every triangle of an STL file, text or binary. */
export function readStl(data: ArrayBuffer): Float32Array {
  const view = new DataView(data), count = data.byteLength >= 84 ? view.getUint32(80, true) : 0;
  if (count && 84 + count * 50 <= data.byteLength && 84 + count * 50 + 512 > data.byteLength) {
    const out = new Float32Array(count * 9);
    for (let t = 0; t < count; t += 1) for (let k = 0; k < 9; k += 1) out[t * 9 + k] = view.getFloat32(84 + t * 50 + 12 + k * 4, true);
    return out;
  }
  const numbers: number[] = [];
  for (const hit of new TextDecoder().decode(data).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) numbers.push(Number(hit[1]), Number(hit[2]), Number(hit[3]));
  if (!numbers.length || numbers.length % 9 || numbers.some((value) => !Number.isFinite(value))) throw new Error('This is not an STL file with triangles.');
  return new Float32Array(numbers);
}

/** The panel as a DXF drawing (R12, mm) for a laser cutter, a mill or a CAD program; seen from its outer face. */
export function panelDxf(panel: PanelShape): string {
  const out = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const f = (value: number): string => String(Number(value.toFixed(4)));
  const ring = (layer: string, points: Array<[number, number]>): void => points.forEach((p, k) => {
    const q = points[(k + 1) % points.length]!;
    out.push('0', 'LINE', '8', layer, '10', f(p[0]), '20', f(p[1]), '30', '0', '11', f(q[0]), '21', f(q[1]), '31', '0');
  });
  const box = (layer: string, x: number, y: number, w: number, h: number): void => ring(layer, [[x - w / 2, y - h / 2], [x + w / 2, y - h / 2], [x + w / 2, y + h / 2], [x - w / 2, y + h / 2]]);
  box('OUTLINE', 0, 0, panel.width, panel.height);
  for (const cut of panel.cutouts) {                                 // z runs down on the sheet
    if (!cut.round) box('CUTOUT', cut.x, -cut.z, cut.width, cut.height);
    else if (Math.abs(cut.width - cut.height) < 1e-6) out.push('0', 'CIRCLE', '8', 'CUTOUT', '10', f(cut.x), '20', f(-cut.z), '30', '0', '40', f(cut.width / 2));
    else ring('CUTOUT', Array.from({ length: 72 }, (_, k): [number, number] => [cut.x + (cut.width / 2) * Math.cos((k * Math.PI) / 36), -cut.z + (cut.height / 2) * Math.sin((k * Math.PI) / 36)]));
  }
  out.push('0', 'ENDSEC', '0', 'EOF', '');
  return out.join('\n');
}
