// Importers (specification section 15.4). Each one parses a foreign file into the neutral netlist of
// scripts/import-netlist.mjs in an isolated staging step: nothing touches a project until the staged result
// has been looked at and committed as a whole.
//   csv      a wiring schedule: one conductor per row
//   kicad    a KiCad netlist (.net, s-expression): components and nets
//   wireviz  a WireViz YAML harness: connectors, cables, connections
//   netlist  the neutral JSON netlist itself

// ---------------------------------------------------------------------------------------------------- CSV
export function parseCsv(text, delimiter = null) {
  const source = String(text).replace(/^﻿/, '');
  const firstLine = source.split(/\r?\n/, 1)[0] || '';
  const sep = delimiter || [',', ';', '\t'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') { cell += '"'; i += 1; } else if (ch === '"') quoted = false; else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      row.push(cell); cell = '';
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((value) => value.trim() !== '')) rows.push(row);
  return rows;
}

const COLUMN_ALIASES = {
  fromComponent: ['from component', 'from', 'source', 'source component', 'point a', 'from connector'],
  fromPin: ['from pin', 'source pin', 'pin a', 'from cavity'],
  toComponent: ['to component', 'to', 'target', 'target component', 'destination', 'point b', 'to connector'],
  toPin: ['to pin', 'target pin', 'pin b', 'to cavity', 'destination pin'],
  id: ['wire id', 'wire', 'id', 'conductor', 'wire no', 'wire number', 'item'],
  label: ['label', 'signal', 'net', 'name', 'function'],
  color: ['color', 'colour', 'wire color', 'wire colour'],
};

const COLOR_NAMES = {
  black: '#111827', bk: '#111827', brown: '#92400e', bn: '#92400e', red: '#dc2626', rd: '#dc2626',
  orange: '#f97316', og: '#f97316', yellow: '#eab308', ye: '#eab308', green: '#16a34a', gn: '#16a34a',
  blue: '#2563eb', bu: '#2563eb', violet: '#7c3aed', vt: '#7c3aed', purple: '#7c3aed', grey: '#6b7280',
  gray: '#6b7280', gy: '#6b7280', white: '#f8fafc', wh: '#f8fafc', pink: '#db2777', pk: '#db2777',
  turquoise: '#0891b2', tq: '#0891b2',
};
export const WIREVIZ_CODES = { '#111827': 'BK', '#92400e': 'BN', '#dc2626': 'RD', '#f97316': 'OG', '#eab308': 'YE', '#16a34a': 'GN', '#2563eb': 'BU', '#7c3aed': 'VT', '#6b7280': 'GY', '#f8fafc': 'WH', '#db2777': 'PK', '#0891b2': 'TQ' };

export function colorToHex(value) {
  const text = String(value ?? '').trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase();
  return COLOR_NAMES[text.toLowerCase()] || undefined;
}

function splitEnd(component, pin) {
  const name = String(component ?? '').trim();
  const given = String(pin ?? '').trim();
  if (given || !/[.:]/.test(name)) return [name, given];
  const at = Math.max(name.lastIndexOf('.'), name.lastIndexOf(':'));
  return [name.slice(0, at).trim(), name.slice(at + 1).trim()];
}

function netlistBuilder(name, source) {
  const components = new Map();
  const wires = [];
  const pin = (componentId, pinId, extra = {}) => {
    if (!components.has(componentId)) components.set(componentId, { id: componentId, designator: componentId, kind: /^(J|P|X|CN|CON)\d/i.test(componentId) ? 'connector' : 'device', title: componentId, pins: new Map() });
    const component = components.get(componentId);
    if (pinId === undefined || pinId === '') return component;
    if (!component.pins.has(pinId)) component.pins.set(pinId, { id: pinId, label: pinId, side: 'east', ...extra });
    else Object.assign(component.pins.get(pinId), Object.fromEntries(Object.entries(extra).filter(([, value]) => value)));
    return component;
  };
  const finish = () => {
    // A pin faces the component it is mostly wired to: with every wire drawn left to right, sources point east.
    const sides = new Map();
    for (const wire of wires) {
      sides.set(`${wire.from.component}\u0000${wire.from.pin}`, (sides.get(`${wire.from.component}\u0000${wire.from.pin}`) || 0) + 1);
      sides.set(`${wire.to.component}\u0000${wire.to.pin}`, (sides.get(`${wire.to.component}\u0000${wire.to.pin}`) || 0) - 1);
    }
    return {
      name, source,
      components: [...components.values()].map((component) => ({
        ...component,
        pins: [...component.pins.values()].map((item) => ({ ...item, side: item.fixedSide || ((sides.get(`${component.id}\u0000${item.id}`) || 0) < 0 ? 'west' : 'east'), fixedSide: undefined })),
      })),
      wires,
    };
  };
  return { components, wires, pin, finish };
}

