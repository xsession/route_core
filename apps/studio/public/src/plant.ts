/**
 * What a control cabinet's drawing set needs over several sheets: structured device tags (=plant +location -device),
 * devices drawn in parts with cross-references, interruption points, terminal strips, PLC cards, the lists made of
 * them, numbering and checks. Used by the studio and by the server, so nothing here touches the page.
 */
import type { ComponentNode, EditorDocument, WireEdge, WireEndpoint } from '../vendor/editor-core/index.js';
import { computeCabling, sizeText, type CablingConfig } from './cabling.js';

/** device: the main function. part: a contact or other part of a device drawn elsewhere. link: an interruption point. */
export type Role = 'device' | 'part' | 'terminal' | 'plc' | 'link';
export const ROLES: ReadonlyArray<[Role, string]> = [['device', 'Device'], ['part', 'Part of a device drawn elsewhere'], ['terminal', 'Terminal strip'], ['plc', 'PLC card'], ['link', 'Interruption point']];
export type Contact = '' | 'NO' | 'NC' | 'CO';
export interface PlantData { plant?: string; location?: string; role?: Role; contact?: Contact; /** Terminals bridged to each other, by name. */ jumpers?: string[][] }
export interface SheetData { plant?: string; location?: string; description?: string }
export interface Sheet { id: string; name: string; document: EditorDocument }

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '');
export const natural = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

export function plantOf(component: Readonly<ComponentNode>): PlantData & { role: Role } {
  const given = (component.metadata?.electrical && typeof component.metadata.electrical === 'object' ? component.metadata.electrical : {}) as PlantData;
  const role = ROLES.some(([id]) => id === given.role) ? given.role! : 'device';
  return {
    plant: text(given.plant), location: text(given.location), role,
    contact: (['NO', 'NC', 'CO'] as Contact[]).includes(given.contact as Contact) ? given.contact : '',
    jumpers: Array.isArray(given.jumpers) ? given.jumpers.filter(Array.isArray).map((group) => group.map(text).filter(Boolean)).filter((group) => group.length > 1) : [],
  };
}
export function sheetOf(document: Readonly<EditorDocument>): Required<SheetData> {
  const given = (document.metadata?.sheet && typeof document.metadata.sheet === 'object' ? document.metadata.sheet : {}) as SheetData;
  return { plant: text(given.plant), location: text(given.location), description: text(given.description) };
}
/** "=A1+C2-K3:13" in its pieces; a piece that is not there is empty. "K3" is a device. */
export function parseTag(tag: string): { plant: string; location: string; device: string; pin: string } | null {
  const found = /^\s*(?:=([^+\-:=\s]+))?\s*(?:\+([^+\-:=\s]+))?\s*(?:-?([^+:=\s]+))?\s*(?::(\S+))?\s*$/.exec(tag);
  if (!found || !tag.trim()) return null;
  return { plant: found[1] || '', location: found[2] || '', device: found[3] || '', pin: found[4] || '' };
}
export const deviceName = (component: Readonly<ComponentNode>): string => component.designator.trim().replace(/^-+/, '') || component.id;
const joined = (plant: string, location: string, device: string): string => `${plant ? `=${plant}` : ''}${location ? `+${location}` : ''}-${device}`;
/** The device's whole name. What it does not say itself comes from its sheet. */
export function tagOf(component: Readonly<ComponentNode>, document: Readonly<EditorDocument>): string {
  const own = plantOf(component), sheet = sheetOf(document);
  return joined(own.plant || sheet.plant, own.location || sheet.location, deviceName(component));
}

const ADDRESS = /^%?([IQEA])([BWD]?)(\d+)(?:\.([0-7]))?$/i;
/** I0.0, %QW4, E1.7 … as one spelling (E and A are the German I and Q); null for anything else. */
export function plcAddress(value: string): { text: string; input: boolean; bit: number; bits: number } | null {
  const found = ADDRESS.exec(value.trim());
  if (!found) return null;
  const letter = found[1]!.toUpperCase(), size = (found[2] || '').toUpperCase();
  if (!size !== (found[4] !== undefined)) return null;              // a bit needs its dot, a byte or word has none
  const input = letter === 'I' || letter === 'E';
  const byte = Number(found[3]);
  return { text: `${input ? 'I' : 'Q'}${size}${byte}${found[4] === undefined ? '' : `.${found[4]}`}`, input, bit: byte * 8 + Number(found[4] || 0), bits: { '': 1, B: 8, W: 16, D: 32 }[size]! };
}

