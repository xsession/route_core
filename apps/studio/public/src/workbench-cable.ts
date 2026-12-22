// How a cable of the 3D bench looks: a grey ribbon with its red edge, a jacketed cable whose cores come out at the
// plugs, or loose wires twisted lightly, each in the colour it has in the drawing. One mesh for a whole cable.
import * as THREE from 'three';
import { add, size, sub, unit, type CoreLook, type Dress, type Vec } from './workbench.js';

const cross = (a: Vec, b: Vec): Vec => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
/** The corners of a flat strip. */
const SLAB: Array<[number, number]> = [[1, -1], [1, 1], [-1, 1], [-1, -1], [1, -1]];
interface Strand { from: number; to: number; across: number; high: number; color: string; stripe?: string; sides: number; closed?: boolean; slab?: boolean; at(k: number): [number, number] }

export interface CableDrawing { points: readonly Vec[]; widths: readonly Vec[]; dress: Dress; cores: readonly CoreLook[]; portsA: number; portsB: number; fine: boolean;
  /** Where the pins of the real plugs are, along the long side and across; without them a 2.54 mm grid is taken. */
  placesA?: ReadonlyArray<[number, number]>; placesB?: ReadonlyArray<[number, number]> }

/** Where a pin is on a connector: along its long side, and across. */
function pinAt(pin: number, ports: number): [number, number] {
  const rows = ports > 6 ? 2 : 1, columns = Math.ceil(ports / rows);
  return [(Math.floor(pin / rows) - (columns - 1) / 2) * 2.54, rows === 2 ? (pin % 2 ? 1.27 : -1.27) : 0];
}