export function netlistFromCsv(text, options = {}) {
  const rows = parseCsv(text, options.delimiter);
  const warnings = [];
  if (rows.length < 2) throw new Error('The schedule needs a header row and at least one conductor row.');
  const header = rows[0].map((cell) => cell.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' '));
  const columns = {};
  for (const [field, aliases] of Object.entries(COLUMN_ALIASES)) {
    const wanted = options.columns?.[field];
    const index = wanted !== undefined
      ? (Number.isInteger(wanted) ? wanted : header.indexOf(String(wanted).trim().toLowerCase()))
      : aliases.map((alias) => header.indexOf(alias)).find((found) => found >= 0 && !Object.values(columns).includes(found));
    if (index !== undefined && index >= 0) columns[field] = index;
  }
  if (columns.fromComponent === undefined || columns.toComponent === undefined) {
    throw new Error(`The schedule needs "From" and "To" columns; found: ${rows[0].join(', ')}`);
  }
  const builder = netlistBuilder(options.name || 'Imported wiring schedule', 'csv');
  const seen = new Set();
  rows.slice(1).forEach((row, index) => {
    const cell = (field) => (columns[field] === undefined ? '' : String(row[columns[field]] ?? '').trim());
    const [fromComponent, fromPin] = splitEnd(cell('fromComponent'), cell('fromPin'));
    const [toComponent, toPin] = splitEnd(cell('toComponent'), cell('toPin'));
    const line = index + 2;
    if (!fromComponent || !toComponent || !fromPin || !toPin) { warnings.push(`row ${line}: an end has no component or pin, skipped`); return; }
    let id = cell('id') || `W${builder.wires.length + 1}`;
    if (seen.has(id)) { warnings.push(`row ${line}: wire id ${id} repeats, renamed`); id = `${id}_${line}`; }
    seen.add(id);
    builder.pin(fromComponent, fromPin);
    builder.pin(toComponent, toPin);
    const color = colorToHex(cell('color'));
    if (cell('color') && !color) warnings.push(`row ${line}: colour ${cell('color')} is not known, a colour is chosen`);
    builder.wires.push({ id, from: { component: fromComponent, pin: fromPin }, to: { component: toComponent, pin: toPin }, label: cell('label') || id, color });
  });
  return { netlist: builder.finish(), warnings, columns };
}

// -------------------------------------------------------------------------------------------------- KiCad
function parseSexpr(text) {
  let i = 0;
  const read = () => {
    const list = [];
    for (;;) {
      while (i < text.length && /\s/.test(text[i])) i += 1;
      if (i >= text.length) return list;
      const ch = text[i];
      if (ch === '(') { i += 1; list.push(read()); } else if (ch === ')') { i += 1; return list; } else if (ch === '"') {
        let value = '';
        i += 1;
        while (i < text.length && text[i] !== '"') { if (text[i] === '\\') i += 1; value += text[i]; i += 1; }
        i += 1;
        list.push(value);
      } else {
        let value = '';
        while (i < text.length && !/[\s()]/.test(text[i])) { value += text[i]; i += 1; }
        list.push(value);
      }
    }
  };
  return read();
}

const KICAD_CLASSES = { input: 'signal-input', output: 'signal-output', bidirectional: 'bidirectional', tri_state: 'bidirectional', passive: 'passive', power_in: 'power-input', power_out: 'power-output', open_collector: 'signal-output', open_emitter: 'signal-output' };