export interface Place { sheet: number; pageId: string; componentId: string }
export interface Pin { key: string; tag: string; device: string; label: string; function: string; detail: string; role: Role; place: Place }
export interface Potential { id: string; name: string; pins: Pin[]; wires: Array<{ sheet: number; wire: WireEdge }>; links: Set<string>; signals: string[] }
export interface Device { tag: string; name: string; role: Role; main: Place | null; component: ComponentNode; parts: Array<Place & { component: ComponentNode }>; mains: number }
export interface Finding { level: 'error' | 'warning'; rule: string; text: string; at?: Target }
export interface Target { pageId: string; componentId?: string; wireId?: string; /** The pins there. */ pins?: string }

export class PlantModel {
  public readonly devices = new Map<string, Device>();
  public readonly links = new Map<string, Array<Place & { component: ComponentNode }>>();
  public readonly potentials: Potential[] = [];
  private readonly parent = new Map<string, string>();
  private readonly pins = new Map<string, Pin>();
  private readonly byKey = new Map<string, Potential>();
  /** For a component drawn twice as a main function: its own pins, not the namesake's. */
  private readonly apart = new Set<string>();

  public constructor(public readonly sheets: readonly Sheet[]) {
    sheets.forEach((sheet, index) => {
      for (const id of sheet.document.componentOrder) {
        const component = sheet.document.components[id];
        if (!component) continue;
        const { role } = plantOf(component);
        const place = { sheet: index, pageId: sheet.id, componentId: id };
        if (role === 'link') {
          const name = deviceName(component);
          this.links.set(name, [...(this.links.get(name) || []), { ...place, component }]);
          continue;
        }
        const tag = tagOf(component, sheet.document);
        const device = this.devices.get(tag) || { tag, name: deviceName(component), role, main: null, component, parts: [], mains: 0 };
        this.devices.set(tag, device);
        if (role === 'part') { device.parts.push({ ...place, component }); continue; }
        if (device.main && (role === 'terminal' || role === 'plc') && device.role === role) device.parts.push({ ...place, component });
        else if (device.main) { device.mains += 1; this.apart.add(`${sheet.id} ${id}`); device.parts.push({ ...place, component }); }
        else { device.main = place; device.component = component; device.role = role; device.mains = 1; }
      }
    });
    sheets.forEach((sheet, index) => {
      for (const id of sheet.document.componentOrder) {
        const component = sheet.document.components[id];
        if (!component) continue;
        const data = plantOf(component);
        for (const port of component.ports) {
          const key = this.keyOf(index, { kind: 'port', componentId: id, portId: port.id } as WireEndpoint);
          if (!key) continue;
          this.add(key);
          if (data.role !== 'link' && !this.pins.has(key)) this.pins.set(key, { key, tag: tagOf(component, sheet.document), device: deviceName(component), label: port.label || port.id, function: port.function || '', detail: port.detail || '', role: data.role, place: { sheet: index, pageId: sheet.id, componentId: id } });
        }
        if (data.role === 'terminal') for (const group of data.jumpers!) for (const other of group.slice(1)) this.union(`${tagOf(component, sheet.document)}:${group[0]}`, `${tagOf(component, sheet.document)}:${other}`);
      }
      for (const id of sheet.document.wireOrder) {
        const wire = sheet.document.wires[id];
        if (!wire) continue;
        const a = this.keyOf(index, wire.source), b = this.keyOf(index, wire.target), own = `wire ${sheet.id} ${id}`;
        this.add(own);
        if (a) this.union(own, a);
        if (b) this.union(own, b);
      }
    });
    const groups = new Map<string, Potential>();
    const group = (key: string): Potential => {
      const root = this.find(key);
      let found = groups.get(root);
      if (!found) { found = { id: '', name: '', pins: [], wires: [], links: new Set(), signals: [] }; groups.set(root, found); this.potentials.push(found); }
      this.byKey.set(root, found);
      return found;
    };
    sheets.forEach((sheet, index) => {
      for (const id of sheet.document.wireOrder) if (sheet.document.wires[id]) group(`wire ${sheet.id} ${id}`).wires.push({ sheet: index, wire: sheet.document.wires[id] as WireEdge });
    });
    for (const [key, pin] of this.pins) if (groups.has(this.find(key))) group(key).pins.push(pin);
    for (const name of this.links.keys()) if (this.parent.has(`~${name}`) && groups.has(this.find(`~${name}`))) group(`~${name}`).links.add(name);
    this.potentials.forEach((potential, index) => {
      potential.signals = [...new Set(potential.wires.map(({ wire }) => text(wire.signal)).filter(Boolean))].sort(natural);
      potential.id = String(index + 1);
      potential.name = [...potential.links].sort(natural)[0] || potential.signals[0] || '';
    });
  }

