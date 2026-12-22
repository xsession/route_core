// Adding connectors and cables to the library from a data sheet, or by hand. The server reads the PDF and proposes the
// parts (server/part-document.mjs); this form shows each value with the words it came from, what is missing, and a
// picture made from the sizes. Nothing is saved before a person says so.
import { debounce, escapeAttribute, escapeHtml } from './dom.js';
import type { ModalManager } from './modal.js';
import { CORE_CODES, coreColors, type ModelForm, type PartModel } from './part-models.js';

interface Found { value: unknown; quote: string; page: number }
interface GroupItem { mpn: string; pins: number; widthMm: number | null; known?: string }
interface Group { id: string; pattern: string; kind: string; sure: boolean; quote: string; entry: string; smd: boolean; rows: number; page: number; row: string; items: GroupItem[] }
interface ContactItem { mpn: string; awgMin: number; awgMax: number; insulationMm: string; quote: string; page: number; known?: string }
interface CableItem { mpn: string; cores: number | null; earth: boolean; crossSectionMm2: number | null; outerDiameterMm: number | null; awg: number | null; quote: string; page: number; known?: string }
export interface Proposal { kind: 'connector' | 'cable'; fields: Record<string, Found>; groups: Group[]; contacts?: ContactItem[]; cables: CableItem[]; flat?: string; coreCode?: string; pages: number; scan: boolean; notes: string[] }

const FORMS: Array<[ModelForm, string, 'cable' | 'board']> = [
  ['plug', 'Housing for crimp contacts (plug on the cable)', 'cable'], ['idc-socket', 'IDC socket on ribbon cable', 'cable'], ['screw-plug', 'Screw terminal plug', 'cable'], ['sealed-plug', 'Sealed plug', 'cable'],
  ['header', 'Board header, wires leave upwards', 'board'], ['header-side', 'Board header, lying (side entry)', 'board'], ['friction-header', 'Board header with friction lock', 'board'], ['pin-strip', 'Pin strip', 'board'], ['screw-header', 'Board header for screw plugs', 'board'], ['ffc-connector', 'FFC/FPC connector', 'board'], ['sealed-receptacle', 'Sealed receptacle', 'board'],
];
const HEX: Record<string, string> = { black: '#2a2d33', white: '#eceae2', natural: '#eceae2', grey: '#8c9199', gray: '#8c9199', red: '#c62828', blue: '#1f5fbf', green: '#2f8f4e', yellow: '#e6c229', orange: '#e07b28', brown: '#6b4426', beige: '#ddd3b8', ivory: '#e6dfc8' };
const FIELDS: Record<'connector' | 'cable', Array<[string, string, string]>> = {
  connector: [['manufacturer', 'Manufacturer', 'text'], ['family', 'Family or series', 'text'], ['pitchMm', 'Pitch, mm', 'number'], ['ratedCurrentA', 'Current, A', 'number'], ['ratedVoltageV', 'Voltage, V', 'number'], ['awgMin', 'Thinnest wire, AWG', 'number'], ['awgMax', 'Thickest wire, AWG', 'number'], ['insulationMm', 'Wire insulation, mm', 'text'], ['temperature', 'Temperature', 'text'], ['color', 'Housing colour', 'text']],
  cable: [['manufacturer', 'Manufacturer', 'text'], ['family', 'Family or series', 'text'], ['ratedVoltageV', 'Voltage, V', 'number'], ['temperature', 'Temperature', 'text'], ['jacketColor', 'Jacket colour', 'text'], ['impedanceOhm', 'Impedance, Ω', 'number'], ['bendRadius', 'Smallest bend', 'text'], ['pitchMm', 'Pitch, mm (flat cable)', 'number']],
};
const FORM_OF = (group: Group): ModelForm => (group.kind === 'idc' ? 'idc-socket' : group.kind === 'header' ? (group.entry === 'side' ? 'header-side' : /strip/i.test(group.quote) ? 'pin-strip' : 'header') : 'plug');
const mountOf = (form: string): 'cable' | 'board' => FORMS.find(([id]) => id === form)?.[2] || 'cable';
const round = (n: number): number => Math.round(n * 100) / 100;
/** Usual sizes, so that there is something to look at: the form says that nobody has checked them. */
export function usualSizes(form: string, pitch: number, rows: number): { depthMm: number; heightMm: number; more: number; matedMm: number } {
  const deep = (rows - 1) * pitch, plug = { depthMm: round(deep + pitch * 1.1 + 1.6), heightMm: round(pitch * 2 + 3), more: round(pitch * 0.9 + 1.6), matedMm: 0 };
  if (mountOf(form) === 'cable') return plug;
  if (form === 'pin-strip') return { depthMm: round(rows * pitch), heightMm: round(pitch), more: round(pitch), matedMm: 0 };
  if (form === 'header-side') return { depthMm: round(plug.heightMm + 1), heightMm: round(plug.depthMm + 0.4), more: plug.more, matedMm: 0 };
  return { depthMm: round(plug.depthMm + 0.6), heightMm: round(plug.heightMm - 0.5), more: plug.more, matedMm: 0 };
}
export const emptyProposal = (kind: 'connector' | 'cable'): Proposal => ({ kind, fields: {}, contacts: [], pages: 0, scan: false, notes: [],
  groups: kind === 'connector' ? [{ id: 'g1', pattern: 'New connector', kind: 'plug', sure: true, quote: '', entry: 'top', smd: false, rows: 1, page: 0, row: '', items: [{ mpn: '', pins: 2, widthMm: null }] }] : [],
  cables: kind === 'cable' ? [{ mpn: '', cores: 3, earth: true, crossSectionMm2: 1.5, outerDiameterMm: null, awg: null, quote: '', page: 0 }] : [] });

