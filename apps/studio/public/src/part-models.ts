// 3D models of the library's parts: connector housings, board headers, crimp contacts, ferrules, wires and cables, made
// from the sizes in a part's record (`specs.model`). No picture or CAD file of a maker is used: the outline has the
// sizes of the data sheet, the details inside it (walls, latches, holes) are simplified. Pure, for the page (the 3D
// bench) and the server (pictures and GLB files).
//
// Millimetres. x runs along the row of pins, y away from the board (a plug's wires leave to +y, its mating face is at
// y = 0), z across the rows. A side-entry header opens to +z.

export type ModelForm = 'plug' | 'header' | 'header-side' | 'friction-header' | 'pin-strip' | 'idc-socket' | 'sealed-plug' | 'sealed-receptacle'
  | 'screw-plug' | 'screw-header' | 'ffc-connector' | 'contact' | 'pin-contact' | 'ferrule' | 'wire' | 'cable' | 'ribbon' | 'ffc';
export interface CoreModel { color: string; stripe?: string; diameterMm?: number }
export interface PartModel {
  form: ModelForm;
  pins?: number; rows?: number; pitchMm?: number; rowPitchMm?: number;
  /** Along the row, across the rows, and along the mating axis (a board part: above the board). */
  widthMm: number; depthMm: number; heightMm: number;
  /** From the board (or the other half's back) to the wire side of the plug when mated. */
  matedMm?: number;
  /** How far the wide flange at the wire side stands out, a side; and the latch or key on the +z side. */
  flangeMm?: number; latch?: boolean;
  pinMm?: number; tailMm?: number; smd?: boolean; color?: string; accent?: string;
  cores?: CoreModel[]; jacket?: string; shield?: boolean;
  /** Where the sizes are from: the maker's drawing, a distributor's page, or usual sizes nobody has checked. */
  sizes?: 'drawing' | 'distributor' | 'typical' | 'user';
}
const CORE = { bn: '#6b4426', bk: '#23262b', gy: '#8b939e', bu: '#1f5fbf', wh: '#f1f1ee', gn: '#2e8b57', ye: '#e6c229', pk: '#e79ab5', rd: '#c62828', vt: '#7b4fa3' } as const;
type CoreName = keyof typeof CORE;
export const CORE_CODES: Record<string, string> = { hd308: 'Mains colours (HD 308)', numbered: 'Black, numbered', din47100: 'DIN 47100', grey: 'All grey (flat cable)' };
/** The colours of a cable's cores, by the usual codes; `earth`: the last one is green and yellow. */
export function coreColors(count: number, earth: boolean, code: string): Array<CoreModel & { label?: string }> {
  const plain = (list: readonly CoreName[]): CoreModel[] => list.map((c) => ({ color: CORE[c] })), pe = { color: CORE.gn, stripe: CORE.ye, label: 'PE' };
  if (code === 'grey') return Array.from({ length: count }, (_, k) => ({ color: k ? '#a3a8b0' : '#c81e1e' }));
  if (code === 'din47100') {
    const one: CoreName[] = ['wh', 'bn', 'gn', 'ye', 'gy', 'pk', 'bu', 'rd', 'bk', 'vt'], two: Array<[CoreName, CoreName]> = [['gy', 'pk'], ['rd', 'bu'], ['wh', 'gn'], ['bn', 'gn'], ['wh', 'ye'], ['ye', 'bn'], ['wh', 'gy'], ['gy', 'bn'], ['wh', 'pk'], ['pk', 'bn'], ['wh', 'bu'], ['bn', 'bu'], ['wh', 'rd'], ['bn', 'rd'], ['wh', 'bk'], ['bn', 'bk']];
    return Array.from({ length: count }, (_, k) => (k < 10 ? { color: CORE[one[k]!] } : k < 26 ? { color: CORE[two[k - 10]![0]], stripe: CORE[two[k - 10]![1]] } : { color: CORE.gy }));
  }
  const mains: Record<number, CoreName[]> = earth ? { 3: ['bu', 'bn'], 4: ['bn', 'bk', 'gy'], 5: ['bu', 'bn', 'bk', 'gy'] } : { 1: ['bk'], 2: ['bu', 'bn'], 3: ['bn', 'bk', 'gy'], 4: ['bu', 'bn', 'bk', 'gy'], 5: ['bu', 'bn', 'bk', 'gy', 'bk'] };
  if (code !== 'numbered' && mains[count]) return [...plain(mains[count]!), ...(earth ? [pe] : [])];
  return [...Array.from({ length: count - (earth ? 1 : 0) }, (_, k) => ({ color: CORE.bk, label: String(k + 1) })), ...(earth ? [pe] : [])];
}
const FORMS: readonly string[] = ['plug', 'header', 'header-side', 'friction-header', 'pin-strip', 'idc-socket', 'sealed-plug', 'sealed-receptacle', 'screw-plug', 'screw-header', 'ffc-connector', 'contact', 'pin-contact', 'ferrule', 'wire', 'cable', 'ribbon', 'ffc'];
/** A model as given by somebody (a form, a document, a file), made safe to draw; null when its sizes make no body. */
export function cleanModel(given: unknown): PartModel | null {
  if (!given || typeof given !== 'object') return null;
  const m = given as Record<string, unknown>, size = (key: string, most: number): number | undefined => { const n = Number(m[key]); return m[key] !== null && m[key] !== '' && Number.isFinite(n) && n > 0 && n <= most ? n : undefined; };
  const color = (value: unknown): string | undefined => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined);
  const widthMm = size('widthMm', 1000), depthMm = size('depthMm', 1000), heightMm = size('heightMm', 1000);
  if (!FORMS.includes(String(m.form)) || !widthMm || !depthMm || !heightMm) return null;
  const out: PartModel = { form: m.form as ModelForm, widthMm, depthMm, heightMm, sizes: ['drawing', 'distributor', 'typical', 'user'].includes(String(m.sizes)) ? m.sizes as PartModel['sizes'] : 'user' };
  for (const key of ['pitchMm', 'rowPitchMm', 'matedMm', 'flangeMm', 'pinMm', 'tailMm'] as const) { const value = size(key, 500); if (value) out[key] = value; }
  for (const key of ['pins', 'rows'] as const) { const value = size(key, 600); if (value) out[key] = Math.max(1, Math.round(value)); }
  for (const key of ['latch', 'smd', 'shield'] as const) if (m[key] === true) out[key] = true;
  for (const key of ['color', 'accent', 'jacket'] as const) { const value = color(m[key]); if (value) out[key] = value; }
  if (Array.isArray(m.cores)) out.cores = m.cores.slice(0, 600).map((core: Record<string, unknown>) => { const stripe = color(core?.stripe), wide = Number(core?.diameterMm); return { color: color(core?.color) || '#8b939e', ...(stripe ? { stripe } : {}), ...(wide > 0 && wide < 200 ? { diameterMm: wide } : {}) }; });
  return out;
}
export interface Mesh { positions: number[]; normals: number[]; colors: number[] }
type P = [number, number, number];