  private add(key: string): string { if (!this.parent.has(key)) this.parent.set(key, key); return key; }
  private find(key: string): string {
    let root = this.add(key);
    while (this.parent.get(root) !== root) root = this.parent.get(root)!;
    for (let walk = key; walk !== root;) { const next = this.parent.get(walk)!; this.parent.set(walk, root); walk = next; }
    return root;
  }
  private union(a: string, b: string): void { this.parent.set(this.find(a), this.find(b)); }

  /** One name for a pin wherever it is drawn; null for a loose end. */
  public keyOf(sheet: number, end: WireEndpoint): string | null {
    const { id: page, document } = this.sheets[sheet]!;
    if (end.kind === 'off-page') return `~${text((end as { reference?: string }).reference)}`;
    if (end.kind === 'junction') return `junction ${page} ${(end as { junctionId?: string }).junctionId}`;
    if (end.kind !== 'port') return null;
    const component = document.components[end.componentId];
    const port = component?.ports.find((item) => item.id === end.portId);
    if (!component || !port) return null;
    const { role } = plantOf(component);
    if (role === 'link') return `~${deviceName(component)}`;
    const label = port.label || port.id;
    // two pins that merely share a label are two pins; the two sides of a terminal are one
    const twice = role !== 'terminal' && component.ports.some((item) => item.id !== port.id && (item.label || item.id) === label);
    return `${tagOf(component, document)}${this.apart.has(`${page} ${end.componentId}`) ? ` ${end.componentId}` : ''}:${label}${twice ? `#${port.id}` : ''}`;
  }
  public pinAt(sheet: number, end: WireEndpoint): Pin | null { const key = this.keyOf(sheet, end); return (key && this.pins.get(key)) || null; }
  public potentialOf(sheet: number, end: WireEndpoint): Potential | null { const key = this.keyOf(sheet, end); return key ? this.byKey.get(this.find(key)) || null : null; }
  public potentialOfWire(sheet: number, wireId: string): Potential | null { return this.byKey.get(this.find(`wire ${this.sheets[sheet]!.id} ${wireId}`)) || null; }

  /** "-K1:13", or what the loose end or interruption point is. */
  public endText(sheet: number, end: WireEndpoint): string {
    const pin = this.pinAt(sheet, end);
    if (pin) return `${pin.tag}:${pin.label}`;
    const key = this.keyOf(sheet, end);
    if (key?.startsWith('~')) return `→ ${key.slice(1)}`;
    return key ? 'junction' : 'loose end';
  }

  /** What to write under each part of a sheet: where its other parts or partners are. */
  public notes(pageId: string): Map<string, { text: string; to: Target[] }> {
    const notes = new Map<string, { text: string; to: Target[] }>();
    const at = (place: Place & { component?: ComponentNode }): Target => ({ pageId: place.pageId, componentId: place.componentId, ...(place.component ? { pins: place.component.ports.map((port) => port.label).slice(0, 4).join('-') } : {}) });
    for (const places of this.links.values()) {
      for (const place of places) {
        if (place.pageId !== pageId) continue;
        const others = places.filter((other) => other !== place);
        notes.set(place.componentId, { text: others.length ? `→ ${[...new Set(others.map((other) => `/${other.sheet + 1}`))].join(' ')}` : '→ no partner', to: others.map(({ pageId: page, componentId }) => ({ pageId: page, componentId })) });
      }
    }
    for (const device of this.devices.values()) {
      if (!device.parts.length || device.mains > 1) continue;
      const pinsOf = (component: ComponentNode): string => component.ports.map((port) => port.label).join('-');
      if (device.main?.pageId === pageId) {
        notes.set(device.main.componentId, { text: device.parts.map((part) => (device.role === 'device' ? `${plantOf(part.component).contact || ''} ${pinsOf(part.component)} /${part.sheet + 1}`.trim() : `/${part.sheet + 1}`)).join(' · '), to: device.parts.map(at) });
      }
      for (const part of device.parts) if (part.pageId === pageId) notes.set(part.componentId, { text: device.main ? `/${device.main.sheet + 1}` : 'no main function', to: device.main ? [at(device.main)] : [] });
    }
    return notes;
  }
}