export function netlistFromKicad(text, options = {}) {
  const root = parseSexpr(String(text)).find((node) => Array.isArray(node) && node[0] === 'export');
  if (!root) throw new Error('This is not a KiCad netlist: no (export …) form.');
  const child = (node, name) => node.find((item) => Array.isArray(item) && item[0] === name);
  const children = (node, name) => node.filter((item) => Array.isArray(item) && item[0] === name);
  const value = (node, name) => { const found = node && child(node, name); return found ? String(found[1] ?? '') : ''; };
  const only = options.refs ? new RegExp(options.refs, 'i') : null;
  const warnings = [];
  const builder = netlistBuilder(options.name || value(child(root, 'design') || [], 'source').split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || 'KiCad netlist', 'kicad');
  for (const comp of children(child(root, 'components') || [], 'comp')) {
    const ref = value(comp, 'ref');
    if (!ref || (only && !only.test(ref))) continue;
    const component = builder.pin(ref);
    component.title = ref;
    component.subtitle = value(comp, 'value');
  }
  let count = 0;
  for (const net of children(child(root, 'nets') || [], 'net')) {
    const name = value(net, 'name').replace(/^\//, '') || `net${value(net, 'code')}`;
    const nodes = children(net, 'node').map((node) => ({ ref: value(node, 'ref'), pin: value(node, 'pin'), fn: value(node, 'pinfunction'), type: value(node, 'pintype') }))
      .filter((node) => node.ref && node.pin && builder.components.has(node.ref));
    if (nodes.length < 2) continue;
    if (/^unconnected-/i.test(name)) continue;
    for (const node of nodes) builder.pin(node.ref, node.pin, { function: node.fn && node.fn !== node.pin ? node.fn : '', class: KICAD_CLASSES[node.type.split('+')[0]] });
    // A net is a set of pins; a harness has point-to-point conductors. They are chained in the file's order.
    for (let index = 1; index < nodes.length; index += 1) {
      count += 1;
      builder.wires.push({ id: `W${count}`, label: name, from: { component: nodes[index - 1].ref, pin: nodes[index - 1].pin }, to: { component: nodes[index].ref, pin: nodes[index].pin } });
    }
    if (nodes.length > 2) warnings.push(`net ${name}: ${nodes.length} pins, chained as ${nodes.length - 1} conductors; set splices where the harness needs them`);
  }
  const netlist = builder.finish();
  const unused = netlist.components.filter((component) => !component.pins.length);
  if (unused.length) warnings.push(`${unused.length} components have no connected pin and are left out`);
  netlist.components = netlist.components.filter((component) => component.pins.length);
  return { netlist, warnings };
}

// ------------------------------------------------------------------------------------------- YAML subset
function yamlScalar(raw) {
  const text = raw.trim();
  if (text === '' || text === '~' || text === 'null') return null;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (/^-?\d*\.\d+$/.test(text)) return Number(text);
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    return text.startsWith('"') ? JSON.parse(text) : text.slice(1, -1).replaceAll("''", "'");
  }
  return text;
}

function yamlFlow(text) {
  let i = 0;
  const skip = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };
  const token = (stops) => {
    skip();
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i];
      let j = i + 1;
      while (j < text.length && text[j] !== quote) j += text[j] === '\\' ? 2 : 1;
      const value = yamlScalar(text.slice(i, j + 1));
      i = j + 1;
      return value;
    }
    let j = i;
    while (j < text.length && !stops.includes(text[j])) j += 1;
    const value = text.slice(i, j);
    i = j;
    return yamlScalar(value);
  };
  const node = () => {
    skip();
    if (text[i] === '[') {
      i += 1;
      const list = [];
      for (;;) { skip(); if (text[i] === ']') { i += 1; return list; } list.push(node()); skip(); if (text[i] === ',') i += 1; }
    }
    if (text[i] === '{') {
      i += 1;
      const map = {};
      for (;;) {
        skip();
        if (text[i] === '}') { i += 1; return map; }
        const key = String(token([':', ',', '}']));
        skip();
        if (text[i] === ':') { i += 1; map[key] = node(); } else map[key] = null;
        skip();
        if (text[i] === ',') i += 1;
        if (i >= text.length) throw new Error('unterminated { in YAML');
      }
    }
    return token([',', ']', '}']);
  };
  const result = node();
  return result;
}