const METAL = '#c9ced6', GOLD = '#d6b25e', DARK = '#1b1f26', COPPER = '#c77b45';
const rgb = (hex: string): P => { const n = parseInt(hex.slice(1), 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };

class Builder {
  public readonly mesh: Mesh = { positions: [], normals: [], colors: [] };
  public tri(a: P, b: P, c: P, color: P, na?: P, nb?: P, nc?: P): void {
    const u: P = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v: P = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: P = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], long = Math.hypot(...n);
    if (long < 1e-9) return;
    const flat: P = [n[0] / long, n[1] / long, n[2] / long];
    this.mesh.positions.push(...a, ...b, ...c);
    this.mesh.normals.push(...(na || flat), ...(nb || flat), ...(nc || flat));
    this.mesh.colors.push(...color, ...color, ...color);
  }
  /** A block between two corners. */
  public box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, hex: string): void {
    if (x1 - x0 < 1e-6 || y1 - y0 < 1e-6 || z1 - z0 < 1e-6) return;
    const c = rgb(hex), quad = (a: P, b: P, d: P, e: P): void => { this.tri(a, b, d, c); this.tri(a, d, e, c); };
    quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]); quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
    quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]); quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]); quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  }
  /** A box open towards +y: walls and a floor. */
  public tray(w: number, y0: number, y1: number, d: number, wall: number, floor: number, hex: string, slot = 0): void {
    const z = 0, sill = slot ? y0 + (y1 - y0) * 0.5 : y1;
    this.box(-w / 2, w / 2, y0, y0 + floor, z - d / 2, z + d / 2, hex);
    this.box(-w / 2, w / 2, y0 + floor, y1, z - d / 2, z - d / 2 + wall, hex);
    this.box(-w / 2, w / 2, y0 + floor, sill, z + d / 2 - wall, z + d / 2, hex);
    if (slot) { this.box(-w / 2, -slot / 2, sill, y1, z + d / 2 - wall, z + d / 2, hex); this.box(slot / 2, w / 2, sill, y1, z + d / 2 - wall, z + d / 2, hex); }      // for the latch or key
    this.box(-w / 2, -w / 2 + wall, y0 + floor, y1, z - d / 2 + wall, z + d / 2 - wall, hex);
    this.box(w / 2 - wall, w / 2, y0 + floor, y1, z - d / 2 + wall, z + d / 2 - wall, hex);
  }
  /** A round bar along an axis from `from` to `to`, with closed ends; `stripe` colours a fifth of it. */
  public rod(axis: 0 | 1 | 2, from: number, to: number, u: number, v: number, r: number, hex: string, stripe?: string, sides = 20): void {
    const c = rgb(hex), s = stripe ? rgb(stripe) : c, i = (axis + 1) % 3, j = (axis + 2) % 3;
    const at = (h: number, a: number, rr: number): P => { const p: P = [0, 0, 0]; p[axis] = h; p[i] = u + rr * Math.cos(a); p[j] = v + rr * Math.sin(a); return p; };
    const out = (a: number): P => { const p: P = [0, 0, 0]; p[i] = Math.cos(a); p[j] = Math.sin(a); return p; };
    for (let k = 0; k < sides; k += 1) {
      const a = (2 * Math.PI * k) / sides, b = (2 * Math.PI * (k + 1)) / sides, paint = k % 10 < 2 ? s : c;
      this.tri(at(from, a, r), at(from, b, r), at(to, b, r), paint, out(a), out(b), out(b));
      this.tri(at(from, a, r), at(to, b, r), at(to, a, r), paint, out(a), out(b), out(a));
      this.tri(at(to, 0, 0), at(to, a, r), at(to, b, r), c);
      this.tri(at(from, 0, 0), at(from, b, r), at(from, a, r), c);
    }
  }
}

