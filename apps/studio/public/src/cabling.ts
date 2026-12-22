// What a conductor can carry, how long it is cut, and how thick its bundle gets. Pure functions over an editor
// document, used by the studio's page and (compiled) by the server's rules and exports, so both say the same.
//
// The current limit is a heat balance, not a table of a standard: the copper loss of a stranded conductor at its
// highest insulation temperature against the heat its surface gives to still air, then reduced for the number of
// loaded conductors in the bundle. It is an engineering estimate for choosing a size; where a standard applies
// (IEC 60204-1, ISO 6722, UL 508A, AS50881 …) its tables decide.
import type { EditorDocument, WireEdge, WireEndpoint } from '../vendor/editor-core/index.js';

export interface CablingConfig {
  /** Millimetres of real wire for one unit of the drawing; used only where no length is entered. */
  mmPerUnit: number;
  /** Added to every conductor, in percent of its length and in millimetres for both ends together. */
  slackPercent: number;
  endAllowanceMm: number;
  ambientC: number;
  insulationC: number;
  maximumDropPercent: number;
  setLengthStepMm: number;
}
export const CABLING_DEFAULTS: Readonly<CablingConfig> = Object.freeze({
  mmPerUnit: 1, slackPercent: 0, endAllowanceMm: 0, ambientC: 40, insulationC: 70, maximumDropPercent: 3, setLengthStepMm: 10,
});

export interface ConductorResult {
  wireId: string;
  sizeMm2: number | null;
  lengthMm: number;
  lengthFrom: 'entered' | 'drawing' | 'none';
  cutLengthMm: number;
  currentA: number | null;
  voltageV: number | null;
  fuseA: number | null;
  bundle: string;
  loadedInBundle: number;
  capacityA: number | null;
  loadPercent: number | null;
  /** Along this conductor and back through an equal one. */
  dropV: number | null;
  dropPercent: number | null;
  outerDiameterMm: number | null;
}
export interface BundleResult { name: string; wireIds: string[]; outerDiameterMm: number | null; unknownSizes: number; minimumBendRadiusMm: number | null }

const COPPER_20C = 0.017241;                 // ohm mm2 / m
const COPPER_COEFFICIENT = 0.00393;
/** Metric sizes on the market, in mm2. */
export const METRIC_SIZES = [0.05, 0.08, 0.14, 0.25, 0.34, 0.5, 0.75, 1, 1.5, 2.5, 4, 6, 10, 16, 25, 35, 50, 70, 95, 120];

export const awgToMm2 = (awg: number): number => (Math.PI / 4) * (0.127 * 92 ** ((36 - awg) / 39)) ** 2;
export const mm2ToAwg = (mm2: number): number => 36 - 39 * Math.log(Math.sqrt((4 * mm2) / Math.PI) / 0.127) / Math.log(92);