export function cableGeometry(drawing: CableDrawing, grown = 0): THREE.BufferGeometry {
  const { dress, cores } = drawing, curve = new THREE.CatmullRomCurve3(drawing.points.map((p) => new THREE.Vector3(p.x, p.y, p.z))), last = (drawing.points.length - 1) * (drawing.fine ? 3 : 1);
  const centre: Vec[] = [], wide: Vec[] = [], high: Vec[] = [], along: number[] = [0];
  for (let k = 0; k <= last; k += 1) {
    const t = k / last, p = curve.getPoint(t), place = t * (drawing.points.length - 1), n = Math.min(drawing.points.length - 2, Math.floor(place)), way = curve.getTangent(t);
    centre.push({ x: p.x, y: p.y, z: p.z });
    let w = add(drawing.widths[n]!, sub(drawing.widths[n + 1]!, drawing.widths[n]!), place - n);
    w = unit(add(w, way, -(w.x * way.x + w.y * way.y + w.z * way.z)), { x: 1, y: 0, z: 0 });
    wide.push(w);
    high.push(unit(cross(way, w)));
    if (k) along.push(along[k - 1]! + size(sub(centre[k]!, centre[k - 1]!)));
  }
  const total = along[last]!, strip = Math.min(22, total * 0.16), first = along.findIndex((s) => s >= strip * 0.7), end = last - first;
  const strands: Strand[] = [], sides = drawing.fine ? 8 : 5;
  if (grown) strands.push({ from: 0, to: last, across: (dress.look === 'ribbon' || dress.look === 'ffc' ? dress.widthMm : dress.diameterMm) / 2 + grown, high: dress.diameterMm / 2 + grown, color: '#ffffff', sides: 12, closed: true, at: () => [0, 0] });
  else if (dress.look === 'ribbon') cores.forEach((core, k) => strands.push({ from: 0, to: last, across: dress.pitchMm * 0.53, high: dress.diameterMm / 2, color: k ? '#a3a8b0' : '#c81e1e', sides, closed: true, at: () => [(k - (cores.length - 1) / 2) * dress.pitchMm, 0] }));
  else if (dress.look === 'ffc') {                                   // white film, tinned conductors that show through, blue stiffeners at the ends
    const slab = { sides: 4, closed: true, slab: true }, film = Math.max(0.12, dress.diameterMm * 0.5) / 2, stiff = Math.min(8, total * 0.2), a = Math.max(1, along.findIndex((s) => s >= stiff)), b = Math.min(last - 1, last - along.slice().reverse().findIndex((s) => s <= total - stiff));
    strands.push({ ...slab, from: 0, to: last, across: dress.widthMm / 2, high: film, color: '#f1f4f7', at: () => [0, 0] });
    cores.forEach((_, k) => strands.push({ ...slab, from: 0, to: last, across: dress.pitchMm * 0.3, high: film + 0.03, color: '#aab4c0', at: () => [(k - (cores.length - 1) / 2) * dress.pitchMm, 0] }));
    for (const [from, to] of [[0, a], [b, last]] as Array<[number, number]>) strands.push({ ...slab, from, to, across: dress.widthMm / 2 + 0.02, high: Math.max(dress.diameterMm / 2, film + 0.08), color: '#2563eb', at: () => [0, 0] });
  } else {
    // the cores lie around the middle and go to their pins at both ends
    const thick = dress.look === 'round' ? dress.diameterMm * 0.72 : dress.diameterMm, coreMm = Math.min(...cores.map((core) => core.diameterMm), thick), room = Math.max(0, (thick - coreMm) / 2);
    const ease = (x: number): number => { const t = Math.max(0, Math.min(1, x)); return t * t * (3 - 2 * t); };
    cores.forEach((core, k) => {
      const out = cores.length === 1 ? 0 : room * (cores.length < 5 ? 1 : Math.sqrt((k + 0.5) / cores.length)), start = cores.length < 5 ? (2 * Math.PI * k) / cores.length : k * 2.39996;
      const pinA = drawing.placesA?.[core.pinA] || pinAt(core.pinA, drawing.portsA), pinB = drawing.placesB?.[core.pinB] || pinAt(core.pinB, drawing.portsB);
      const at = (n: number): [number, number] => {
        const turn = start + (along[n]! / 140) * 2 * Math.PI, u = out * Math.cos(turn), v = out * Math.sin(turn), a = 1 - ease(along[n]! / strip), b = 1 - ease((total - along[n]!) / strip);
        return [u * (1 - a - b) + pinA[0] * a + pinB[0] * b, v * (1 - a - b) + pinA[1] * a + pinB[1] * b];
      };
      const radius = Math.min(core.diameterMm, thick) / 2, one = { across: radius, high: radius, color: core.color, stripe: core.stripe, sides, at };
      if (dress.look === 'round') strands.push({ ...one, from: 0, to: Math.min(last, first + 1) }, { ...one, from: Math.max(0, end - 1), to: last }); else strands.push({ ...one, from: 0, to: last });
    });
    if (dress.look === 'round') strands.push({ from: first, to: end, across: dress.diameterMm / 2, high: dress.diameterMm / 2, color: dress.jacket, sides: drawing.fine ? 16 : 8, closed: true, at: () => [0, 0] });
  }
  const position: number[] = [], normal: number[] = [], color: number[] = [], index: number[] = [], paint = new THREE.Color();
  const vertex = (p: Vec, n: Vec, c: THREE.Color): void => { position.push(p.x, p.y, p.z); normal.push(n.x, n.y, n.z); color.push(c.r, c.g, c.b); };
  for (const strand of strands) {
    const base = position.length / 3, plain = paint.clone().set(strand.color), stripe = strand.stripe ? paint.clone().set(strand.stripe) : plain, ring = strand.sides + 1;
    for (let k = strand.from; k <= strand.to; k += 1) {
      const [u, v] = strand.at(k), middle = add(add(centre[k]!, wide[k]!, u), high[k]!, v);
      for (let j = 0; j < ring; j += 1) {
        const angle = (2 * Math.PI * j) / strand.sides, c = strand.slab ? SLAB[j]![0] : Math.cos(angle), s = strand.slab ? SLAB[j]![1] : Math.sin(angle);
        vertex(add(add(middle, wide[k]!, strand.across * c), high[k]!, strand.high * s), strand.slab ? unit(add(add({ x: 0, y: 0, z: 0 }, wide[k]!, c * 0.08), high[k]!, s)) : unit(add(add({ x: 0, y: 0, z: 0 }, wide[k]!, c / strand.across), high[k]!, s / strand.high)), j === 1 || j === 2 ? stripe : plain);
        if (k < strand.to && j < strand.sides) { const a = base + (k - strand.from) * ring + j, b = a + ring; index.push(a, a + 1, b, b, a + 1, b + 1); }
      }
    }
    if (strand.closed) for (const [k, way] of [[strand.from, -1], [strand.to, 1]] as Array<[number, number]>) {      // the cut ends
      const hub = position.length / 3, rim = base + (k - strand.from) * ring, [u, v] = strand.at(k), out = cross(wide[k]!, high[k]!);
      vertex(add(add(centre[k]!, wide[k]!, u), high[k]!, v), { x: out.x * way, y: out.y * way, z: out.z * way }, plain);
      for (let j = 0; j < strand.sides; j += 1) index.push(hub, rim + j + (way > 0 ? 0 : 1), rim + j + (way > 0 ? 1 : 0));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  return geometry;
}