export interface ReportRow { cells: Array<string | number>; at?: Target; level?: 'error' | 'warning' }
export interface Report { id: string; title: string; about: string; columns: string[]; rows: ReportRow[] }

const contactText: Record<Contact, string> = { '': '', NO: 'normally open', NC: 'normally closed', CO: 'changeover' };
export const cableTag = (wire: Readonly<WireEdge>): string => text(wire.metadata?.cableTag);
const coreOf = (wire: Readonly<WireEdge>): string => text(wire.metadata?.cableCoreLabel);

export function plantReports(model: PlantModel, cabling: CablingConfig): Report[] {
  const { sheets } = model;
  const where = (place: { sheet: number }): string => `/${place.sheet + 1}`;
  const sizes = sheets.map((sheet) => new Map(computeCabling(sheet.document, cabling).conductors.map((entry) => [entry.wireId, entry])));
  // the length of a line on a control drawing says nothing about the wire: only an entered length counts there
  const cut = (sheet: number, id: string): number => { const entry = sizes[sheet]!.get(id); return !entry || (entry.lengthFrom !== 'entered' && isPlantSheet(sheets[sheet]!.document)) ? 0 : entry.cutLengthMm; };
  const wires = sheets.flatMap((sheet, index) => sheet.document.wireOrder.map((id) => ({ sheet: index, wire: sheet.document.wires[id] as WireEdge })).filter((item) => item.wire));
  const devices = [...model.devices.values()].sort((a, b) => natural(a.tag, b.tag));

  const connections: ReportRow[] = wires.map(({ sheet, wire }) => ({
    cells: [wire.label || '', model.endText(sheet, wire.source), model.endText(sheet, wire.target), model.potentialOfWire(sheet, wire.id)?.name || '', cableTag(wire), coreOf(wire), sizeText(sizes[sheet]!.get(wire.id)?.sizeMm2), cut(sheet, wire.id) || '', where({ sheet })],
    at: { pageId: sheets[sheet]!.id, wireId: wire.id },
  }));

  // a terminal: what is on its inner side (left or top) and on its outer side (right or bottom)
  const terminals: ReportRow[] = [];
  for (const device of devices.filter((item) => item.role === 'terminal')) {
    const lines = new Map<string, { inner: string[]; outer: string[]; innerCable: string[]; outerCable: string[]; at: Target; sheets: Set<string>; function: string }>();
    const jumpers: string[][] = [];
    for (const place of [...(device.main ? [{ ...device.main, component: device.component }] : []), ...device.parts]) {
      jumpers.push(...plantOf(place.component).jumpers!);
      for (const port of place.component.ports) {
        const label = port.label || port.id;
        const line = lines.get(label) || { inner: [], outer: [], innerCable: [], outerCable: [], at: { pageId: place.pageId, componentId: place.componentId }, sheets: new Set<string>(), function: '' };
        lines.set(label, line);
        line.sheets.add(where(place));
        line.function ||= port.function || '';
        const inside = port.side === 'west' || port.side === 'north';
        const document = sheets[place.sheet]!.document;
        for (const id of document.wireOrder) {
          const wire = document.wires[id];
          if (!wire) continue;
          for (const [here, there] of [[wire.source, wire.target], [wire.target, wire.source]] as const) {
            if (here.kind !== 'port' || here.componentId !== place.componentId || here.portId !== port.id) continue;
            (inside ? line.inner : line.outer).push(model.endText(place.sheet, there));
            const cable = [cableTag(wire), coreOf(wire)].filter(Boolean).join(':');
            if (cable) (inside ? line.innerCable : line.outerCable).push(cable);
          }
        }
      }
    }
    for (const [label, line] of [...lines].sort(([a], [b]) => natural(a, b))) terminals.push({
      cells: [device.tag, label, line.function, line.innerCable.join(', '), line.inner.join(', '), jumpers.filter((group) => group.includes(label)).flat().filter((other) => other !== label).sort(natural).join(', '), line.outer.join(', '), line.outerCable.join(', '), [...line.sheets].join(' ')], at: line.at,
    });
  }

  const byCable = new Map<string, Array<{ sheet: number; wire: WireEdge }>>();
  for (const item of wires) if (cableTag(item.wire)) byCable.set(cableTag(item.wire), [...(byCable.get(cableTag(item.wire)) || []), item]);
  const cables: ReportRow[] = [], cores: ReportRow[] = [];
  for (const [tag, list] of [...byCable].sort(([a], [b]) => natural(a, b))) {
    const sideOf = (key: 'source' | 'target'): string => [...new Set(list.map(({ sheet, wire }) => model.pinAt(sheet, wire[key])?.tag || model.endText(sheet, wire[key])))].sort(natural).join(', ');
    const first = list[0]!;
    const types = [...new Set(list.map(({ wire }) => text(wire.metadata?.cableName)).filter(Boolean))].join(', ');
    const at = { pageId: sheets[first.sheet]!.id, wireId: first.wire.id };
    cables.push({ cells: [tag, types, text(first.wire.metadata?.cablePartNumber), sideOf('source'), sideOf('target'), list.length, Math.max(0, ...list.map(({ wire }) => Number(wire.metadata?.cableCores) || 0)) || '', sizeText(sizes[first.sheet]!.get(first.wire.id)?.sizeMm2), Math.max(...list.map(({ sheet, wire }) => cut(sheet, wire.id))) || '', [...new Set(list.map(where))].join(' ')], at });
    for (const { sheet, wire } of [...list].sort((a, b) => natural(coreOf(a.wire), coreOf(b.wire)))) cores.push({ cells: [tag, coreOf(wire), wire.label || '', model.endText(sheet, wire.source), model.endText(sheet, wire.target), model.potentialOfWire(sheet, wire.id)?.name || '', where({ sheet })], at: { pageId: sheets[sheet]!.id, wireId: wire.id } });
  }

  const plc: Array<ReportRow & { order: number }> = [];
  for (const device of devices.filter((item) => item.role === 'plc')) {
    for (const place of [...(device.main ? [{ ...device.main, component: device.component }] : []), ...device.parts]) for (const port of place.component.ports) {
      const address = plcAddress(port.function || '');
      if (!address) continue;
      const potential = model.potentialOf(place.sheet, { kind: 'port', componentId: place.componentId, portId: port.id } as WireEndpoint);
      // through the terminals to what is really switched or measured
      const field = (potential?.pins || []).filter((pin) => pin.role !== 'terminal' && pin.tag !== device.tag).map((pin) => `${pin.tag}:${pin.label}`);
      const through = (potential?.pins || []).filter((pin) => pin.role === 'terminal').map((pin) => `${pin.tag}:${pin.label}`);
      plc.push({ order: (address.input ? 0 : 1e9) + address.bit, cells: [address.text, device.tag, port.label, port.detail || '', potential?.name || '', field.sort(natural).join(', '), through.sort(natural).join(', '), where(place)], at: { pageId: place.pageId, componentId: place.componentId } });
    }
  }
  plc.sort((a, b) => a.order - b.order);

  const crosses: ReportRow[] = [];
  for (const device of devices) for (const part of device.role === 'device' && device.mains < 2 ? device.parts : []) crosses.push({ cells: [device.tag, device.main ? where(device.main) : '—', part.component.ports.map((port) => port.label).join('-'), contactText[plantOf(part.component).contact!] || part.component.labels.subtitle || '', where(part)], at: { pageId: part.pageId, componentId: part.componentId } });
  for (const [name, places] of [...model.links].sort(([a], [b]) => natural(a, b))) for (const place of places) crosses.push({ cells: [`→ ${name}`, where(place), '', 'interruption point', places.filter((other) => other !== place).map(where).join(' ') || '—'], at: { pageId: place.pageId, componentId: place.componentId } });

  const potentials: ReportRow[] = model.potentials.map((item) => ({ cells: [item.name || `(${item.id})`, [...new Set(item.wires.map(({ wire }) => wire.label || '').filter(Boolean))].sort(natural).join(', '), item.wires.length, item.pins.map((pin) => `${pin.tag}:${pin.label}`).sort(natural).join(', '), [...new Set(item.wires.map(where))].join(' ')], at: { pageId: sheets[item.wires[0]!.sheet]!.id, wireId: item.wires[0]!.wire.id } }));
  potentials.sort((a, b) => natural(String(a.cells[0]), String(b.cells[0])));

  const parts = new Map<string, { cells: string[]; tags: string[]; at?: Target }>();
  for (const device of devices) {
    const { labels } = device.component, key = `${labels.manufacturer || ''}|${labels.partNumber || ''}`;
    if (!labels.partNumber) continue;
    const entry = parts.get(key) || { cells: [labels.partNumber, labels.manufacturer || '', labels.description || labels.subtitle || ''], tags: [], at: device.main ? { pageId: device.main.pageId, componentId: device.main.componentId } : undefined };
    entry.tags.push(device.tag);
    parts.set(key, entry);
  }

  return [
    { id: 'contents', title: 'Table of contents', about: 'The sheets, in their order.', columns: ['Sheet', 'Name', 'Plant', 'Location', 'Description', 'Devices', 'Connections'], rows: sheets.map((sheet, index) => { const data = sheetOf(sheet.document); return { cells: [index + 1, sheet.name, data.plant, data.location, data.description, sheet.document.componentOrder.length, sheet.document.wireOrder.length], at: { pageId: sheet.id } }; }) },
    { id: 'devices', title: 'Device list', about: 'Every device once, with all places it is drawn at.', columns: ['Device', 'What it is', 'Part number', 'Manufacturer', 'Description', 'Drawn at'], rows: devices.map((device) => ({ cells: [device.tag, ROLES.find(([id]) => id === device.role)![1], device.component.labels.partNumber || '', device.component.labels.manufacturer || '', device.component.labels.description || device.component.labels.subtitle || '', [...new Set([...(device.main ? [device.main] : []), ...device.parts].map(where))].join(' ')], at: { pageId: (device.main || device.parts[0]!).pageId, componentId: (device.main || device.parts[0]!).componentId } })) },
    { id: 'parts', title: 'Parts list', about: 'Devices of the same part number counted over all sheets.', columns: ['Part number', 'Manufacturer', 'Description', 'Quantity', 'Devices'], rows: [...parts.values()].sort((a, b) => natural(a.cells[0]!, b.cells[0]!)).map((entry) => ({ cells: [...entry.cells, entry.tags.length, entry.tags.join(', ')], at: entry.at })) },
    { id: 'connections', title: 'Connection list', about: 'Every wire of every sheet.', columns: ['Number', 'From', 'To', 'Potential', 'Cable', 'Core', 'Size', 'Cut length mm', 'Sheet'], rows: connections },
    { id: 'potentials', title: 'Potentials', about: 'What is joined, over all sheets, terminals, bridges and interruption points.', columns: ['Potential', 'Numbers', 'Wires', 'Pins', 'Sheets'], rows: potentials },
    { id: 'terminals', title: 'Terminal diagram', about: 'Per terminal: its inner side (left or top) and its outer side (right or bottom).', columns: ['Strip', 'Terminal', 'Function', 'Inner cable', 'Inner target', 'Bridged to', 'Outer target', 'Outer cable', 'Sheet'], rows: terminals },
    { id: 'cables', title: 'Cable overview', about: 'One line per cable tag.', columns: ['Cable', 'Type', 'Part number', 'From', 'To', 'Cores used', 'Cores', 'Size', 'Cut length mm', 'Sheets'], rows: cables },
    { id: 'cores', title: 'Cable diagram', about: 'One line per core.', columns: ['Cable', 'Core', 'Number', 'From', 'To', 'Potential', 'Sheet'], rows: cores },
    { id: 'plc', title: 'PLC inputs and outputs', about: 'By address. The field device is found through the terminals.', columns: ['Address', 'Card', 'Pin', 'Function text', 'Symbol', 'Field device', 'Over terminals', 'Sheet'], rows: plc.map(({ order: _order, ...row }) => row) },
    { id: 'cross', title: 'Cross-references', about: 'Contacts to their coils, interruption points to their partners.', columns: ['Device', 'Main at', 'Pins', 'Kind', 'Drawn at'], rows: crosses },
    { id: 'checks', title: 'Checks', about: 'What does not add up over the sheets.', columns: ['Level', 'Check', 'Finding'], rows: plantFindings(model, byCable).map((finding) => ({ cells: [finding.level, finding.rule, finding.text], at: finding.at, level: finding.level })) },
  ];
}

