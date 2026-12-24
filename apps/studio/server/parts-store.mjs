// The parts store and the bill of materials, in the application database (database/application.sql: part,
// bom_assembly, bom_line).
//
// A part is a real, orderable thing: manufacturer and MPN, description, package or footprint, supplier and datasheet,
// and for connectors what it mates with and which crimp contacts it takes. The catalogue (catalogue.mjs) fills the
// store at every start; other tools add their own parts with PUT /api/parts or with a BOM (source "embeddyn" for the
// embeddyn Lab), and the harness projects add theirs from their components and wires.
//
// A BOM is per assembly (a name, such as the embeddyn project's): lines of (origin, ref, part, quantity, unit). Each
// origin is replaced as a whole when its tool sends it again, so the Lab's lines and the harness's lines of one
// assembly live side by side. Lines and parts carry links (`{label, app, ...}`) back to where they come from:
// app "embeddyn" (ws, node, board, display, project) or app "routecore" (project, select).
import { CABLING_DEFAULTS, computeCabling } from '../public/js/cabling.js';
import { catalogueParts, CATALOGUE_SOURCE } from './catalogue.mjs';
import { createId, nowIso } from './util.mjs';

const KINDS = new Set(['connector', 'contact', 'terminal', 'wire', 'cable', 'accessory', 'board', 'mcu', 'fpga', 'ic', 'module',
  'display', 'sensor', 'actuator', 'passive', 'mechanical', 'other']);
const json = (value, fallback) => {
  try { return value ? JSON.parse(value) : fallback; } catch { return fallback; }
};

function rowToPart(row) {
  if (!row) return null;
  return {
    id: row.id, kind: row.kind, manufacturer: row.manufacturer, mpn: row.mpn, name: row.name, description: row.description,
    package: row.package, unit: row.unit, supplier: row.supplier, supplierPn: row.supplier_pn, datasheet: row.datasheet,
    url: row.url, source: row.source, checked: row.checked, specs: json(row.specs_json, {}), mates: json(row.mates_json, []),
    contacts: json(row.contacts_json, []), links: json(row.links_json, []), modifiedAt: row.modified_at,
  };
}

const text = (value, max = 400) => String(value ?? '').slice(0, max);

/** One part as given by a caller, checked and completed. */
export function normalizePart(input, source = 'user') {
  if (!input || typeof input !== 'object') throw new Error('A part must be an object.');
  const mpn = text(input.mpn || input.partNumber, 120).trim();
  const manufacturer = text(input.manufacturer, 120).trim();
  const id = text(input.id, 200).trim() || `${source}:${manufacturer || 'any'}:${mpn || input.name || createId('part')}`.toLowerCase();
  const kind = KINDS.has(input.kind) ? input.kind : 'other';
  return {
    id, kind, manufacturer, mpn, name: text(input.name || mpn, 200), description: text(input.description, 1000),
    package: text(input.package || input.footprint, 200), unit: text(input.unit || 'each', 20), supplier: text(input.supplier, 120),
    supplierPn: text(input.supplierPn, 120), datasheet: text(input.datasheet, 1000), url: text(input.url, 1000),
    source: text(input.source || source, 60), checked: text(input.checked, 40),
    specs: input.specs && typeof input.specs === 'object' ? input.specs : {},
    mates: Array.isArray(input.mates) ? input.mates.map(String) : [],
    contacts: Array.isArray(input.contacts) ? input.contacts.map(String) : [],
    links: Array.isArray(input.links) ? input.links.filter((l) => l && typeof l === 'object') : [],
  };
}

export class PartsStore {
  constructor(database) {
    this.database = database;
  }

  /** Put the catalogue in the store (again): its rows follow the catalogue of this version. */
  seedCatalogue() {
    const parts = catalogueParts();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const keep = new Set(parts.map((p) => p.id));
      for (const part of parts) this.#upsert(normalizePart(part, CATALOGUE_SOURCE));
      const stale = this.database.prepare('SELECT id FROM part WHERE source = ?').all(CATALOGUE_SOURCE).filter((r) => !keep.has(r.id));
      const unused = this.database.prepare('SELECT 1 FROM bom_line WHERE part_id = ? LIMIT 1');
      for (const row of stale) {
        if (!unused.get(row.id)) this.database.prepare('DELETE FROM part WHERE id = ?').run(row.id);
      }
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    return parts.length;
  }