const value = (root: ParentNode, name: string): string => root.querySelector<HTMLInputElement | HTMLSelectElement>(`[data-in="${name}"]`)?.value.trim() || '';
const ticked = (root: ParentNode, name: string): boolean => Boolean(root.querySelector<HTMLInputElement>(`[data-in="${name}"]`)?.checked);
const num = (text: string): number | null => { const n = Number(text.replace(',', '.')); return text && Number.isFinite(n) && n > 0 ? n : null; };
const origin = (found: Found | undefined, by: boolean): string => (found ? `<small class="from">${found.page ? `p. ${found.page}: ` : ''}“${escapeHtml(found.quote.slice(0, 110))}”</small>` : by ? '' : '<small class="missing">not found in the text</small>');
const cell = (name: string, now: unknown, type = 'text', wide = ''): string => `<input class="form-control" data-in="${name}" type="${type}"${type === 'number' ? ' step="any" min="0"' : ''}${wide} value="${escapeAttribute(now ?? '')}" />`;
const span = (items: GroupItem[]): string => { const pins = items.map((i) => i.pins); return pins.length > 1 ? `${items.length} parts, ${Math.min(...pins)} to ${Math.max(...pins)} pins` : `${pins[0]} pins`; };
const known = (item: { known?: string }): string => (item.known ? `<small class="from">${item.known === 'own' ? 'replaces your own part' : 'already in the catalogue'}</small>` : '');
/** The order numbers of a series that can be added, and whether it is ticked at first. */
const addable = (list: Array<{ known?: string; mpn: string }>): boolean => list.some((item) => item.known !== 'catalogue');