function plantFindings(model: PlantModel, byCable: Map<string, Array<{ sheet: number; wire: WireEdge }>>): Finding[] {
  const found: Finding[] = [];
  const at = (place?: { pageId: string; componentId: string } | null): Target | undefined => (place ? { pageId: place.pageId, componentId: place.componentId } : undefined);
  const addresses = new Map<string, { text: string; from: number; to: number; at: Target; who: string }>();
  for (const device of model.devices.values()) {
    if (device.mains > 1) found.push({ level: 'error', rule: 'Tag used twice', text: `${device.tag} is the main function of ${device.mains} devices. Rename one, or make it a part of the other.`, at: at(device.parts[device.parts.length - 1]) });
    if (!device.main) found.push({ level: 'error', rule: 'No main function', text: `${device.tag} is drawn only in parts; its coil or main part is on no sheet.`, at: at(device.parts[0]) });
    if (device.role === 'device' && device.mains === 1) {
      const used = new Map<string, string>();
      for (const part of device.parts) for (const port of part.component.ports) {
        if (used.has(port.label) && used.get(port.label) !== part.componentId) found.push({ level: 'error', rule: 'Contact drawn twice', text: `${device.tag}:${port.label} is drawn in two places.`, at: at(part) });
        used.set(port.label, part.componentId);
      }
    }
    if (device.role === 'plc') for (const place of [...(device.main ? [{ ...device.main, component: device.component }] : []), ...device.parts]) for (const port of place.component.ports) {
      const address = plcAddress(port.function || '');
      if (!address) continue;
      const who = `${device.tag}:${port.label}`;
      for (const other of addresses.values()) if (other.text[0] === address.text[0] && other.who !== who && address.bit < other.to && other.from < address.bit + address.bits) found.push({ level: 'error', rule: 'PLC address used twice', text: `${address.text} of ${who} overlaps ${other.text} of ${other.who}.`, at: at(place) });
      addresses.set(who, { text: address.text, from: address.bit, to: address.bit + address.bits, at: at(place)!, who });
    }
  }
  for (const [name, places] of model.links) if (places.length < 2) found.push({ level: 'warning', rule: 'Interruption point alone', text: `→ ${name} has no partner on another sheet.`, at: at(places[0]) });
  for (const potential of model.potentials) {
    const names = [...new Set([...potential.links, ...potential.signals])];
    if (names.length > 1) found.push({ level: 'error', rule: 'Potentials joined', text: `${names.sort(natural).join(' and ')} are connected to each other.`, at: { pageId: model.sheets[potential.wires[0]!.sheet]!.id, wireId: potential.wires[0]!.wire.id } });
  }
  model.sheets.forEach((sheet, index) => {
    for (const id of sheet.document.wireOrder) {
      const wire = sheet.document.wires[id];
      if (wire && (!model.keyOf(index, wire.source) || !model.keyOf(index, wire.target))) found.push({ level: 'warning', rule: 'Loose end', text: `Wire ${wire.label || id} on sheet ${index + 1} ends nowhere.`, at: { pageId: sheet.id, wireId: id } });
    }
  });
  for (const [tag, list] of byCable) {
    const used = new Map<string, WireEdge>();
    for (const { sheet, wire } of list) {
      const core = coreOf(wire), place = { pageId: model.sheets[sheet]!.id, wireId: wire.id };
      if (!core) found.push({ level: 'warning', rule: 'Core not chosen', text: `Wire ${wire.label || wire.id} is in cable ${tag} but has no core.`, at: place });
      else if (used.has(core)) found.push({ level: 'error', rule: 'Core used twice', text: `Core ${core} of cable ${tag} carries two wires.`, at: place });
      used.set(core, wire);
    }
    if (new Set(list.map(({ wire }) => text(wire.metadata?.cableName))).size > 1) found.push({ level: 'error', rule: 'Cable of two types', text: `Cable ${tag} has wires of different cable types.`, at: { pageId: model.sheets[list[0]!.sheet]!.id, wireId: list[0]!.wire.id } });
  }
  return found.sort((a, b) => Number(a.level === 'warning') - Number(b.level === 'warning') || natural(a.rule, b.rule));
}