/** "0.5", "0,5 mm2", "AWG 20", "20 awg", "4/0 AWG" → mm2; null when it is not a size. */
export function parseSize(text: string): number | null {
  const value = String(text ?? '').trim().toLowerCase().replace(',', '.');
  const aught = /^(?:awg\s*)?([1-4])\/0(?:\s*awg)?$/.exec(value);
  if (aught) return awgToMm2(1 - Number(aught[1]));
  const awg = /^(?:awg\s*#?(\d{1,2})|#?(\d{1,2})\s*awg)$/.exec(value);
  if (awg) return awgToMm2(Number(awg[1] ?? awg[2]));
  const metric = /^(\d*\.?\d+)\s*(?:mm2|mm²|mm\^2|q)?$/.exec(value);
  const number = metric ? Number(metric[1]) : NaN;
  return number > 0 && number <= 1000 ? number : null;
}
export function sizeText(mm2: number | null | undefined): string {
  if (!mm2) return '';
  const awg = mm2ToAwg(mm2);
  const whole = Math.round(awg);
  if (Math.abs(awg - whole) < 0.02 && !METRIC_SIZES.includes(mm2)) return whole >= 0 ? `AWG ${whole}` : `${1 - whole}/0 AWG`;
  return `${Number(mm2.toPrecision(3))} mm²`;
}

export const resistancePerMetre = (mm2: number, celsius: number): number => (COPPER_20C / mm2) * (1 + COPPER_COEFFICIENT * (celsius - 20));
/** Over a stranded conductor (its circle is 13 % wider than solid copper) with a usual PVC wall. */
export function insulatedDiameter(mm2: number): number {
  const wall = mm2 <= 0.35 ? 0.4 : mm2 <= 1 ? 0.5 : mm2 <= 6 ? 0.7 : 1;
  return 1.13 * Math.sqrt((4 * mm2) / Math.PI) + 2 * wall;
}
/** Grouping of loaded conductors, touching, in one bundle. */
export function groupingFactor(loaded: number): number {
  const steps: Array<[number, number]> = [[1, 1], [2, 0.8], [3, 0.7], [4, 0.65], [5, 0.6], [6, 0.57], [7, 0.54], [8, 0.52], [9, 0.5], [12, 0.45], [16, 0.41], [20, 0.38]];
  for (const [count, factor] of steps) if (loaded <= count) return factor;
  return Math.min(0.38, 0.38 * Math.sqrt(20 / loaded));
}
export function currentCapacity(mm2: number, loaded: number, config: Pick<CablingConfig, 'ambientC' | 'insulationC'>): number {
  const rise = config.insulationC - config.ambientC;
  if (!(rise > 0)) return 0;
  const diameter = insulatedDiameter(mm2);
  const film = 15 * (3 / diameter) ** 0.3;                 // W/(m2 K), convection and radiation of a thin cylinder
  const heat = film * Math.PI * (diameter / 1000) * rise;  // W per metre
  return Math.sqrt(heat / resistancePerMetre(mm2, config.insulationC)) * groupingFactor(Math.max(1, loaded));
}

const positive = (value: unknown): number | null => (value !== '' && value !== null && value !== undefined && Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : null);
export function conductorSize(wire: Readonly<WireEdge>): number | null {
  const meta = wire.metadata || {};
  const awg = meta.gaugeAwg;
  return positive(meta.sizeMm2) ?? (awg !== undefined && awg !== null && awg !== '' && Number.isFinite(Number(awg)) ? awgToMm2(Number(awg)) : null);
}
function drawnLength(wire: Readonly<WireEdge>): number {
  const points = wire.route?.points || [];
  let length = 0;
  for (let index = 1; index < points.length; index += 1) length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
  return length;
}
const endName = (document: Readonly<EditorDocument>, end: WireEndpoint): string => (end?.kind === 'port' ? document.components[end.componentId]?.designator || end.componentId : end?.kind || 'free');
/** The bundle entered for the conductor, or the run between its two components. */
export function bundleOf(document: Readonly<EditorDocument>, wire: Readonly<WireEdge>): string {
  const given = String(wire.metadata?.bundle ?? '').trim();
  return given || [endName(document, wire.source), endName(document, wire.target)].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(' – ');
}

export function cablingConfig(value: unknown): CablingConfig {
  const given = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const pick = (key: keyof CablingConfig, minimum: number, maximum: number): number => {
    const number = given[key] === '' || given[key] === null || given[key] === undefined ? NaN : Number(given[key]);
    return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : CABLING_DEFAULTS[key];
  };
  return {
    mmPerUnit: pick('mmPerUnit', 0.0001, 10000), slackPercent: pick('slackPercent', 0, 100), endAllowanceMm: pick('endAllowanceMm', 0, 10000),
    ambientC: pick('ambientC', -60, 250), insulationC: pick('insulationC', 0, 300), maximumDropPercent: pick('maximumDropPercent', 0.1, 100),
    setLengthStepMm: pick('setLengthStepMm', 0.1, 1000),
  };
}

export function cutLength(lengthMm: number, config: CablingConfig): number {
  if (!(lengthMm > 0)) return 0;
  const wanted = lengthMm * (1 + config.slackPercent / 100) + config.endAllowanceMm;
  return Number((Math.ceil(wanted / config.setLengthStepMm - 1e-9) * config.setLengthStepMm).toFixed(3));
}

export function computeCabling(document: Readonly<EditorDocument>, config: CablingConfig): { conductors: ConductorResult[]; bundles: BundleResult[] } {
  const wires = document.wireOrder.map((id) => document.wires[id]).filter(Boolean);
  const groups = new Map<string, WireEdge[]>();
  for (const wire of wires) {
    const name = bundleOf(document, wire);
    const list = groups.get(name);
    if (list) list.push(wire); else groups.set(name, [wire]);
  }
  const loaded = new Map([...groups].map(([name, list]) => [name, list.filter((wire) => positive(wire.metadata?.currentA)).length]));
  const conductors = wires.map((wire): ConductorResult => {
    const meta = wire.metadata || {};
    const sizeMm2 = conductorSize(wire);
    const entered = positive(meta.lengthMm);
    const drawn = drawnLength(wire) * config.mmPerUnit;
    const lengthMm = entered ?? drawn;
    const cutLengthMm = cutLength(lengthMm, config);
    const currentA = positive(meta.currentA);
    const voltageV = positive(meta.voltageV);
    const bundle = bundleOf(document, wire);
    const loadedInBundle = Math.max(1, loaded.get(bundle) || 0);
    const insulationC = positive(meta.insulationC) ?? config.insulationC;
    const capacityA = sizeMm2 ? currentCapacity(sizeMm2, loadedInBundle, { ambientC: config.ambientC, insulationC }) : null;
    const dropV = sizeMm2 && currentA && cutLengthMm ? 2 * currentA * resistancePerMetre(sizeMm2, insulationC) * cutLengthMm / 1000 : null;
    return {
      wireId: wire.id, sizeMm2, lengthMm, lengthFrom: entered ? 'entered' : drawn > 0 ? 'drawing' : 'none', cutLengthMm, currentA, voltageV,
      fuseA: positive(meta.fuseA), bundle, loadedInBundle, capacityA,
      loadPercent: capacityA && currentA ? (currentA / capacityA) * 100 : null,
      dropV, dropPercent: dropV !== null && voltageV ? (dropV / voltageV) * 100 : null,
      outerDiameterMm: sizeMm2 ? insulatedDiameter(sizeMm2) : null,
    };
  });
  const bundles = [...groups].map(([name, list]): BundleResult => {
    const sizes = list.map(conductorSize);
    const known = sizes.filter((size): size is number => Boolean(size)).map(insulatedDiameter);
    const outer = known.length === list.length ? (known.length === 1 ? known[0] : 1.2 * Math.sqrt(known.reduce((sum, d) => sum + d * d, 0))) : null;
    return { name, wireIds: list.map((wire) => wire.id), outerDiameterMm: outer, unknownSizes: list.length - known.length, minimumBendRadiusMm: outer === null ? null : outer * 4 };
  });
  return { conductors, bundles };
}

/** The thinnest size on the market that carries the current and keeps the drop, or null when none does. */
export function suggestSize(result: ConductorResult, config: CablingConfig): number | null {
  const needed = Math.max(result.currentA || 0, result.fuseA || 0);
  if (!needed) return null;
  return METRIC_SIZES.find((size) => {
    if (currentCapacity(size, result.loadedInBundle, config) < needed) return false;
    if (!result.voltageV || !result.currentA) return true;
    return 2 * result.currentA * resistancePerMetre(size, config.insulationC) * result.cutLengthMm / 1000 <= result.voltageV * config.maximumDropPercent / 100;
  }) ?? null;
}