  #upsert(part) {
    this.database.prepare(`
      INSERT INTO part(id, kind, manufacturer, mpn, name, description, package, unit, supplier, supplier_pn, datasheet, url,
        source, checked, specs_json, mates_json, contacts_json, links_json, modified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, manufacturer = excluded.manufacturer, mpn = excluded.mpn,
        name = excluded.name, description = excluded.description, package = excluded.package, unit = excluded.unit,
        supplier = CASE WHEN excluded.supplier = '' THEN part.supplier ELSE excluded.supplier END,
        supplier_pn = CASE WHEN excluded.supplier_pn = '' THEN part.supplier_pn ELSE excluded.supplier_pn END,
        datasheet = excluded.datasheet, url = excluded.url, source = excluded.source, checked = excluded.checked,
        specs_json = excluded.specs_json, mates_json = excluded.mates_json, contacts_json = excluded.contacts_json,
        links_json = excluded.links_json, modified_at = excluded.modified_at
    `).run(part.id, part.kind, part.manufacturer, part.mpn, part.name, part.description, part.package, part.unit, part.supplier,
      part.supplierPn, part.datasheet, part.url, part.source, part.checked, JSON.stringify(part.specs), JSON.stringify(part.mates),
      JSON.stringify(part.contacts), JSON.stringify(part.links), nowIso());
    return part.id;
  }

  /** Add or change parts. Returns them as stored. */
  saveParts(list, source = 'user') {
    const items = (Array.isArray(list) ? list : [list]).map((p) => normalizePart(p, source));
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const part of items) this.#upsert(part);
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    return items.map((p) => this.getPart(p.id));
  }

  deletePart(id) {
    if (this.database.prepare('SELECT 1 FROM bom_line WHERE part_id = ? LIMIT 1').get(id)) throw new Error('The part is used in a BOM.');
    return this.database.prepare('DELETE FROM part WHERE id = ?').run(id).changes > 0;
  }

  /**
   * Search: every word must be found in the MPN, name, manufacturer, description, package or specifications.
   * `kind` and `family` narrow it; `mates` lists the parts that mate with that MPN; `pins` keeps one pin count.
   */
  searchParts({ q = '', kind = '', family = '', mates = '', pins = '', source = '', limit = 200 } = {}) {
    const where = [];
    const args = [];
    for (const word of String(q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8)) {
      if (/^\d+$/.test(word)) {                           // a number: a pin count, a gauge or a core count
        where.push(`(json_extract(specs_json, '$.pins') = ? OR json_extract(specs_json, '$.awg') = ? OR json_extract(specs_json, '$.cores') = ? OR lower(mpn) = ?)`);
        args.push(Number(word), Number(word), Number(word), word);
        continue;
      }
      where.push(`(lower(mpn) LIKE ? OR lower(name) LIKE ? OR lower(manufacturer) LIKE ? OR lower(description) LIKE ? OR lower(package) LIKE ? OR lower(coalesce(json_extract(specs_json, '$.family'), '')) LIKE ?)`);
      args.push(...Array(6).fill(`%${word}%`));
    }
    if (kind) {
      const kinds = String(kind).split(',').filter(Boolean);
      where.push(`kind IN (${kinds.map(() => '?').join(',')})`);
      args.push(...kinds);
    }
    if (family) { where.push(`(json_extract(specs_json, '$.familyId') = ? OR json_extract(specs_json, '$.family') = ?)`); args.push(family, family); }
    if (pins) { where.push(`json_extract(specs_json, '$.pins') = ?`); args.push(Number(pins)); }
    if (source) { where.push('source = ?'); args.push(source); }
    if (mates) {
      where.push(`EXISTS (SELECT 1 FROM json_each(part.mates_json) WHERE json_each.value = ?)`);
      args.push(String(mates));
    }
    const max = Math.max(1, Math.min(2000, Number(limit) || 200));
    const rows = this.database.prepare(`SELECT * FROM part ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY kind, manufacturer, json_extract(specs_json, '$.family'), json_extract(specs_json, '$.pins'),
        json_extract(specs_json, '$.mount') = 'cable' DESC, mpn LIMIT ${max}`).all(...args);
    return rows.map(rowToPart);
  }

  /** A part by id, or by MPN (the catalogue's first). With `detail`: what mates with it, its contacts, where it is used. */
  getPart(idOrMpn, { detail = false } = {}) {
    const row = this.database.prepare('SELECT * FROM part WHERE id = ?').get(idOrMpn)
      || this.database.prepare(`SELECT * FROM part WHERE mpn = ? ORDER BY source = '${CATALOGUE_SOURCE}' DESC LIMIT 1`).get(idOrMpn);
    const part = rowToPart(row);
    if (!part || !detail) return part;
    const byMpn = (mpn) => rowToPart(this.database.prepare(`SELECT * FROM part WHERE mpn = ? ORDER BY source = '${CATALOGUE_SOURCE}' DESC LIMIT 1`).get(mpn));
    const matedBy = this.searchParts({ mates: part.mpn, limit: 50 });
    const mates = [...part.mates.map(byMpn).filter(Boolean), ...matedBy].filter((p, i, all) => all.findIndex((x) => x.id === p.id) === i);
    const usedIn = this.database.prepare(`SELECT l.assembly, l.origin, l.ref, l.quantity, l.unit, a.title FROM bom_line l
      JOIN bom_assembly a ON a.name = l.assembly WHERE l.part_id = ? ORDER BY l.assembly, l.ref`).all(part.id);
    return { ...part, mateParts: mates, contactParts: part.contacts.map(byMpn).filter(Boolean), usedIn };
  }

  /**
   * Replace one origin's lines of an assembly. A line names a part by `partId`, or by `mpn` (and `manufacturer`) of a
   * part in the store, or carries the `part` itself (stored; also the fallback when the MPN is not in the store).
   */
  setBom(assembly, origin, { title = '', links = null, lines = [], parts = [] } = {}) {
    const name = text(assembly, 200).trim();
    if (!name) throw new Error('An assembly name is required.');
    const from = text(origin || 'user', 60);
    const now = nowIso();
    this.database.exec('BEGIN IMMEDIATE');
    try {
      for (const part of parts) this.#upsert(normalizePart(part, from));
      this.database.prepare(`INSERT INTO bom_assembly(name, title, links_json, modified_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(name) DO UPDATE SET title = CASE WHEN excluded.title = '' THEN bom_assembly.title ELSE excluded.title END,
          links_json = CASE WHEN excluded.links_json = '[]' THEN bom_assembly.links_json ELSE excluded.links_json END,
          modified_at = excluded.modified_at`)
        .run(name, text(title, 200), JSON.stringify(Array.isArray(links) ? links : []), now);
      this.database.prepare('DELETE FROM bom_line WHERE assembly = ? AND origin = ?').run(name, from);
      const insert = this.database.prepare(`INSERT INTO bom_line(id, assembly, origin, ref, part_id, quantity, unit, notes, links_json, modified_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(assembly, origin, ref, part_id) DO UPDATE SET quantity = bom_line.quantity + excluded.quantity`);
      for (const line of lines) {
        let partId = line.partId;
        // a line may name a part of the store by MPN (the catalogue's connectors), else it brings its own
        const known = !partId && line.mpn ? this.getPart(String(line.mpn)) : null;
        if (known && (!line.manufacturer || !known.manufacturer || known.manufacturer === line.manufacturer)) partId = known.id;
        if (!partId && line.part) partId = this.#upsert(normalizePart(line.part, from));
        if (!partId || !this.database.prepare('SELECT 1 FROM part WHERE id = ?').get(partId)) throw new Error(`BOM line ${line.ref || '?'}: no part ${partId || ''}`);
        const quantity = Number(line.quantity ?? 1);
        insert.run(createId('bomline'), name, from, text(line.ref || partId, 200), partId, Number.isFinite(quantity) && quantity >= 0 ? quantity : 1,
          text(line.unit || 'each', 20), text(line.notes, 400), JSON.stringify(Array.isArray(line.links) ? line.links : []), now);
      }
      this.database.exec('COMMIT');
    } catch (error) {
      this.database.exec('ROLLBACK');
      throw error;
    }
    return this.getBom(name);
  }

  listAssemblies() {
    return this.database.prepare(`SELECT a.name, a.title, a.modified_at, a.links_json, count(l.id) AS lines,
        group_concat(DISTINCT l.origin) AS origins
      FROM bom_assembly a LEFT JOIN bom_line l ON l.assembly = a.name GROUP BY a.name ORDER BY a.modified_at DESC`).all()
      .map((r) => ({ name: r.name, title: r.title, modifiedAt: r.modified_at, lines: r.lines, origins: (r.origins || '').split(',').filter(Boolean), links: json(r.links_json, []) }));
  }

  deleteAssembly(name) {
    return this.database.prepare('DELETE FROM bom_assembly WHERE name = ?').run(name).changes > 0;
  }

  /**
   * An assembly's BOM: its lines (with their parts), and the lines grouped by part (one row per orderable thing,
   * quantities added up, references listed) as a buyer reads it.
   */
  getBom(assembly, { q = '' } = {}) {
    const head = this.database.prepare('SELECT * FROM bom_assembly WHERE name = ?').get(assembly);
    if (!head) return { assembly, title: '', links: [], lines: [], rows: [] };
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean);
    const lines = this.database.prepare('SELECT * FROM bom_line WHERE assembly = ? ORDER BY origin, ref').all(assembly).map((row) => ({
      id: row.id, origin: row.origin, ref: row.ref, partId: row.part_id, quantity: row.quantity, unit: row.unit, notes: row.notes,
      links: json(row.links_json, []), part: this.getPart(row.part_id),
    })).filter((line) => !words.length || words.every((w) => [line.ref, line.origin, line.notes, line.part?.mpn, line.part?.name,
      line.part?.manufacturer, line.part?.description, line.part?.package, line.part?.kind].join(' ').toLowerCase().includes(w)));
    const groups = new Map();
    for (const line of lines) {
      const key = `${line.partId}|${line.unit}`;
      const group = groups.get(key) || { partId: line.partId, part: line.part, quantity: 0, unit: line.unit, refs: [], origins: [], links: [] };
      group.quantity += line.quantity;
      group.refs.push(line.ref);
      if (!group.origins.includes(line.origin)) group.origins.push(line.origin);
      for (const link of line.links) if (!group.links.some((l) => JSON.stringify(l) === JSON.stringify(link))) group.links.push(link);
      groups.set(key, group);
    }
    const order = ['board', 'mcu', 'fpga', 'ic', 'module', 'display', 'sensor', 'actuator', 'passive', 'connector', 'contact', 'terminal', 'accessory', 'wire', 'cable', 'mechanical', 'other'];
    const rows = [...groups.values()].map((g) => ({ ...g, quantity: Math.round(g.quantity * 1000) / 1000 }))
      .sort((a, b) => order.indexOf(a.part?.kind) - order.indexOf(b.part?.kind) || String(a.part?.mpn).localeCompare(String(b.part?.mpn)))
      .map((row, index) => ({ item: index + 1, ...row }));
    return { assembly, title: head.title, links: json(head.links_json, []), modifiedAt: head.modified_at, lines, rows };
  }

  /** The grouped BOM as CSV (RFC 4180, CRLF), one row per part. */
  bomCsv(assembly) {
    const bom = this.getBom(assembly);
    const header = ['Item', 'Quantity', 'Unit', 'References', 'Kind', 'Manufacturer', 'MPN', 'Name', 'Description', 'Package',
      'Supplier', 'Supplier PN', 'Datasheet', 'Origin', 'Source', 'Checked'];
    const cell = (value) => {
      const s = String(value ?? '');
      return /[",\r\n]/.test(s) || /^[=+\-@]/.test(s) ? `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"` : s;
    };
    const rows = bom.rows.map((r) => [r.item, r.quantity, r.unit, r.refs.join(' '), r.part?.kind, r.part?.manufacturer, r.part?.mpn, r.part?.name,
      r.part?.description, r.part?.package, r.part?.supplier, r.part?.supplierPn, r.part?.datasheet, r.origins.join(' '), r.part?.source, r.part?.checked]);
    return [header, ...rows].map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
  }
}

/**
 * The BOM lines of a harness: a line per component that has a part number, the crimp contacts of its wired pins
 * (from the catalogue), and the wire by length, added up per wire part. The parts not in the store are added (source
 * "harness"). `project` names the .routecore file for the links back.
 */
export function harnessBomLines(document, store, { project = '', cabling = undefined } = {}) {
  const lines = [];
  const parts = [];
  const partFor = (manufacturer, mpn, description, kind) => {
    const found = store.getPart(mpn);
    if (found && (!manufacturer || !found.manufacturer || found.manufacturer === manufacturer)) return found.id;
    const part = normalizePart({ kind, manufacturer, mpn, description }, 'harness');
    parts.push(part);
    return part.id;
  };
  // the length that is cut, as in the cut list; without settings the entered or drawn length itself
  const cut = new Map(computeCabling(document, cabling || { ...CABLING_DEFAULTS, setLengthStepMm: 1 }).conductors.map((entry) => [entry.wireId, entry.cutLengthMm]));
  const wiredPins = new Map();
  for (const wireId of document.wireOrder || []) {
    const wire = document.wires[wireId];
    for (const end of [wire?.source, wire?.target]) {
      if (end?.kind === 'port') wiredPins.set(end.componentId, (wiredPins.get(end.componentId) || new Set()).add(end.portId));
    }
  }
  const linkTo = (kind, id) => ({ label: 'Harness', app: 'routecore', project, select: { kind, id } });
  for (const id of document.componentOrder || []) {
    const component = document.components[id];
    const mpn = component?.labels?.partNumber;
    const meta = component?.metadata || {};
    if (meta.bom === false) continue;                       // e.g. the board itself: it is in the BOM of its own origin
    const links = [linkTo('component', id), ...(Array.isArray(meta.links) ? meta.links : [])];
    if (mpn) {
      lines.push({ ref: component.designator || id, partId: partFor(component.labels.manufacturer || '', mpn, component.labels.description || component.labels.title || '', 'connector'),
        quantity: 1, unit: 'each', links });
      const catalogue = store.getPart(mpn);
      const contact = meta.contact || catalogue?.contacts?.[0];
      const count = wiredPins.get(id)?.size || 0;
      if (contact && count) {
        lines.push({ ref: `${component.designator || id}:contacts`, partId: partFor('', contact, 'crimp contact', 'contact'), quantity: count, unit: 'each', links });
      }
      for (const accessory of catalogue?.specs?.accessories || []) {
        lines.push({ ref: `${component.designator || id}:${accessory.mpn}`, partId: partFor(catalogue.manufacturer, accessory.mpn, accessory.description, 'accessory'), quantity: 1, unit: 'each', links });
      }
    }
  }
  // the cores of a cable are bought as one piece, as long as the longest of them
  const cables = new Map();
  for (const wireId of document.wireOrder || []) {
    const wire = document.wires[wireId];
    if (!wire) continue;
    const meta = wire.metadata || {};
    const length = cut.get(wireId) || 0;
    if (meta.cableTag && meta.cablePartNumber) {
      const key = JSON.stringify([meta.cableTag, meta.cablePartNumber]);
      const cable = cables.get(key);
      if (cable) cable.length = Math.max(cable.length, length);
      else cables.set(key, { meta, length, wireId });
      continue;
    }
    const partId = meta.partId && store.getPart(meta.partId) ? store.getPart(meta.partId).id
      : meta.mpn ? partFor(meta.manufacturer || '', meta.mpn, meta.description || 'wire', 'wire')
        : partFor('', 'WIRE (not chosen)', 'wire whose part is not chosen yet', 'wire');
    lines.push({ ref: wire.label || wireId, partId, quantity: Math.round(length) / 1000, unit: 'm',
      links: [linkTo('wire', wireId), ...(Array.isArray(meta.links) ? meta.links : [])] });
  }
  for (const { meta, length, wireId } of cables.values()) {
    lines.push({ ref: meta.cableTag, partId: partFor(meta.cableManufacturer || '', meta.cablePartNumber, meta.cableDescription || meta.cableName || 'cable', 'cable'),
      quantity: Math.round(length) / 1000, unit: 'm', links: [linkTo('wire', wireId), ...(Array.isArray(meta.links) ? meta.links : [])] });
  }
  return { lines, parts };
}