/** Where each pin is: [x, z]. Pin 1 is at -x; with two rows the odd pins are in the +z row unless the part counts along rows. */
export function pinPlaces(model: PartModel): Array<[number, number]> {
  const pins = model.pins || 1, rows = Math.max(1, model.rows || 1), pitch = model.pitchMm || model.widthMm / Math.max(1, Math.ceil(pins / rows)), across = model.rowPitchMm ?? pitch, columns = Math.ceil(pins / rows);
  return Array.from({ length: pins }, (_, k) => [(Math.floor(k / rows) - (columns - 1) / 2) * pitch, ((rows - 1) / 2 - (k % rows)) * across]);
}

const darker = (hex: string, by: number): string => `#${rgb(hex).map((c) => Math.round(Math.max(0, Math.min(1, c * by)) * 255).toString(16).padStart(2, '0')).join('')}`;

export function buildModel(model: PartModel): Mesh {
  const b = new Builder(), w = model.widthMm, d = model.depthMm, h = model.heightMm, body = model.color || '#eceae2', shade = darker(body, 0.86);
  const places = pinPlaces(model), pitch = model.pitchMm || w / places.length, pin = model.pinMm || Math.min(0.64, pitch * 0.32), wall = Math.max(0.35, Math.min(1.2, d * 0.11)), hole = pitch * 0.62, skin = 0.02;
  const tails = (y: number, z?: number): void => {
    if (model.smd) for (const [x] of places) b.box(x - pin / 2, x + pin / 2, 0, 0.15, -d / 2 - 0.7, -d / 2, METAL);
    else if (model.tailMm) for (const [x, at] of places) b.box(x - pin / 2, x + pin / 2, -model.tailMm, y, (z ?? at) - pin / 2, (z ?? at) + pin / 2, METAL);
  };
  const openings = (y: number, size: number, fill = DARK): void => { for (const [x, z] of places) b.box(x - size / 2, x + size / 2, y - skin, y + skin, z - size / 2, z + size / 2, fill); };
  switch (model.form) {
    case 'plug': {
      const flange = Math.min(model.flangeMm || 0, w / 4), low = h * 0.72, inner = d - (model.latch ? d * 0.2 : 0), z = -(d - inner) / 2;
      b.box(-w / 2 + flange, w / 2 - flange, 0, flange ? low : h, z - inner / 2, z + inner / 2, body);
      if (flange) b.box(-w / 2, w / 2, low, h, z - inner / 2, z + inner / 2, body);
      if (model.latch) { const l = Math.min(w * 0.6, Math.max(pitch * 1.2, 5)); b.box(-l / 2, l / 2, h * 0.15, h * 0.95, d / 2 - d * 0.1, d / 2, shade); b.box(-l / 2, l / 2, h * 0.62, h * 0.8, z + inner / 2, d / 2 - d * 0.1, shade); }
      for (const [x, at] of places) {
        const zz = at + z, half = Math.min(hole, inner * 0.6 / (model.rows || 1)) / 2;
        b.box(x - half, x + half, h - skin, h + skin, zz - half, zz + half, DARK);
        b.box(x - half * 0.7, x + half * 0.7, -skin, skin, zz - half * 0.7, zz + half * 0.7, DARK);
        if ((model.rows || 1) === 1) b.box(x - half * 0.6, x + half * 0.6, h * 0.12, h * 0.42, z - inner / 2 - skin, z - inner / 2 + skin, darker(body, 0.55));     // the window of the contact's lance
      }
      break;
    }
    case 'header': {
      const floor = Math.min(h * 0.3, 2.2);
      b.tray(w, 0, h, d, wall, floor, body, w * 0.28);
      for (const [x, z] of places) b.box(x - pin / 2, x + pin / 2, floor, h * 0.88, z - pin / 2, z + pin / 2, METAL);
      tails(0);
      break;
    }
    case 'header-side': {                                               // height above the board is heightMm, depthMm how far it reaches along the board
      const floor = Math.min(d * 0.3, 2.2), m = h / 2;
      b.box(-w / 2, w / 2, 0, h, -d / 2, -d / 2 + floor, body);
      b.box(-w / 2, w / 2, 0, wall, -d / 2 + floor, d / 2, body);
      b.box(-w / 2, w / 2, h - wall, h, -d / 2 + floor, d / 2, body);
      b.box(-w / 2, -w / 2 + wall, wall, h - wall, -d / 2 + floor, d / 2, body);
      b.box(w / 2 - wall, w / 2, wall, h - wall, -d / 2 + floor, d / 2, body);
      for (const [x, z] of places) { b.box(x - pin / 2, x + pin / 2, m + z - pin / 2, m + z + pin / 2, -d / 2 + floor, d * 0.38, METAL); if (!model.smd && model.tailMm) b.box(x - pin / 2, x + pin / 2, -model.tailMm, m, -d / 2 - pin, -d / 2, METAL); }
      if (model.smd) tails(0);
      break;
    }
    case 'friction-header': {
      const base = Math.min(3.2, h * 0.3), back = Math.max(1, d * 0.17);
      b.box(-w / 2, w / 2, 0, base, -d / 2, d / 2, body);
      const tab = places.length > 6 ? [[-w / 2 + pitch * 0.5, -w / 2 + pitch * 2.5], [w / 2 - pitch * 2.5, w / 2 - pitch * 0.5]] : [[-w / 2 + pitch * 0.3, w / 2 - pitch * 0.3]];
      for (const [x0, x1] of tab as Array<[number, number]>) { b.box(x0, x1, base, h, -d / 2, -d / 2 + back, body); b.box(x0, x1, h * 0.5, h * 0.62, -d / 2 + back, -d / 2 + back * 1.5, shade); }
      for (const [x] of places) b.box(x - pin / 2, x + pin / 2, model.tailMm ? -model.tailMm : 0, h * 0.94, -pin / 2, pin / 2, METAL);
      break;
    }
    case 'pin-strip':
      for (const [x, z] of places) { b.box(x - pitch * 0.48, x + pitch * 0.48, 0, 2.54, z - d / 2, z + d / 2, body); b.box(x - pin / 2, x + pin / 2, -(model.tailMm || 3), h, z - pin / 2, z + pin / 2, GOLD); }
      break;
    case 'idc-socket': {
      const lower = h * 0.47, key = Math.min(4.5, w * 0.22);
      b.box(-w / 2, w / 2, 0, lower, -d / 2, d / 2, body);
      b.box(-key / 2, key / 2, 0, lower * 0.9, d / 2, d / 2 + 1, shade);
      b.box(-w / 2 + 0.6, w / 2 - 0.6, lower + 0.9, h * 0.72, -d / 2, d / 2, shade);                                                                               // the cover that presses the ribbon in
      for (const side of [-1, 1]) b.box(side < 0 ? -w / 2 : w / 2 - 1.6, side < 0 ? -w / 2 + 1.6 : w / 2, lower * 0.6, h, -d / 4, d / 4, body);
      b.box(-w / 2 + 1.6, w / 2 - 1.6, h * 0.86, h, -d / 2, d / 2, body);
      openings(0, hole);
      break;
    }
    case 'sealed-plug': {
      const face = model.accent || '#e07a2f';
      b.box(-w / 2, w / 2, h * 0.3, h, -d / 2, d / 2, body);
      b.box(-w / 2 + 1.6, w / 2 - 1.6, 1.5, h * 0.3, -d / 2 + 1.6, d / 2 - 1.6, body);
      b.box(-w / 2 + 1, w / 2 - 1, h * 0.2, h * 0.3, -d / 2 + 1, d / 2 - 1, '#c0392b');                                                                           // the seal
      b.box(-w / 2 + 2.6, w / 2 - 2.6, 0, 1.6, -d / 2 + 2.6, d / 2 - 2.6, face);
      b.box(-3.5, 3.5, h * 0.25, h * 0.75, d / 2, d / 2 + 2.6, shade);
      for (const [x, z] of places) { b.rod(1, -skin, skin * 2, z, x, 1.2, DARK); b.rod(1, h - skin, h + skin, z, x, 1.9, DARK); }
      break;
    }
    case 'sealed-receptacle': {
      b.tray(w, 0, h, d, 1.5, h * 0.45, body);
      b.box(-3, 3, h * 0.72, h * 0.86, d / 2, d / 2 + 2, shade);
      b.box(-w / 2 + 4, w / 2 - 4, h * 0.45, h * 0.6, -d / 2 + 4, d / 2 - 4, model.accent || '#e07a2f');
      for (const [x, z] of places) b.rod(1, h * 0.45, h * 0.85, z, x, 0.8, METAL);
      break;
    }
    case 'screw-plug':
      b.box(-w / 2, w / 2, h * 0.36, h, -d / 2, d / 2, body);
      b.box(-w / 2, w / 2, 0, h * 0.36, -d / 2, d * 0.05, body);
      for (const [x] of places) {
        b.box(x - pitch * 0.3, x + pitch * 0.3, h - skin, h + skin, -d * 0.35, d * 0.08, DARK);
        b.rod(2, d / 2 - 0.4, d / 2 + skin, x, h * 0.64, pitch * 0.33, METAL);
        b.box(x - pitch * 0.28, x + pitch * 0.28, h * 0.64 - 0.3, h * 0.64 + 0.3, d / 2 + skin, d / 2 + skin * 2, DARK);
        b.box(x - pitch * 0.22, x + pitch * 0.22, -skin, skin, -d * 0.35, -d * 0.08, DARK);
      }
      break;
    case 'screw-header':
      b.box(-w / 2, w / 2, 0, h, -d / 2, -d / 2 + 1.5, body);
      b.box(-w / 2, w / 2, 0, 1.2, -d / 2 + 1.5, d / 2, body);
      b.box(-w / 2, w / 2, h - 1.2, h, -d / 2 + 1.5, d / 2 - 2, body);
      for (let k = 0; k <= places.length; k += 1) { const x = -w / 2 + (w / places.length) * k; b.box(Math.max(-w / 2, x - 0.5), Math.min(w / 2, x + 0.5), 1.2, h - 1.2, -d / 2 + 1.5, d / 2 - 1, body); }
      for (const [x] of places) { b.box(x - 0.5, x + 0.5, h * 0.5 - 0.5, h * 0.5 + 0.5, -d / 2 + 1.5, d * 0.35, METAL); b.box(x - 0.5, x + 0.5, -(model.tailMm || 3.5), 0, -d / 2 + 2, -d / 2 + 3, METAL); }
      break;
    case 'ffc-connector':
      b.box(-w / 2, w / 2, 0, h, -d / 2, d / 2 - 1.4, body);
      b.box(-w / 2 + 1.2, w / 2 - 1.2, h * 0.35, h, d / 2 - 1.4, d / 2, model.accent || '#26292f');                                                                 // the flap that holds the cable
      b.box(-w / 2 + 1.6, w / 2 - 1.6, h * 0.12, h * 0.34, d / 2 - 1.42, d / 2 - 1.38, DARK);
      for (const [x] of places) b.box(x - pitch * 0.2, x + pitch * 0.2, 0, 0.15, -d / 2 - 0.8, -d / 2, METAL);
      for (const side of [-1, 1]) b.box(side < 0 ? -w / 2 - 0.4 : w / 2, side < 0 ? -w / 2 : w / 2 + 0.4, 0, h * 0.3, -d * 0.1, d * 0.3, METAL);
      break;
    case 'contact':                                                      // lies along y: the box that takes the pin, then the two crimps
      for (const [z0, z1] of [[-d / 2, -d / 2 + 0.15], [d / 2 - 0.15, d / 2]] as Array<[number, number]>) b.box(-w / 2, w / 2, 0, h * 0.4, z0, z1, METAL);
      for (const side of [-1, 1]) {
        const x0 = side < 0 ? -w / 2 : w / 2 - 0.15;
        b.box(x0, x0 + 0.15, 0, h * 0.4, -d / 2, d / 2, METAL);
        b.box(x0, x0 + 0.15, h * 0.5, h * 0.7, -d / 2, d * 0.2, METAL);
        b.box(x0, x0 + 0.15, h * 0.8, h, -d / 2, d / 2, METAL);
      }
      b.box(-w / 2, w / 2, h * 0.4, h, -d / 2, -d / 2 + 0.15, METAL);
      break;
    case 'pin-contact':
      b.rod(1, 0, h * 0.5, 0, 0, w * 0.3, METAL); b.rod(1, h * 0.5, h * 0.58, 0, 0, w / 2, METAL); b.rod(1, h * 0.58, h, 0, 0, w * 0.42, darker(METAL, 0.9));
      break;
    case 'ferrule':
      b.rod(1, 0, h * 0.62, 0, 0, w * 0.27, METAL); b.rod(1, h * 0.62, h, 0, 0, w / 2, body); b.rod(1, h - skin, h + skin, 0, 0, w * 0.36, DARK);
      break;
    case 'wire': {
      const core = model.cores?.[0];
      b.rod(1, h * 0.22, h, 0, 0, w / 2, core?.color || body, core?.stripe);
      for (let k = 0; k < 7; k += 1) { const a = (k * Math.PI) / 3, r = k === 6 ? 0 : w * 0.19; b.rod(1, 0, h * 0.24, r * Math.cos(a), r * Math.sin(a), w * 0.095, COPPER, undefined, 8); }
      break;
    }
    case 'cable': {
      const cores = model.cores || [], ring = cores.length === 1 ? 0 : w * 0.24, jacket = model.jacket || '#5b626d';
      b.rod(1, h * 0.55, h, 0, 0, w / 2, jacket, undefined, 32);
      if (model.shield) b.rod(1, h * 0.42, h * 0.56, 0, 0, w * 0.44, '#aeb4bd', '#8d949f', 30);
      cores.forEach((core, k) => {
        const a = (2 * Math.PI * k) / cores.length + 0.4, r = Math.min((core.diameterMm || w * 0.3) / 2, cores.length > 1 ? ring * Math.sin(Math.PI / cores.length) * 1.02 : w * 0.4), z = ring * Math.cos(a), x = ring * Math.sin(a);
        b.rod(1, h * 0.12, h * 0.56, z, x, r, core.color, core.stripe); b.rod(1, 0, h * 0.13, z, x, r * 0.5, COPPER, undefined, 10);
      });
      if (model.shield) b.rod(1, h * 0.05, h * 0.5, 0, 0, w * 0.06, METAL, undefined, 8);
      break;
    }
    case 'ribbon':
      (model.cores || []).forEach((core, k, all) => { const x = (k - (all.length - 1) / 2) * pitch; b.rod(1, h * 0.12, h, 0, x, Math.max(d / 2, pitch * 0.36), core.color, undefined, 12); b.box(x - pitch / 2, x + pitch / 2, h * 0.12, h, -d * 0.2, d * 0.2, core.color); b.rod(1, 0, h * 0.13, 0, x, d * 0.2, METAL, undefined, 8); });
      break;
    case 'ffc': {
      const film = d * 0.3;
      b.box(-w / 2, w / 2, h * 0.1, h * 0.9, -film / 2, film / 2, '#f4f6f8');
      for (const [y0, y1] of [[0, h * 0.14], [h * 0.86, h]] as Array<[number, number]>) b.box(-w / 2, w / 2, y0, y1, -d / 2, 0, model.accent || '#2563eb');
      for (const [x] of places) { b.box(x - pitch * 0.3, x + pitch * 0.3, h * 0.1, h * 0.9, film / 2, film / 2 + 0.01, '#cdd4dc'); for (const y of [0, h * 0.93]) b.box(x - pitch * 0.3, x + pitch * 0.3, y, y + h * 0.07, 0, 0.05, METAL); }
      break;
    }
  }
  return b.mesh;
}