function groupForm(group: Group, proposal: Proposal, plugs: Group[], byHand: boolean): string {
  const form = FORM_OF(group), pitch = Number(proposal.fields.pitchMm?.value) || 2.54, usual = usualSizes(form, pitch, group.rows), single = proposal.groups.length === 1;
  const read = (key: string): Found | undefined => (single ? proposal.fields[key] : undefined), depth = read('depthMm'), high = read('heightMm'), sizes = depth || high;
  const keying = (g: Group): string => /keying[^)]*?\b([A-Z])\b/i.exec(g.quote)?.[1] || '', mate = plugs.find((p) => keying(p) === keying(group) && p.page === group.page) || plugs.find((p) => keying(p) === keying(group)) || plugs[0];
  return `<details class="import-group" data-group="${group.id}"${group === proposal.groups[0] ? ' open' : ''}>
    <summary><input type="checkbox" data-in="on"${addable(group.items) ? ' checked' : ''} aria-label="Add this series" /> <strong>${escapeHtml(group.pattern)}</strong> <span>${escapeHtml(span(group.items))}${group.page ? ` · page ${group.page}` : ''}</span>${group.sure ? '' : '<em class="missing">check what it is</em>'}</summary>
    <div class="import-grid">
      <label>What it is<select class="form-control" data-in="form">${FORMS.map(([id, label]) => `<option value="${id}"${id === form ? ' selected' : ''}>${label}</option>`).join('')}</select>${group.quote ? `<small class="from">“${escapeHtml(group.quote.slice(0, 90))}”</small>` : ''}</label>
      <label>Rows<select class="form-control" data-in="rows"><option${group.rows === 1 ? ' selected' : ''}>1</option><option${group.rows === 2 ? ' selected' : ''}>2</option></select></label>
      <label>Depth across the rows, mm${cell('depth', depth?.value, 'number', ` placeholder="${usual.depthMm} usual"`)}${origin(depth, byHand)}</label>
      <label>Height, mm${cell('height', high?.value, 'number', ` placeholder="${usual.heightMm} usual"`)}${origin(high, byHand)}</label>
      <label>Height when mated, mm${cell('mated', '', 'number', ' placeholder="not known"')}</label>
      <label class="check"><input type="checkbox" data-in="smd"${group.smd ? ' checked' : ''} /> soldered on the surface (SMT)</label>
      ${plugs.length && mountOf(form) === 'board' ? `<label>Takes the plug<select class="form-control" data-in="mate"><option value="">—</option>${plugs.map((p) => `<option value="${p.id}"${p === mate ? ' selected' : ''}>${escapeHtml(p.pattern)}</option>`).join('')}</select></label>` : ''}
    </div>
    ${sizes || byHand ? '' : '<p class="hint">Depth and height are only in the drawing: read them there and fill them in. Left empty, usual sizes are taken and the part is marked as not checked.</p>'}
    <table class="data-table import-items"><thead><tr><th></th><th>Order number</th><th>Pins</th><th>Width, mm</th><th></th></tr></thead><tbody>${group.items.map(itemRow).join('')}</tbody></table>
    ${byHand ? '<button type="button" class="secondary-button" data-add-row>Add another size</button>' : ''}
  </details>`;
}
const itemRow = (item: GroupItem): string => `<tr data-item><td><input type="checkbox" data-in="take"${item.known === 'catalogue' ? ' disabled' : ' checked'} aria-label="Add" /></td><td>${cell('mpn', item.mpn)}</td><td>${cell('pins', item.pins, 'number')}</td><td>${cell('width', item.widthMm, 'number', ' placeholder="usual"')}</td><td>${known(item)}</td></tr>`;
const cableRow = (item: CableItem): string => `<tr data-cable><td><input type="checkbox" data-in="take"${item.known === 'catalogue' ? ' disabled' : ' checked'} aria-label="Add" /></td><td>${cell('mpn', item.mpn)}</td><td>${cell('cores', item.cores, 'number')}</td><td><input type="checkbox" data-in="earth"${item.earth ? ' checked' : ''} aria-label="With a green-yellow core" /></td><td>${cell('section', item.crossSectionMm2, 'number')}</td><td>${cell('awg', item.awg, 'number')}</td><td>${cell('outer', item.outerDiameterMm, 'number', ' placeholder="usual"')}</td><td title="${escapeAttribute(item.quote)}">${known(item) || (item.page ? `<small class="from">p. ${item.page}</small>` : '')}</td></tr>`;