/** A YAML subset that covers harness files: block maps and lists, flow lists and maps, plain and quoted scalars. */
export function parseYaml(source) {
  const lines = [];
  for (const raw of String(source).replace(/^﻿/, '').split(/\r?\n/)) {
    if (/\t/.test(raw.match(/^\s*/)[0])) throw new Error('YAML: tabs are not allowed for indentation');
    let text = '';
    let quote = null;
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i];
      if (quote) { if (ch === quote) quote = null; } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '#' && (i === 0 || /\s/.test(raw[i - 1]))) break;
      text += ch;
    }
    if (!text.trim() || /^(---|\.\.\.)\s*$/.test(text)) continue;
    lines.push({ indent: text.length - text.trimStart().length, text: text.trim() });
  }
  let at = 0;
  const value = (text, indent) => {
    if (text === '' ) return at < lines.length && lines[at].indent > indent ? block(lines[at].indent) : null;
    if (text.startsWith('[') || text.startsWith('{')) {
      let whole = text;                                  // a flow collection may run over several lines
      const depth = (s) => [...s].reduce((n, ch) => n + ('[{'.includes(ch) ? 1 : ']}'.includes(ch) ? -1 : 0), 0);
      while (depth(whole) > 0 && at < lines.length) { whole += ` ${lines[at].text}`; at += 1; }
      return yamlFlow(whole);
    }
    if (text === '|' || text === '>') {
      const parts = [];
      while (at < lines.length && lines[at].indent > indent) { parts.push(lines[at].text); at += 1; }
      return parts.join(text === '|' ? '\n' : ' ');
    }
    return yamlScalar(text);
  };
  const keyOf = (text) => {
    const match = /^("(?:[^"\\]|\\.)*"|'[^']*'|[^:#\[\]{},][^:]*?)\s*:(?:\s+(.*)|)$/.exec(text);
    return match ? { key: String(yamlScalar(match[1])), rest: (match[2] || '').trim() } : null;
  };
  function block(indent) {
    if (lines[at].text.startsWith('- ') || lines[at].text === '-') {
      const list = [];
      while (at < lines.length && lines[at].indent === indent && (lines[at].text.startsWith('- ') || lines[at].text === '-')) {
        const rest = lines[at].text.slice(1).trim();
        const inner = indent + (lines[at].text.length - rest.length || 2);
        if (rest && keyOf(rest) && !rest.startsWith('[') && !rest.startsWith('{')) {
          lines[at] = { indent: inner, text: rest };     // "- key: value" opens a map at the dash's content column
          list.push(block(inner));
        } else { at += 1; list.push(value(rest, indent)); }
      }
      return list;
    }
    const map = {};
    while (at < lines.length && lines[at].indent === indent) {
      const pair = keyOf(lines[at].text);
      if (!pair) throw new Error(`YAML: cannot read "${lines[at].text}"`);
      at += 1;
      if (pair.rest === '' && at < lines.length && lines[at].indent === indent && (lines[at].text.startsWith('- ') || lines[at].text === '-')) map[pair.key] = block(indent);
      else map[pair.key] = value(pair.rest, indent);
    }
    if (at < lines.length && lines[at].indent > indent) throw new Error(`YAML: unexpected indentation at "${lines[at].text}"`);
    return map;
  }
  return lines.length ? block(lines[0].indent) : null;
}

// ------------------------------------------------------------------------------------------------ WireViz
function expandPins(value) {
  const out = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(String(item));
    if (range) {
      const [a, b] = [Number(range[1]), Number(range[2])];
      for (let n = a; a <= b ? n <= b : n >= b; n += a <= b ? 1 : -1) out.push(n);
    } else out.push(item);
  }
  return out;
}