/** Long thin parts lie down in their pictures. */
export const lies = (model: PartModel): boolean => ['contact', 'pin-contact', 'ferrule', 'wire', 'cable'].includes(model.form);

/** Turns and moves a mesh: `map` gives a point's new place; it must be a rotation and a shift. */
export function moved(mesh: Mesh, map: (p: P, direction: boolean) => P): Mesh {
  const run = (list: number[], direction: boolean): number[] => { const out: number[] = []; for (let k = 0; k < list.length; k += 3) out.push(...map([list[k]!, list[k + 1]!, list[k + 2]!], direction)); return out; };
  return { positions: run(mesh.positions, false), normals: run(mesh.normals, true), colors: mesh.colors };
}
export function joined(...meshes: Mesh[]): Mesh {
  const out: Mesh = { positions: [], normals: [], colors: [] };
  for (const mesh of meshes) for (const key of ['positions', 'normals', 'colors'] as const) for (const value of mesh[key]) out[key].push(value);
  return out;
}

/** The two halves of a connector: `apart` = 0 mated, else that many millimetres drawn apart. */
export function matedPair(plug: PartModel, header: PartModel, apart = 0): Mesh {
  const up = buildModel(plug), low = buildModel(header);
  if (header.form === 'header-side' || header.form === 'screw-header' || header.form === 'ffc-connector') {        // the plug comes along the board
    const reach = (header.matedMm ?? header.depthMm + plug.heightMm * 0.4) - plug.heightMm - header.depthMm / 2 + apart, middle = Math.max(plug.depthMm / 2, header.heightMm / 2);
    return joined(low, moved(up, ([x, y, z], direction) => (direction ? [-x, z, y] : [-x, middle + z, y + reach])));
  }
  const lift = Math.max(0.3, (header.matedMm ?? plug.matedMm ?? header.heightMm + plug.heightMm * 0.35) - plug.heightMm) + apart;
  return joined(low, moved(up, ([x, y, z], direction) => (direction ? [x, y, z] : [x, y + lift, z])));
}