export function importForm(proposal: Proposal, byHand: boolean): string {
  const plugs = proposal.groups.filter((g) => mountOf(FORM_OF(g)) === 'cable'), contacts = proposal.contacts || [];
  const facts = FIELDS[proposal.kind].map(([id, label, type]) => { const found = proposal.fields[id]; return `<label${found || byHand ? '' : ' class="lacks"'}>${label}${cell(`field.${id}`, found?.value, type)}${origin(found, byHand)}</label>`; }).join('');
  return `<div class="part-import" data-kind="${proposal.kind}">
    <div class="import-main">
      ${proposal.notes.map((note) => `<p class="callout">${escapeHtml(note)}</p>`).join('')}
      ${byHand ? '' : '<p class="hint">Check the values against the document before you add the parts. Each shows the words it was read from.</p>'}
      <div class="import-grid">${facts}
        ${proposal.kind === 'cable' ? `<label>Kind of cable<select class="form-control" data-in="flat"><option value="">Round</option><option value="flat-ribbon"${proposal.flat === 'flat-ribbon' ? ' selected' : ''}>Flat ribbon</option><option value="ffc"${proposal.flat === 'ffc' ? ' selected' : ''}>FFC</option></select></label>
        <label>Core colours<select class="form-control" data-in="code">${Object.entries(CORE_CODES).map(([id, label]) => `<option value="${id}"${id === (proposal.flat ? 'grey' : proposal.coreCode || 'hd308') ? ' selected' : ''}>${label}</option>`).join('')}</select>${origin(proposal.fields.coreCode, byHand)}</label>
        <label class="check"><input type="checkbox" data-in="shield"${proposal.fields.shield?.value === true ? ' checked' : ''} /> screened</label>` : ''}</div>
      ${proposal.groups.map((group) => groupForm(group, proposal, plugs, byHand)).join('')}
      ${contacts.length ? `<details class="import-group" data-contacts open><summary><strong>Crimp contacts</strong> <span>${contacts.length}</span></summary><table class="data-table"><thead><tr><th></th><th>Order number</th><th>Wire, AWG</th><th>Insulation, mm</th><th></th></tr></thead><tbody>${contacts.map((c, k) => `<tr data-contact="${k}"><td><input type="checkbox" data-in="take"${c.known === 'catalogue' ? ' disabled' : ' checked'} /></td><td>${escapeHtml(c.mpn)}</td><td>${c.awgMin}–${c.awgMax}</td><td>${escapeHtml(c.insulationMm)}</td><td>${known(c)}</td></tr>`).join('')}</tbody></table></details>` : ''}
      ${proposal.kind === 'cable' ? `<table class="data-table import-items"><thead><tr><th></th><th>Order number</th><th>Cores</th><th>PE</th><th>mm²</th><th>AWG</th><th>Outside, mm</th><th></th></tr></thead><tbody>${proposal.cables.map(cableRow).join('')}</tbody></table><button type="button" class="secondary-button" data-add-row>Add a row</button>` : ''}
    </div>
    <aside class="import-look"><img alt="The part, drawn from these sizes" width="380" height="285" data-look /><div class="part-views"><button type="button" class="secondary-button active" data-view="iso">From above</button><button type="button" class="secondary-button" data-view="mate">Mating face</button><button type="button" class="secondary-button" data-view="wire">Other side</button></div><p class="hint" data-look-note></p></aside>
  </div>`;
}