export function netlistFromWireviz(text, options = {}) {
  const data = parseYaml(text);
  if (!data || typeof data !== 'object' || !data.connectors) throw new Error('This is not a WireViz file: no "connectors" section.');
  const warnings = [];
  const builder = netlistBuilder(options.name || data.metadata?.title || 'WireViz harness', 'wireviz');
  const connectors = data.connectors || {};
  const cables = data.cables || {};
  const pinId = new Map();
  for (const [name, spec] of Object.entries(connectors)) {
    const labels = Array.isArray(spec?.pinlabels) ? spec.pinlabels : [];
    const numbers = Array.isArray(spec?.pins) ? spec.pins : Array.from({ length: Number(spec?.pincount) || labels.length || 1 }, (_, i) => i + 1);
    const component = builder.pin(name);
    component.kind = 'connector';
    component.subtitle = [spec?.type, spec?.subtype].filter(Boolean).join(' ');
    numbers.forEach((number, index) => {
      const id = String(number);
      builder.pin(name, id, { function: labels[index] !== undefined && labels[index] !== null ? String(labels[index]) : '' });
      pinId.set(`${name}\u0000${id}`, id);
      if (labels[index] !== undefined && labels[index] !== null && !pinId.has(`${name}\u0000${labels[index]}`)) pinId.set(`${name}\u0000${labels[index]}`, id);
    });
  }
  const entry = (item) => {
    if (typeof item === 'string') return { name: item, pins: null };
    const [name, pins] = Object.entries(item || {})[0] || [];
    return { name, pins: pins === null || pins === undefined ? null : expandPins(pins) };
  };
  const resolvePin = (connector, pin) => pinId.get(`${connector}\u0000${pin}`);
  let count = 0;
  (data.connections || []).forEach((set, index) => {
    const items = (Array.isArray(set) ? set : []).map(entry);
    let previous = null;                                 // the last connector and the cable in between
    let cable = null;
    for (const item of items) {
      if (!item.name) continue;
      if (cables[item.name]) { cable = item; continue; }
      if (!connectors[item.name]) { warnings.push(`connection ${index + 1}: ${item.name} is neither a connector nor a cable`); continue; }
      const here = { ...item, pins: item.pins || [1] };
      if (previous) {
        const n = Math.max(previous.pins.length, here.pins.length);
        for (let k = 0; k < n; k += 1) {
          const a = resolvePin(previous.name, previous.pins[Math.min(k, previous.pins.length - 1)]);
          const b = resolvePin(here.name, here.pins[Math.min(k, here.pins.length - 1)]);
          if (!a || !b) { warnings.push(`connection ${index + 1}: no pin ${previous.pins[k]} on ${previous.name} or ${here.pins[k]} on ${here.name}, skipped`); continue; }
          const spec = cable ? cables[cable.name] : null;
          const core = cable?.pins ? cable.pins[Math.min(k, cable.pins.length - 1)] : k + 1;
          const coreIndex = Number.isInteger(core) ? core - 1 : Math.max(0, (spec?.wirelabels || []).indexOf(core));
          count += 1;
          const signal = builder.components.get(previous.name).pins.get(a).function || builder.components.get(here.name).pins.get(b).function;
          builder.wires.push({
            id: cable ? `${cable.name}.${coreIndex + 1}` : `W${count}`,
            label: spec?.wirelabels?.[coreIndex] || signal || (cable ? `${cable.name}.${coreIndex + 1}` : `W${count}`),
            color: colorToHex(String(spec?.colors?.[coreIndex] ?? '').slice(0, 2)),
            cable: cable?.name, from: { component: previous.name, pin: a }, to: { component: here.name, pin: b },
          });
        }
      }
      previous = here;
      cable = null;
    }
  });
  const ids = new Set();
  for (const wire of builder.wires) { let id = wire.id; let n = 1; while (ids.has(id)) { n += 1; id = `${wire.id}#${n}`; } wire.id = id; ids.add(id); }
  return { netlist: builder.finish(), warnings };
}

// ------------------------------------------------------------------------------------------------ staging
export const IMPORT_FORMATS = Object.freeze([
  { id: 'netlist', label: 'Neutral netlist JSON', extensions: ['json'] },
  { id: 'csv', label: 'Wiring schedule CSV', extensions: ['csv', 'tsv', 'txt'] },
  { id: 'kicad', label: 'KiCad netlist', extensions: ['net'] },
  { id: 'wireviz', label: 'WireViz YAML', extensions: ['yml', 'yaml'] },
]);

export function detectFormat(filename = '', text = '') {
  const extension = String(filename).toLowerCase().split('.').pop();
  const byExtension = IMPORT_FORMATS.find((format) => format.extensions.includes(extension));
  const head = String(text).trimStart().slice(0, 200);
  if (head.startsWith('(export')) return 'kicad';
  if (head.startsWith('{')) return 'netlist';
  if (byExtension && byExtension.id !== 'netlist') return byExtension.id;
  if (/^connectors\s*:/m.test(text)) return 'wireviz';
  return 'csv';
}

/** Parse and check a foreign file without touching any project. Throws on a file that cannot be read at all. */
export function stageImport(format, text, options = {}) {
  let staged;
  if (format === 'csv') staged = netlistFromCsv(text, options);
  else if (format === 'kicad') staged = netlistFromKicad(text, options);
  else if (format === 'wireviz') staged = netlistFromWireviz(text, options);
  else if (format === 'netlist') {
    const netlist = JSON.parse(text);
    if (!netlist || typeof netlist !== 'object' || !Array.isArray(netlist.components)) throw new Error('The netlist needs a "components" list.');
    staged = { netlist: { ...netlist, name: options.name || netlist.name }, warnings: [] };
  } else throw new Error(`Unsupported import format: ${format}`);
  const { netlist, warnings } = staged;
  const pins = new Set();
  for (const component of netlist.components) for (const pin of component.pins || []) pins.add(`${component.id}\u0000${pin.id}`);
  const skipped = (netlist.wires || []).filter((wire) => !pins.has(`${wire.from?.component}\u0000${wire.from?.pin}`) || !pins.has(`${wire.to?.component}\u0000${wire.to?.pin}`));
  for (const wire of skipped) warnings.push(`wire ${wire.id}: an end has no pin in the file`);
  if (!netlist.components.length) throw new Error('The file has no components.');
  return {
    format, netlist, warnings,
    summary: { components: netlist.components.length, pins: pins.size, wires: (netlist.wires || []).length - skipped.length, skipped: skipped.length },
  };
}