export interface NumberOptions { what: 'wires' | 'devices'; start?: number; step?: number; /** Leave numbers that are there. */ onlyEmpty?: boolean; /** A potential with a name keeps it as its number. */ useNames?: boolean }
export interface Renumbered { pageId: string; kind: 'wire' | 'component'; id: string; from: string; to: string }

/** New numbers over all sheets: wires by potential, or devices per letter in sheet order. Changes nothing itself. */
export function renumber(model: PlantModel, options: NumberOptions): Renumbered[] {
  const step = Math.max(1, Math.round(Number(options.step) || 1));
  const start = Number.isFinite(Number(options.start)) && options.start !== undefined ? Math.max(0, Math.round(Number(options.start))) : 1;
  const changes: Renumbered[] = [];
  if (options.what === 'wires') {
    const taken = new Set<string>();
    if (options.onlyEmpty) for (const item of model.potentials) for (const { wire } of item.wires) if (wire.label) taken.add(wire.label);
    let number = start;
    for (const item of model.potentials) {
      const present = options.onlyEmpty ? item.wires.map(({ wire }) => wire.label || '').find(Boolean) : '';
      let name = present || (options.useNames !== false ? item.name : '');
      if (!name) { while (taken.has(String(number))) number += step; name = String(number); number += step; }
      for (const { sheet, wire } of item.wires) if ((wire.label || '') !== name && !(options.onlyEmpty && wire.label)) changes.push({ pageId: model.sheets[sheet]!.id, kind: 'wire', id: wire.id, from: wire.label || '', to: name });
    }
    return changes;
  }
  // per plant and location, as the same number may exist in two places
  const next = new Map<string, number>();
  const ordered = [...model.devices.values()].filter((device) => device.main && device.mains === 1 && device.role !== 'terminal' && /^[A-Za-z]+\d*$/.test(device.name)).sort((a, b) => a.main!.sheet - b.main!.sheet || Math.round(a.component.position.x / 80) - Math.round(b.component.position.x / 80) || a.component.position.y - b.component.position.y);
  const moving = new Set(ordered.map((device) => device.tag));
  for (const device of ordered) {
    const letters = device.name.replace(/\d+$/, ''), before = device.tag.slice(0, device.tag.length - device.name.length);
    let number = next.get(before + letters) ?? start;
    while (model.devices.has(`${before}${letters}${number}`) && !moving.has(`${before}${letters}${number}`)) number += step;
    next.set(before + letters, number + step);
    const name = `${letters}${number}`;
    if (name === device.name) continue;
    for (const place of [device.main!, ...device.parts]) changes.push({ pageId: place.pageId, kind: 'component', id: place.componentId, from: device.name, to: name });
  }
  return changes;
}

/** Whether a sheet is drawn with device tags, terminals or contacts; a plain harness drawing is not. */
export const isPlantSheet = (document: Readonly<EditorDocument>): boolean => document.componentOrder.some((id) => document.components[id]?.metadata?.electrical !== undefined);
/** A wire's number and cable core, on the middle of its longest straight piece. */
export function wireText(wire: Readonly<WireEdge>): { text: string; x: number; y: number; upright: boolean } | null {
  const cable = [cableTag(wire), coreOf(wire)].filter(Boolean).join(':');
  const words = [wire.label || '', cable].filter(Boolean).join('  ');
  const points = wire.route?.points || [];
  let best = -1, found: { text: string; x: number; y: number; upright: boolean } | null = null;
  if (words && !wire.hidden) for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1]!, b = points[index]!, length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length > best + 0.5) { best = length; found = { text: words, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, upright: Math.abs(b.y - a.y) > Math.abs(b.x - a.x) }; }
  }
  return found;
}