export function boundsOf(mesh: Mesh): { min: P; max: P } {
  const min: P = [Infinity, Infinity, Infinity], max: P = [-Infinity, -Infinity, -Infinity];
  mesh.positions.forEach((value, k) => { const a = k % 3; if (value < min[a]!) min[a] = value; if (value > max[a]!) max[a] = value; });
  return { min, max };
}

/** The model as a GLB file (glTF 2.0, metres). */
export function toGlb(mesh: Mesh, name: string): Uint8Array {
  const count = mesh.positions.length / 3, linear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4), { min, max } = boundsOf(mesh);
  const data = new Float32Array(count * 9);
  data.set(mesh.positions.map((v) => v / 1000), 0); data.set(mesh.normals, count * 3); data.set(mesh.colors.map(linear), count * 6);
  const low = new Float32Array(min.map((v) => v / 1000)), high = new Float32Array(max.map((v) => v / 1000));
  const gltf = {
    asset: { version: '2.0', generator: 'RouteCore' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, material: 0 }] }], materials: [{ pbrMetallicRoughness: { metallicFactor: 0.05, roughnessFactor: 0.6 } }],
    buffers: [{ byteLength: data.byteLength }], bufferViews: [0, 1, 2].map((k) => ({ buffer: 0, byteOffset: k * count * 12, byteLength: count * 12, target: 34962 })),
    accessors: [0, 1, 2].map((k) => ({ bufferView: k, componentType: 5126, count, type: 'VEC3', ...(k ? {} : { min: [...low], max: [...high] }) })),
  };
  let text = JSON.stringify(gltf);
  const bytes = new TextEncoder().encode(text).length;
  text += ' '.repeat((4 - (bytes % 4)) % 4);
  const json = new TextEncoder().encode(text), out = new Uint8Array(28 + json.length + data.byteLength), view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, out.length, true);
  view.setUint32(12, json.length, true); view.setUint32(16, 0x4e4f534a, true); out.set(json, 20);
  view.setUint32(20 + json.length, data.byteLength, true); view.setUint32(24 + json.length, 0x004e4942, true); out.set(new Uint8Array(data.buffer), 28 + json.length);
  return out;
}
