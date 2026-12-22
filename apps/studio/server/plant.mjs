/** The drawing set's lists, numbering and printed book, from the stored sheets. */
import { PlantModel, plantReports, renumber, wireText } from '../public/js/plant.js';
import { deriveEditorScene, renderEditorSvg, DEFAULT_EDITOR_THEME } from '../../../packages/harness-editor-core/dist/index.js';

export function readPlant(project, options = {}) {
  const sheets = project.listSheets(options.modelId, options.viewKind);
  if (!sheets.length) throw new Error('This model has no such sheets.');
  const model = new PlantModel(sheets);
  return { sheets, model, reports: plantReports(model, project.getCablingConfig()) };
}

export function plantOverview(project, options = {}) {
  const { sheets, model, reports } = readPlant(project, options);
  return {
    reports,
    notes: Object.fromEntries(sheets.map((sheet) => [sheet.id, Object.fromEntries(model.notes(sheet.id))])),
    // every name in use, for the next free one
    devices: [...model.devices.values()].map((device) => ({
      tag: device.tag, name: device.name, role: device.role, partNumber: device.component.labels.partNumber || '', what: device.component.labels.subtitle || '',
      pins: new Set([...(device.main ? [device.component] : []), ...device.parts.map((part) => part.component)].flatMap((component) => component.ports.map((port) => port.label))).size,
      places: [...(device.main ? [device.main] : []), ...device.parts].map((place) => ({ pageId: place.pageId, componentId: place.componentId })),
    })),
    links: [...model.links.keys()],
    cables: [...new Set(sheets.flatMap((sheet) => sheet.document.wireOrder.map((id) => sheet.document.wires[id]?.metadata?.cableTag).filter(Boolean)))],
  };
}

export function numberPlant(project, input = {}) {
  if (!['wires', 'devices'].includes(input.what)) throw new Error('Number the wires or the devices.');
  const { sheets, model } = readPlant(project, input);
  const changes = renumber(model, input);
  if (!input.apply || !changes.length) return { changes };
  const touched = new Set();
  for (const change of changes) {
    const sheet = sheets.find((item) => item.id === change.pageId);
    touched.add(sheet);
    if (change.kind === 'wire') sheet.document.wires[change.id].label = change.to;
    else {
      const component = sheet.document.components[change.id];
      if (component.labels.title === component.designator) component.labels.title = change.to;
      component.designator = change.to;
    }
  }
  return { changes, workspace: project.saveSheets([...touched], `Number ${input.what}`) };
}

/** Parts to another sheet, with the wires among them; a wire to a part that stays loses that part's end. */
export function movePlant(project, input = {}) {
  const sheets = project.listSheets(input.modelId, input.viewKind);
  const from = sheets.find((sheet) => sheet.id === input.pageId), to = sheets.find((sheet) => sheet.id === input.toPageId);
  if (!from || !to || from === to) throw new Error('Choose another sheet of the same kind.');
  const ids = [...new Set(Array.isArray(input.componentIds) ? input.componentIds : [])].filter((id) => from.document.components[id]);
  if (!ids.length) throw new Error('Choose the parts to move.');
  const moving = new Set(ids);
  const has = (end) => end?.kind === 'port' && moving.has(end.componentId);
  const cut = [];
  for (const id of [...from.document.wireOrder]) {
    const wire = from.document.wires[id];
    if (!wire || (!has(wire.source) && !has(wire.target))) continue;
    if (has(wire.source) && has(wire.target)) { to.document.wires[id] = wire; to.document.wireOrder.push(id); } else cut.push(wire.label || id);
    delete from.document.wires[id];
    from.document.wireOrder = from.document.wireOrder.filter((item) => item !== id);
  }
  for (const id of ids) {
    to.document.components[id] = from.document.components[id];
    to.document.componentOrder.push(id);
    delete from.document.components[id];
  }
  from.document.componentOrder = from.document.componentOrder.filter((id) => !moving.has(id));
  for (const id of [...from.document.labelOrder]) {
    const anchor = from.document.labels[id]?.anchor;
    if (!anchor || anchor.ownerKind === 'free') continue;
    const goes = moving.has(anchor.ownerId) || to.document.wires[anchor.ownerId];
    if (!goes && from.document.wires[anchor.ownerId]) continue;
    if (!goes && from.document.components[anchor.ownerId]) continue;
    if (goes) { to.document.labels[id] = from.document.labels[id]; to.document.labelOrder.push(id); }
    delete from.document.labels[id];
    from.document.labelOrder = from.document.labelOrder.filter((item) => item !== id);
  }
  return { cut, workspace: project.saveSheets([from, to], `Move ${ids.length} part${ids.length === 1 ? '' : 's'} to ${to.name}`) };
}

const escape = (value) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const pale = (pattern) => {
  const found = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(pattern?.color || pattern?.base || '');
  return Boolean(found) && found.slice(1).reduce((sum, part, index) => sum + parseInt(part, 16) * [0.3, 0.59, 0.11][index], 0) > 190;
};