type NewPart = Record<string, unknown> & { mpn: string; kind: string; specs: Record<string, unknown>; mates: string[]; contacts: string[] };
/** The parts of the form, as they will be saved. */
export function partsOf(root: HTMLElement, proposal: Proposal): NewPart[] {
  const field = (id: string): string => value(root, `field.${id}`), maker = field('manufacturer'), family = field('family'), pitch = num(field('pitchMm')), out: NewPart[] = [];
  const common = { family: [maker, family].filter(Boolean).join(' '), ratedCurrentA: num(field('ratedCurrentA')), ratedVoltageV: num(field('ratedVoltageV')), temperature: field('temperature') };
  const base = { manufacturer: maker, datasheet: '', checked: 'user', contacts: [] as string[], mates: [] as string[] };
  if (proposal.kind === 'cable') {
    const flat = value(root, 'flat'), jacket = HEX[field('jacketColor').toLowerCase()] || '#5b626d', shield = ticked(root, 'shield');
    for (const row of root.querySelectorAll<HTMLElement>('[data-cable]')) {
      const mpn = value(row, 'mpn'), cores = Math.round(num(value(row, 'cores')) || 0), earth = ticked(row, 'earth'), section = num(value(row, 'section')), awg = num(value(row, 'awg')), given = num(value(row, 'outer'));
      if (!ticked(row, 'take') || !mpn || !cores) continue;
      const colors = coreColors(cores, earth, value(root, 'code')), step = pitch || (flat === 'ffc' ? 0.5 : 1.27), core = Math.sqrt(((section || 0.25) * 4) / Math.PI) * 1.3 + 0.8, outer = given || round(core * (cores < 2 ? 1 : 1 + Math.sqrt(cores) * 0.9) + 1.6);
      const model: PartModel = flat ? { form: flat === 'ffc' ? 'ffc' : 'ribbon', pins: cores, rows: 1, pitchMm: step, widthMm: round((cores + (flat === 'ffc' ? 1 : 0)) * step), depthMm: flat === 'ffc' ? 0.3 : 0.9, heightMm: 45, cores: colors, sizes: pitch ? 'user' : 'typical' }
        : { form: 'cable', widthMm: outer, depthMm: outer, heightMm: outer * 5, cores: colors, jacket, ...(shield ? { shield } : {}), sizes: given ? 'user' : 'typical' };
      const size = section ? `${cores}${earth ? 'G' : ' × '}${section} mm²` : awg ? `${cores} × AWG ${awg}` : `${cores} cores`;
      out.push({ ...base, mates: [], contacts: [], kind: 'cable', mpn, unit: 'm', package: 'by length', name: [maker, family, size].filter(Boolean).join(' '), description: [family, `${flat ? 'flat ' : ''}cable, ${size}`, shield ? 'screened' : '', given ? `outside ${given} mm` : ''].filter(Boolean).join(', '),
        specs: { ...common, cores, awg, crossSectionMm2: section, outerDiameterMm: flat ? null : given, pitchMm: flat ? step : null, kind: flat || (shield ? 'shielded-multicore' : 'multicore'), impedanceOhm: num(field('impedanceOhm')), bendRadius: field('bendRadius'), model } });
    }
    return out;
  }
  const contacts = [...root.querySelectorAll<HTMLElement>('[data-contact]')].map((row) => ({ ...proposal.contacts![Number(row.dataset.contact)]!, take: ticked(row, 'take') })), color = HEX[field('color').toLowerCase()];
  const series = [...root.querySelectorAll<HTMLElement>('[data-group]')].map((node) => {
    const form = value(node, 'form') as ModelForm, rows = Number(value(node, 'rows')) || 1, step = pitch || 2.54, usual = usualSizes(form, step, rows), depth = num(value(node, 'depth')), high = num(value(node, 'height')), mated = num(value(node, 'mated')), smd = ticked(node, 'smd');
    const items = [...node.querySelectorAll<HTMLElement>('[data-item]')].map((row) => {
      const mpn = value(row, 'mpn'), pins = Math.round(num(value(row, 'pins')) || 0), wide = num(value(row, 'width'));
      const model: PartModel = { form, pins, rows, pitchMm: step, widthMm: wide || round((Math.ceil(pins / rows) - 1) * step + usual.more), depthMm: depth || usual.depthMm, heightMm: high || usual.heightMm, ...(mated ? { matedMm: mated } : {}), ...(smd ? { smd } : {}), ...(color ? { color } : {}), ...(mountOf(form) === 'board' && !smd ? { tailMm: 3.2 } : {}), sizes: wide && depth && high ? 'user' : 'typical' };
      return { mpn, pins, take: ticked(row, 'take'), model };
    }).filter((item) => item.mpn && item.pins);
    return { id: node.dataset.group!, on: ticked(node, 'on'), form, rows, mate: value(node, 'mate'), items };
  });
  for (const one of series) if (one.on) for (const item of one.items) {
    if (!item.take) continue;
    const mount = mountOf(one.form), label = FORMS.find(([id]) => id === one.form)![1].replace(/ \(.*/, '').toLowerCase(), style = mount === 'cable' ? '' : `${item.model.smd ? 'SMT' : 'THT'} ${one.form === 'header-side' ? 'side entry' : 'top entry'}`;
    const mates = mount === 'board' ? series.filter((s) => s.id === one.mate) : series.filter((s) => s.mate === one.id);
    out.push({ ...base, kind: 'connector', mpn: item.mpn, name: item.mpn, description: [common.family, `${label}, ${item.pins} pins`, pitch ? `${pitch} mm pitch` : ''].filter(Boolean).join(', '), package: `${item.pins}-pin ${label}`,
      mates: mates.flatMap((s) => s.items.filter((i) => i.pins === item.pins).map((i) => i.mpn)), contacts: one.form === 'plug' ? contacts.map((c) => c.mpn) : [],
      specs: { ...common, pins: item.pins, rows: one.rows, pitchMm: pitch, gender: mount === 'cable' ? 'receptacle' : 'header', mount, ...(style ? { mountStyle: style } : {}), awgMin: num(field('awgMin')), awgMax: num(field('awgMax')), insulationMm: field('insulationMm'), model: item.model } });
  }
  for (const c of contacts) if (c.take) out.push({ ...base, mates: [], contacts: [], kind: 'contact', mpn: c.mpn, name: c.mpn, description: `${common.family} crimp contact, AWG ${c.awgMin}–${c.awgMax}`, specs: { ...common, awgMin: c.awgMin, awgMax: c.awgMax, insulationMm: c.insulationMm, model: { form: 'contact', widthMm: round((pitch || 2.5) * 0.68), depthMm: round((pitch || 2.5) * 0.8), heightMm: round(Math.max(4, (pitch || 2.5) * 2.6)), sizes: 'typical' } } });
  return out;
}

/** Opens the form; gives what the server answered after saving, or undefined when it was left. */
export async function importDialog<T>(modal: ModalManager, proposal: Proposal, name: string, save: (parts: NewPart[]) => Promise<T>): Promise<T | undefined> {
  const byHand = !name;
  return modal.open<T>({
    title: byHand ? (proposal.kind === 'cable' ? 'New cable' : 'New connector') : `Parts from ${name}`, subtitle: byHand ? 'Type the values from the maker’s document' : `${proposal.pages} page${proposal.pages === 1 ? '' : 's'} read`, size: 'large', dismissible: false, confirmLabel: 'Add to the library',
    body: importForm(proposal, byHand),
    onMount: ({ body, root }) => {
      const picture = body.querySelector<HTMLImageElement>('[data-look]')!, note = body.querySelector<HTMLElement>('[data-look-note]')!, confirm = root.querySelector<HTMLButtonElement>('[data-modal-confirm]')!;
      let view = 'iso', asked = 0, shown = '';
      const draw = async (): Promise<void> => {
        const parts = partsOf(body, proposal), open = body.querySelector<HTMLElement>('.import-group[data-group][open]'), first = open && [...open.querySelectorAll<HTMLElement>('[data-item]')].map((row) => value(row, 'mpn')), own = first ? parts.filter((p) => first.includes(p.mpn)) : parts;
        confirm.textContent = parts.length ? `Add ${parts.length} part${parts.length === 1 ? '' : 's'} to the library` : 'Add to the library';
        confirm.disabled = !parts.length;
        const part = own[Math.min(2, own.length - 1)] || parts[0], turn = asked += 1;
        if (!part) { note.textContent = proposal.kind === 'cable' ? 'Give an order number and the number of cores.' : 'Give an order number and the number of pins.'; picture.classList.add('none'); return; }
        const answer = await fetch('/api/parts/picture', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: part.specs.model, view, width: 760, height: 570 }) });
        if (turn !== asked) return;
        if (shown) URL.revokeObjectURL(shown);
        picture.classList.toggle('none', !answer.ok);
        if (answer.ok) { shown = URL.createObjectURL(await answer.blob()); picture.src = shown; }
        note.textContent = answer.ok ? `${part.mpn}${(part.specs.model as PartModel).sizes === 'typical' ? ': some sizes are only usual ones, so far.' : ''}` : 'These sizes do not make a body.';
      }, soon = debounce(() => void draw(), 250);
      body.addEventListener('input', soon);
      body.addEventListener('change', soon);
      body.addEventListener('toggle', soon, true);
      body.addEventListener('click', (event) => {
        const target = event.target as Element, chosen = target.closest<HTMLElement>('[data-view]'), add = target.closest('[data-add-row]');
        if (chosen) { view = chosen.dataset.view!; for (const other of body.querySelectorAll('[data-view]')) other.classList.toggle('active', other === chosen); void draw(); }
        if (add) {
          const rows = add.previousElementSibling!.querySelector('tbody')!, last = rows.lastElementChild as HTMLElement | null;
          rows.insertAdjacentHTML('beforeend', proposal.kind === 'cable' ? cableRow({ mpn: '', cores: last ? num(value(last, 'cores')) : 3, earth: last ? ticked(last, 'earth') : false, crossSectionMm2: last ? num(value(last, 'section')) : null, outerDiameterMm: null, awg: null, quote: '', page: 0 }) : itemRow({ mpn: '', pins: last ? (num(value(last, 'pins')) || 1) + 1 : 2, widthMm: null }));
          rows.lastElementChild!.querySelector<HTMLInputElement>('[data-in="mpn"]')!.focus();
        }
      });
      void draw();
    },
    onConfirm: async ({ body }) => {
      const parts = partsOf(body, proposal), twice = parts.map((p) => p.mpn).find((mpn, k, all) => all.indexOf(mpn) !== k);
      if (!parts.length) throw new Error('Give at least one part an order number and its number of pins or cores.');
      if (twice) throw new Error(`${twice} is there twice.`);
      return save(parts);
    },
  });
}