/** All sheets with frame and title block, then the lists: one HTML file to read or print as PDF. */
export function plantBook(project, options = {}) {
  const { sheets, model, reports } = readPlant(project, options);
  const meta = project.getMeta();
  const lists = reports.filter((report) => report.rows.length || report.id === 'checks');
  const total = sheets.length + lists.length;
  const day = new Date().toISOString().slice(0, 10);
  const frame = (number, id, title, sheet, inner) => `<section class="sheet" id="${id}"><div class="field">${inner}</div><footer><span><b>${escape(meta.name)}</b>${escape(meta.organization)}</span><span><b>${escape(title)}</b>${escape(sheet?.description)}</span><span><b>${escape([sheet?.plant && `=${sheet.plant}`, sheet?.location && `+${sheet.location}`].filter(Boolean).join('') || '\u00a0')}</b>${day}</span><span><b>${number} / ${total}</b><a href="#sheet-1">first sheet</a></span></footer></section>`;
  const drawings = sheets.map((sheet, index) => {
    const paper = structuredClone(sheet.document);
    // a pale core would vanish on paper
    for (const wire of Object.values(paper.wires)) if (wire.style) wire.style = { ...wire.style, outlineWidth: pale(wire.style.pattern) ? 0.8 : 0 };
    const scene = deriveEditorScene(paper, { autoRoute: true, validate: true, contentPadding: 40 });
    let svg = sheet.document.componentOrder.length || sheet.document.wireOrder.length || sheet.document.labelOrder.length ? renderEditorSvg(scene.document, {
      geometries: scene.componentGeometries, labelPlacements: scene.labelPlacementList, selection: { items: [] }, theme: { ...DEFAULT_EDITOR_THEME, background: '#ffffff', wireOutline: '#475569' },
      options: { viewport: scene.contentBounds, showGrid: false, showRouteHandles: false, showDiagnostics: false, includeAccessibility: false },
    }) : '<p class="empty">This sheet is empty.</p>';
    const notes = [...model.notes(sheet.id)].map(([id, note]) => {
      const box = scene.componentGeometries[id]?.worldBody;
      const to = model.sheets.findIndex((item) => item.id === note.to[0]?.pageId) + 1;
      const words = `<text x="${box?.x}" y="${box ? box.y + box.height + 14 : 0}" font-size="10" fill="#1d4ed8" font-family="sans-serif">${escape(note.text)}</text>`;
      return !box ? '' : to ? `<a href="#sheet-${to}">${words}</a>` : words;
    }).join('');
    const numbers = scene.document.wireOrder.map((id) => {
      const words = wireText(scene.document.wires[id]);
      return words ? `<text x="${words.x}" y="${words.y}" dy="-5" text-anchor="middle"${words.upright ? ` transform="rotate(-90 ${words.x} ${words.y})"` : ''} font-size="10" font-weight="600" fill="#111" font-family="sans-serif">${escape(words.text)}</text>` : '';
    }).join('');
    // several drawings in one page: ids that a drawing refers to must not meet
    svg = svg.replace(/<\?xml[^>]*\?>/, '').replace(/\bid="/g, `id="s${index + 1}-`).replace(/url\(#/g, `url(#s${index + 1}-`).replace(/href="#(?!s)/g, `href="#s${index + 1}-`);
    svg = svg.slice(0, svg.lastIndexOf('</svg>')) + (svg.includes('</svg>') ? `${numbers}${notes}</svg>` : svg.slice(svg.lastIndexOf('</svg>')));
    return frame(index + 1, `sheet-${index + 1}`, `${index + 1} ${sheet.name}`, sheet.document.metadata?.sheet, svg);
  });
  const tables = lists.map((report, index) => frame(sheets.length + index + 1, `list-${report.id}`, report.title, null, `<h2>${escape(report.title)}</h2><table><thead><tr>${report.columns.map((column) => `<th>${escape(column)}</th>`).join('')}</tr></thead><tbody>${report.rows.map((row) => {
    const at = row.at ? model.sheets.findIndex((sheet) => sheet.id === row.at.pageId) + 1 : 0;
    return `<tr>${row.cells.map((cell, column) => `<td>${at && column === row.cells.length - 1 ? `<a href="#sheet-${at}">${escape(cell)}</a>` : escape(cell)}</td>`).join('')}</tr>`;
  }).join('') || `<tr><td colspan="${report.columns.length}">Nothing found.</td></tr>`}</tbody></table>`));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(meta.name)}</title><style>
@page { size: A3 landscape; margin: 8mm; }
* { box-sizing: border-box; } body { margin: 0; font: 11px/1.35 system-ui, sans-serif; color: #111; background: #ddd; }
.sheet { display: flex; flex-direction: column; min-height: 270mm; max-width: 404mm; margin: 12px auto; border: 1px solid #111; background: #fff; break-after: page; }
.field { flex: 1; padding: 6mm; } .field > svg { display: block; width: 100%; height: 235mm; }
footer { display: grid; grid-template-columns: 2fr 3fr 1.5fr 1fr; border-top: 1px solid #111; } footer span { padding: 4px 8px; border-left: 1px solid #111; } footer span:first-child { border-left: 0; } footer b { display: block; font-size: 13px; }
table { width: 100%; border-collapse: collapse; } th, td { border: 1px solid #999; padding: 3px 6px; text-align: left; overflow-wrap: anywhere; } thead { display: table-header-group; } th { background: #eee; } tr { break-inside: avoid; } a { color: #1d4ed8; }
@media print { body { background: none; } .sheet { margin: 0; max-width: none; min-height: 0; border: 0; } .sheet:last-child { break-after: auto; } }
</style></head><body>${drawings.join('')}${tables.join('')}</body></html>`;
}
