/** The studio's side of drawing sets: sheets, device tags, cabinet parts, cables with tags, lists and numbering. */
import { ComponentBuilder, type ComponentNode, type EditorDocument, type HarnessEditorEngine, type Point, type SelectionRef, type Side } from '../vendor/editor-core/index.js';
import type { StudioApi } from './api.js';
import { escapeAttribute, escapeHtml, fieldRow, query, selectControl, textControl } from './dom.js';
import { toast, type ModalManager } from './modal.js';
import { ROLES, cableTag, deviceName, natural, parseTag, plantOf, plcAddress, sheetOf, tagOf, type Contact, type PlantData, type Renumbered, type Report, type Role, type SheetData, type Target } from './plant.js';
import { PLATE_RULES, type PlateRules, type RailDevice } from './workbench.js';
import type { LibraryCable, PageSummary, ViewKind, WorkspacePayload } from './types.js';

export interface Overview { reports: Report[]; notes: Record<string, Record<string, { text: string; to: Target[] }>>; devices: Array<{ tag: string; name: string; role: Role; partNumber: string; what: string; pins: number; places: Target[] }>; links: string[]; cables: string[] }
interface MenuItem { label?: string; icon?: string; disabled?: boolean; separator?: boolean; action?: () => void | Promise<void> }
export interface PlantHost {
  api: StudioApi; modal: ModalManager;
  engine(): HarnessEditorEngine;
  workspace(): WorkspacePayload;
  cables(): LibraryCable[];
  save(): Promise<void>;
  adopt(workspace: WorkspacePayload, message: string): Promise<void>;
  open(page: PageSummary): Promise<void>;
  select(items: SelectionRef[]): void;
  center(): void;
  middle(): Point;
  notes(notes: Record<string, { text: string }>): void;
  status(message: string, kind?: 'info' | 'success' | 'warning' | 'error'): void;
  download(format: string): void;
  changed(): void;
}
type CabinetKind = 'terminal' | 'plc' | 'relay' | 'contact' | 'link';
const KINDS: Array<{ value: CabinetKind; label: string }> = [{ value: 'terminal', label: 'Terminal strip' }, { value: 'plc', label: 'PLC card' }, { value: 'relay', label: 'Relay or contactor with contacts' }, { value: 'contact', label: 'Contact of a device' }, { value: 'link', label: 'Interruption point (goes on at another sheet)' }];
let serial = 0;
const newId = (kind: string): string => `${kind}-${crypto.randomUUID?.() || `${Date.now().toString(36)}-${serial += 1}`}`;

/** "1-2-3, 5..8": groups of terminals bridged to each other. */
export function parseBridges(value: string): string[][] {
  return value.split(/[,;]/).map((group) => group.trim().split(/\s*-\s*|\s+/).filter(Boolean).flatMap((item) => {
    const range = /^(\d+)\.\.(\d+)$/.exec(item);
    if (!range) return [item];
    const from = Number(range[1]), to = Math.min(Number(range[2]), from + 500);
    return Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => String(from + index));
  })).filter((group) => group.length > 1);
}
export const bridgesText = (groups: readonly string[][]): string => groups.map((group) => group.join('-')).join(', ');

interface PinInput { label: string; side: Side; function?: string; detail?: string }
function cabinetPart(name: string, subtitle: string, kind: ComponentNode['kind'], at: Point, pins: PinInput[], electrical: PlantData): ComponentNode {
  const id = newId('component');
  const builder = new ComponentBuilder(id, name, kind).at(at.x, at.y).withLabels({ title: name, subtitle });
  for (const side of ['west', 'east', 'north', 'south'] as Side[]) {
    const here = pins.filter((pin) => pin.side === side);
    if (!here.length) continue;
    builder.addBank({ id: `${id}:bank:${side}`, side, flow: 'forward', rowGap: 2, edgePadding: 12, collapseEmpty: false });
    here.forEach((pin, index) => builder.addPort({ id: `${id}:port:${side}:${index + 1}`, label: pin.label, function: pin.function, detail: pin.detail, side, bankId: `${id}:bank:${side}`, electricalClass: 'passive', connectionPolicy: { maximumConnections: electrical.role === 'link' ? 20 : 2, allowSelfConnection: false } }));
  }
  const component = builder.build();
  component.metadata = { ...(component.metadata || {}), electrical };
  return component;
}
const upFrom = (address: string, count: number): string[] => {
  const first = plcAddress(address);
  if (!first) throw new Error('Type the first address like I0.0, Q4.0 or IW64.');
  const size = /^.[BWD]/.exec(first.text)?.[0].slice(1) || '';
  return Array.from({ length: count }, (_, index) => { const bit = first.bit + index * first.bits; return `${first.input ? 'I' : 'Q'}${size}${Math.floor(bit / 8)}${size ? '' : `.${bit % 8}`}`; });
};
export interface CabinetInput { kind: CabinetKind; name: string; count: number; first: number; address: string; open: number; closed: number; contact: Contact; side: Side }
/** The parts of one insertion: a relay is its coil and each contact on its own, to be moved to where they work. */
export function cabinetParts(input: CabinetInput, at: Point): ComponentNode[] {
  const name = input.name.trim().replace(/^-+/, '');
  if (!name) throw new Error('Type a name.');
  const count = Math.max(1, Math.min(200, Math.round(input.count) || 1)), first = Math.max(0, Math.round(input.first) || 0);
  if (input.kind === 'terminal') return [cabinetPart(name, 'Terminal strip', 'terminal-point', at, Array.from({ length: count }, (_, index) => String(first + index)).flatMap((label) => [{ label, side: 'west' as Side }, { label, side: 'east' as Side }]), { role: 'terminal' })];
  if (input.kind === 'plc') return [cabinetPart(name, plcAddress(input.address)?.input ? 'PLC inputs' : 'PLC outputs', 'device', at, upFrom(input.address, count).map((address, index) => ({ label: String(first + index), side: 'east' as Side, function: address })), { role: 'plc' })];
  if (input.kind === 'link') return [cabinetPart(name, 'Interruption point', 'terminal-point', at, [{ label: '1', side: input.side }], { role: 'link' })];
  const contact = (type: Contact, number: number, x: number): ComponentNode => cabinetPart(name, type === 'NO' ? 'Contact, normally open' : type === 'NC' ? 'Contact, normally closed' : 'Changeover contact', 'device', { x: at.x + x, y: at.y },
    type === 'CO' ? [{ label: `${number}1`, side: 'west' }, { label: `${number}2`, side: 'east' }, { label: `${number}4`, side: 'east' }] : [{ label: `${number}${type === 'NO' ? 3 : 1}`, side: 'west' }, { label: `${number}${type === 'NO' ? 4 : 2}`, side: 'east' }], { role: 'part', contact: type });
  if (input.kind === 'contact') return [contact(input.contact || 'NO', first || 1, 0)];
  const open = Math.max(0, Math.min(12, Math.round(input.open) || 0)), closed = Math.max(0, Math.min(12, Math.round(input.closed) || 0));
  return [cabinetPart(name, 'Coil', 'device', at, [{ label: 'A1', side: 'west' }, { label: 'A2', side: 'east' }], { role: 'device' }),
    ...Array.from({ length: open + closed }, (_, index) => contact(index < open ? 'NO' : 'NC', index + 1, (index + 1) * 200))];
}

export class PlantView {
  public overview: Overview | null = null;
  private chosen = 'contents';
  private asked = 0;
  private error = '';

  public constructor(private readonly host: PlantHost) {}

  private get document(): EditorDocument { return this.host.engine().document as EditorDocument; }
  private get place(): { modelId: string; pageId: string; viewKind: ViewKind } {
    const state = this.host.workspace().workspace;
    return { modelId: state.activeModelId || '', pageId: state.activePageId || '', viewKind: state.activeViewKind as ViewKind };
  }
  private get sheets(): PageSummary[] { const { modelId, viewKind } = this.place; return this.host.workspace().pages.filter((page) => page.modelId === modelId && page.viewKind === viewKind); }
  private get isPlan(): boolean { return this.host.workspace().models.find((model) => model.id === this.place.modelId)?.kind === 'plan'; }

  /** After each save and on each sheet: the lists of all sheets, and what stands under the parts of this one. */
  public async refresh(): Promise<void> {
    const ask = this.asked += 1, { modelId, viewKind, pageId } = this.place;
    try {
      const overview = await this.host.api.get<Overview>(`/api/project/plant?modelId=${encodeURIComponent(modelId)}&viewKind=${viewKind}`);
      if (ask !== this.asked) return;
      this.overview = overview;
      this.error = '';
      this.host.notes(overview.notes[pageId] || {});
    } catch (error) {
      if (ask !== this.asked) return;
      this.error = error instanceof Error ? error.message : String(error);
    }
    this.host.changed();
  }
  /** Names other sheets use, so that a new part does not become one of theirs. */
  public namesInUse(): string[] { return [...(this.overview?.devices.map((device) => device.name) || []), ...(this.overview?.links || [])]; }
  private freeName(letters: string, more: Iterable<string> = []): string {
    const used = new Set([...this.namesInUse(), ...this.document.componentOrder.map((id) => deviceName(this.document.components[id]!)), ...more]);
    let number = 1;
    while (used.has(`${letters}${number}`)) number += 1;
    return `${letters}${number}`;
  }

  public async goTo(target: Target): Promise<void> {
    const page = this.host.workspace().pages.find((item) => item.id === target.pageId);
    if (!page) return;
    if (page.id !== this.place.pageId) await this.host.open(page);
    const item: SelectionRef | null = target.componentId ? { kind: 'component', id: target.componentId } : target.wireId ? { kind: 'wire', id: target.wireId } : null;
    if (!item || !(target.componentId ? this.document.components[target.componentId] : this.document.wires[target.wireId!])) return;
    this.host.select([item]);
    this.host.center();
  }
  public partners(componentId: string): Target[] { return this.overview?.notes[this.place.pageId]?.[componentId]?.to || []; }
  public partnerMenu(componentId: string): MenuItem[] {
    const pages = this.sheets.map((page) => page.id);
    return this.partners(componentId).slice(0, 8).map((target) => ({ label: `Go to ${target.pins || 'its other part'} on sheet ${pages.indexOf(target.pageId) + 1}`, icon: '↪', action: () => this.goTo(target) }));
  }

  /** "Move to sheet 2": a contact goes where it works. */
  public moveMenu(ids: string[]): MenuItem[] {
    const { modelId, viewKind, pageId } = this.place;
    return this.sheets.length < 2 ? [] : this.sheets.map((page, index) => ({ page, index })).filter(({ page }) => page.id !== pageId).slice(0, 12).map(({ page, index }) => ({
      label: `Move to sheet ${index + 1} ${page.name}`, icon: '⇥', action: async () => {
        const chosen = new Set(ids), end = (item: { kind: string; componentId?: string }): boolean => item.kind === 'port' && chosen.has(item.componentId || '');
        const cut = this.document.wireOrder.filter((id) => { const wire = this.document.wires[id]!; return end(wire.source) !== end(wire.target); }).length;
        if (cut && !await this.host.modal.open<boolean>({ title: `${cut} wire${cut === 1 ? '' : 's'} would be removed`, size: 'small', confirmLabel: 'Move and remove', body: '<p>They go from these parts to parts that stay here. To keep the connection, put an interruption point of the same name on both sheets.</p>', onConfirm: () => true })) return;
        try {
          await this.host.save();
          const { workspace } = await this.host.api.post<{ workspace: WorkspacePayload }>('/api/project/plant/move', { modelId, viewKind, pageId, toPageId: page.id, componentIds: ids });
          await this.host.adopt(workspace, `Moved to sheet ${index + 1}.`);
        } catch (error) { toast('Not moved', error instanceof Error ? error.message : String(error), 'error'); }
      },
    }));
  }

  // --- the sheets ---------------------------------------------------------------------------------------------------
  public tabName(page: PageSummary, plain: string): string {
    const same = this.host.workspace().pages.filter((item) => item.modelId === page.modelId && item.viewKind === page.viewKind);
    return same.length < 2 ? plain : `${same.indexOf(page) + 1} ${page.name}`;
  }
  public tabMenu(page: PageSummary): MenuItem[] {
    const all = this.host.workspace(), same = all.pages.filter((item) => item.modelId === page.modelId && item.viewKind === page.viewKind), at = same.indexOf(page);
    const send = async (work: () => Promise<WorkspacePayload>, message: string): Promise<void> => {
      try { await this.host.save(); await this.host.adopt(await work(), message); } catch (error) { toast('Sheet not changed', error instanceof Error ? error.message : String(error), 'error'); }
    };
    const path = `/api/project/pages/${encodeURIComponent(page.id)}`;
    return [
      { label: 'Sheet properties…', icon: '≡', action: async () => { await this.host.open(page); await this.sheetDialog(page); } },
      { label: 'New sheet…', icon: '＋', disabled: !this.isPlan, action: () => this.newSheet(page) },
      { label: 'Copy this sheet…', icon: '⧉', disabled: !this.isPlan, action: () => this.newSheet(page, true) },
      { separator: true },
      { label: 'Move left', icon: '←', disabled: at < 1, action: () => send(() => this.host.api.patch(path, { move: -1 }), 'Sheet moved.') },
      { label: 'Move right', icon: '→', disabled: at === same.length - 1, action: () => send(() => this.host.api.patch(path, { move: 1 }), 'Sheet moved.') },
      { separator: true },
      { label: 'Remove this sheet', icon: '⌫', disabled: same.length < 2, action: () => send(() => this.host.api.delete(path), `${page.name} removed. A right click on a sheet tab brings it back.`) },
      ...(all.removedPages || []).filter((item) => item.modelId === page.modelId).slice(0, 6).map((item) => ({ label: `Bring back ${item.name}`, icon: '↺', action: () => send(() => this.host.api.patch(`/api/project/pages/${encodeURIComponent(item.id)}`, { restore: true }), `${item.name} is back.`) })),
    ];
  }
  private sheetFields(name: string, data: SheetData): string {
    return `<div class="form-grid">${fieldRow('Name', textControl('sheet-name', name, { placeholder: 'e.g. Motor control' }))}${fieldRow('Plant  =', textControl('sheet-plant', data.plant || '', { placeholder: 'e.g. PUMP1' }))}${fieldRow('Location  +', textControl('sheet-location', data.location || '', { placeholder: 'e.g. CAB1' }))}${fieldRow('Description', textControl('sheet-description', data.description || ''))}</div>
      <div class="callout">Plant and location hold for every device of the sheet that does not say its own.</div>`;
  }
  private readSheet(root: HTMLElement): { name: string; sheet: SheetData } {
    const value = (id: string): string => query<HTMLInputElement>(`#${id}`, root).value.trim();
    const sheet = { plant: value('sheet-plant').replace(/^=/, ''), location: value('sheet-location').replace(/^\+/, ''), description: value('sheet-description') };
    if (/[=+\-:\s]/.test(sheet.plant + sheet.location)) throw new Error('Plant and location take letters, digits, dots and underscores only.');
    return { name: value('sheet-name'), sheet };
  }
  public async newSheet(page?: PageSummary, copy = false): Promise<void> {
    if (!this.isPlan) { this.host.status('An assembly keeps its two sheets. Add sheets to its plan.', 'warning'); return; }
    await this.host.save();
    const from = page || this.sheets.find((item) => item.id === this.place.pageId);
    const made = await this.host.modal.open<WorkspacePayload>({
      title: copy ? `Copy ${from?.name}` : 'New sheet', subtitle: copy ? 'All parts and wires are new ones. Give the copy its own plant or location, and the device tags stay different.' : undefined, confirmLabel: 'Add sheet', size: 'small',
      body: this.sheetFields('', from?.id === this.place.pageId ? { ...sheetOf(this.document), description: '' } : {}),
      onConfirm: ({ body }) => {
        const { name, sheet } = this.readSheet(body);
        return this.host.api.post<WorkspacePayload>('/api/project/pages', { modelId: from?.modelId || this.place.modelId, viewKind: from?.viewKind || this.place.viewKind, name, sheet, ...(copy ? { copyOf: from?.id } : {}) });
      },
    });
    if (made) await this.host.adopt(made, 'Sheet added.');
  }
  public async sheetDialog(page: PageSummary): Promise<void> {
    const done = await this.host.modal.open<{ name: string; sheet: SheetData }>({ title: 'Sheet properties', size: 'small', body: this.sheetFields(page.name, sheetOf(this.document)), confirmLabel: 'Apply', onConfirm: ({ body }) => this.readSheet(body) });
    if (!done) return;
    this.setSheet(done.sheet);
    try {
      await this.host.save();
      if (done.name && done.name !== page.name) await this.host.adopt(await this.host.api.patch<WorkspacePayload>(`/api/project/pages/${encodeURIComponent(page.id)}`, { name: done.name }), 'Sheet renamed.');
    } catch (error) { toast('Sheet not renamed', error instanceof Error ? error.message : String(error), 'error'); }
  }
  private setSheet(sheet: SheetData): void {
    this.host.engine().execute('Sheet properties', (draft) => { draft.metadata = { ...(draft.metadata || {}), sheet: { ...sheetOf(draft as EditorDocument), ...sheet } }; });
  }
  public sheetSection(): string {
    const sheet = sheetOf(this.document);
    return `<section class="panel-section"><div class="panel-section-header">Sheet</div><div class="panel-section-body form-grid">${fieldRow('Plant  =', textControl('sheet-inline-plant', sheet.plant))}${fieldRow('Location  +', textControl('sheet-inline-location', sheet.location))}${fieldRow('Description', textControl('sheet-inline-description', sheet.description))}</div></section>`;
  }
  public takeSheetField(id: string, value: string): boolean {
    const field = /^sheet-inline-(plant|location|description)$/.exec(id)?.[1];
    if (!field) return false;
    const text = value.trim().replace(field === 'plant' ? /^=/ : field === 'location' ? /^\+/ : /^$/, '');
    if (field !== 'description' && /[=+\-:\s]/.test(text)) this.host.status('Plant and location take letters, digits, dots and underscores only.', 'warning');
    else this.setSheet({ [field]: text });
    return true;
  }

  // --- the device ---------------------------------------------------------------------------------------------------
  public deviceSection(component: Readonly<ComponentNode>): string {
    const data = plantOf(component), links = this.partners(component.id), pages = this.sheets.map((page) => page.id);
    return `<section class="panel-section"><div class="panel-section-header">Device tag</div><div class="panel-section-body form-grid">
      ${fieldRow('Whole tag', textControl('plant-tag', data.role === 'link' ? deviceName(component) : tagOf(component, this.document)), { title: '=plant +location -device. What is not typed comes from the sheet.' })}
      ${fieldRow('It is a', selectControl('plant-role', data.role, ROLES.map(([value, label]) => ({ value, label }))))}
      ${data.role === 'part' ? fieldRow('Contact', selectControl('plant-contact', data.contact || '', [{ value: '', label: 'not a contact' }, { value: 'NO', label: 'Normally open' }, { value: 'NC', label: 'Normally closed' }, { value: 'CO', label: 'Changeover' }])) : ''}
      ${data.role === 'terminal' ? fieldRow('Bridges', textControl('plant-bridges', bridgesText(data.jumpers!), { placeholder: '1-2-3, 5..8' }), { title: 'Terminals bridged to each other: 1-2-3, 5..8' }) : ''}
      ${links.length ? `<div class="button-row">${links.slice(0, 6).map((target, index) => `<button class="secondary-button" data-plant-go="${index}">Go to ${escapeHtml(target.pins ? `${target.pins} ` : '')}/${pages.indexOf(target.pageId) + 1}</button>`).join('')}</div>` : ''}
    </div></section>`;
  }
  /** Role, plant and location go to every selected part; the name only to the one on show. */
  public takeDeviceField(componentId: string, id: string, value: string): boolean {
    if (!id.startsWith('plant-')) return false;
    const engine = this.host.engine(), sheet = sheetOf(this.document);
    const ids = [...new Set([componentId, ...engine.selection.items.filter((item) => item.kind === 'component').map((item) => item.id)])];
    const change = (list: string[], mutate: (component: ComponentNode, data: PlantData) => void): void => {
      engine.execute('Device tag', (draft, impact) => {
        for (const key of list) {
          const component = draft.components[key] as ComponentNode | undefined;
          if (!component) continue;
          const data: PlantData = { ...plantOf(component) };
          mutate(component, data);
          component.metadata = { ...(component.metadata || {}), electrical: Object.fromEntries(Object.entries(data).filter(([, item]) => (Array.isArray(item) ? item.length : item))) };
          impact.changedComponents.push(key);
        }
      });
    };
    if (id === 'plant-tag') {
      const tag = parseTag(value);
      if (!tag?.device || tag.pin) { this.host.status('A tag looks like =PUMP1+CAB1-K3.', 'warning'); this.host.changed(); return true; }
      const old = plantOf(this.document.components[componentId]!);
      const plant = tag.plant === sheet.plant ? '' : tag.plant, location = tag.location === sheet.location ? '' : tag.location;
      if (old.role !== 'link' && (plant !== old.plant || location !== old.location) && ids.length > 1) change(ids, (_, data) => { data.plant = plant; data.location = location; });
      change([componentId], (component, data) => {
        if (old.role !== 'link') { data.plant = plant; data.location = location; }
        if (component.labels.title === component.designator) component.labels.title = tag.device;
        component.designator = tag.device;
      });
    } else if (id === 'plant-role') change(ids, (_, data) => { data.role = value as Role; });
    else if (id === 'plant-contact') change(ids, (_, data) => { data.contact = value as Contact; });
    else if (id === 'plant-bridges') {
      const labels = new Set(this.document.components[componentId]!.ports.map((port) => port.label)), groups = parseBridges(value), wrong = groups.flat().filter((label) => !labels.has(label));
      if (wrong.length) this.host.status(`There is no terminal ${wrong[0]} on this strip.`, 'warning');
      else change([componentId], (_, data) => { data.jumpers = groups; });
    }
    return true;
  }

  // --- new parts ----------------------------------------------------------------------------------------------------
  public async insertDialog(kind: CabinetKind = 'terminal', at?: Point): Promise<void> {
    await this.host.save().catch(() => undefined);
    if (!this.overview) await this.refresh();
    const devices = [...new Set((this.overview?.devices || []).filter((device) => device.role === 'device').map((device) => device.name))].sort(natural);
    const names: Record<CabinetKind, () => string> = { terminal: () => this.freeName('X'), plc: () => this.freeName('A'), relay: () => this.freeName('K'), contact: () => { const primary = this.host.engine().selection.primary; return primary?.kind === 'component' ? deviceName(this.document.components[primary.id]!) : devices.find((name) => /^K/.test(name)) || devices[0] || ''; }, link: () => this.overview?.links[0] || '24V' };
    const number = (id: string, label: string, value: number, of: CabinetKind[]): string => `<div data-for="${of.join(' ')}">${fieldRow(label, textControl(id, value, { type: 'number', min: 0, step: 1 }))}</div>`;
    const parts = await this.host.modal.open<ComponentNode[]>({
      title: 'Cabinet part', confirmLabel: 'Place', size: 'small',
      body: `<div class="form-grid">${fieldRow('Part', selectControl('cab-kind', kind, KINDS))}${fieldRow('Name', textControl('cab-name', names[kind]()))}
        <datalist id="cab-names"></datalist>
        ${number('cab-count', 'How many', 8, ['terminal', 'plc'])}${number('cab-first', 'First number', 1, ['terminal', 'plc', 'contact'])}
        <div data-for="plc">${fieldRow('First address', textControl('cab-address', 'I0.0', { placeholder: 'I0.0, Q4.0, IW64' }))}</div>
        ${number('cab-open', 'Normally open', 2, ['relay'])}${number('cab-closed', 'Normally closed', 0, ['relay'])}
        <div data-for="contact">${fieldRow('Contact', selectControl('cab-contact', 'NO', [{ value: 'NO', label: 'Normally open' }, { value: 'NC', label: 'Normally closed' }, { value: 'CO', label: 'Changeover' }]))}</div>
        <div data-for="link">${fieldRow('Wire on its', selectControl('cab-side', 'west', [{ value: 'west', label: 'left' }, { value: 'east', label: 'right' }]))}</div></div>
        <div class="callout" id="cab-about"></div>`,
      onMount: ({ body }) => {
        const about: Record<CabinetKind, string> = { terminal: 'Each terminal has its inner side on the left and its outer side on the right.', plc: 'One pin per address. Type what a channel does into the pin’s Detail field.', relay: 'The coil and each contact are parts of their own: a right click moves one to the sheet where it works.', contact: 'It belongs to the device of this name, on whatever sheet that is.', link: 'Points of the same name are connected, over all sheets.' };
        const select = query<HTMLSelectElement>('#cab-kind', body), name = query<HTMLInputElement>('#cab-name', body), list = query<HTMLDataListElement>('#cab-names', body);
        const show = (): void => {
          const chosen = select.value as CabinetKind;
          body.querySelectorAll<HTMLElement>('[data-for]').forEach((element) => { element.hidden = !element.dataset.for!.split(' ').includes(chosen); });
          list.innerHTML = (chosen === 'contact' ? devices : chosen === 'link' ? this.overview?.links || [] : []).map((item) => `<option value="${escapeAttribute(item)}"></option>`).join('');
          if (chosen === 'contact' || chosen === 'link') name.setAttribute('list', 'cab-names'); else name.removeAttribute('list');
          query('#cab-about', body).textContent = about[chosen];
        };
        select.addEventListener('change', () => { name.value = names[select.value as CabinetKind](); show(); });
        show();
      },
      onConfirm: ({ body }) => {
        const value = (id: string): string => query<HTMLInputElement>(`#${id}`, body).value;
        const chosen = value('cab-kind') as CabinetKind, name = value('cab-name').trim();
        if (['terminal', 'plc', 'relay'].includes(chosen) && names[chosen]() !== name && this.taken(name)) throw new Error(`${name} is a device already. Use a free name, or insert a contact of it.`);
        return cabinetParts({ kind: chosen, name, count: Number(value('cab-count')), first: Number(value('cab-first')), address: value('cab-address'), open: Number(value('cab-open')), closed: Number(value('cab-closed')), contact: value('cab-contact') as Contact, side: value('cab-side') as Side }, at || this.host.middle());
      },
    });
    if (!parts) return;
    this.host.engine().execute('Insert cabinet part', (draft, impact) => { for (const part of parts) { draft.components[part.id] = part; draft.componentOrder.push(part.id); impact.changedComponents.push(part.id); } });
    this.host.select(parts.map((part) => ({ kind: 'component', id: part.id })));
    this.host.status(`${deviceName(parts[0]!)} placed.`, 'success');
  }
  private taken(name: string): boolean {
    const tag = tagOf({ designator: name, id: name, metadata: {} } as unknown as ComponentNode, this.document);
    return Boolean(this.overview?.devices.some((device) => device.tag === tag)) || this.document.componentOrder.some((id) => tagOf(this.document.components[id]!, this.document) === tag);
  }

  // --- cables -------------------------------------------------------------------------------------------------------
  public async cableDialog(wireIds: string[]): Promise<void> {
    const wires = wireIds.map((id) => this.document.wires[id]!).filter(Boolean).sort((a, b) => (a.route?.points?.[0]?.y || 0) - (b.route?.points?.[0]?.y || 0));
    if (!wires.length) return;
    const used = new Set([...(this.overview?.cables || []), ...this.document.wireOrder.map((id) => cableTag(this.document.wires[id]!)).filter(Boolean)]);
    let number = 1;
    while (used.has(`W${number}`)) number += 1;
    const types = [...this.host.cables()].sort((a, b) => Number(a.definition.cores.length < wires.length) - Number(b.definition.cores.length < wires.length) || a.definition.cores.length - b.definition.cores.length || natural(a.name, b.name));
    const done = await this.host.modal.open<{ tag: string; type: LibraryCable }>({
      title: `Cable of ${wires.length} wire${wires.length === 1 ? '' : 's'}`, confirmLabel: 'Make cable', size: 'small',
      body: `<div class="form-grid">${fieldRow('Cable tag', textControl('cable-tag', cableTag(wires[0]!) || `W${number}`))}${fieldRow('Type', selectControl('cable-type', types[0]?.id || '', types.map((item) => ({ value: item.id, label: `${item.definition.cores.length} × ${item.name}` }))))}</div><div class="callout">The cores are given to the wires from top to bottom, with their colours and size.</div>`,
      onConfirm: ({ body }) => {
        const tag = query<HTMLInputElement>('#cable-tag', body).value.trim(), type = types.find((item) => item.id === query<HTMLSelectElement>('#cable-type', body).value);
        if (!tag) throw new Error('Type a tag, such as W1.');
        if (!type) throw new Error('Choose a cable type. New ones are added in the Library.');
        if (type.definition.cores.length < wires.length) throw new Error(`${type.name} has ${type.definition.cores.length} cores for ${wires.length} wires.`);
        return { tag, type };
      },
    });
    if (!done) return;
    const { tag, type } = done;
    this.host.engine().execute('Make cable', (draft, impact) => {
      wires.forEach(({ id }, index) => {
        const wire = draft.wires[id], core = type.definition.cores[index]!;
        if (!wire) return;
        wire.kind = 'cable-core';
        wire.style.pattern = core.stripe ? { kind: 'stripe', base: core.color, stripe: core.stripe, stripeWidth: Math.max(1, wire.style.width * 0.32), repeat: 14 } : { kind: 'solid', color: core.color };
        wire.metadata = { ...(wire.metadata || {}), cableTag: tag, cableDefinitionId: type.id, cableName: type.name, cablePartNumber: type.partNumber, cableCoreId: core.id, cableCoreLabel: core.label, cableCores: type.definition.cores.length, gaugeAwg: core.gaugeAwg, crossSectionMm2: core.crossSectionMm2 };
        impact.reroutedWires.push(id);
      });
    });
    this.host.status(`${tag}: ${wires.length} of ${type.definition.cores.length} cores used.`, 'success');
  }

  // --- the mounting plate -------------------------------------------------------------------------------------------
  /** Sizes are only what such parts usually have: the person types those of the data sheet. */
  public async plateDialog(there: ReadonlySet<string>): Promise<{ devices: RailDevice[]; rules: PlateRules } | undefined> {
    await this.refresh();
    const pageId = this.place.pageId, devices = (this.overview?.devices || []).filter((device) => !there.has(device.tag)).sort((a, b) => a.role.localeCompare(b.role) || natural(a.tag, b.tag));
    if (!devices.length) { this.host.status('Every device of the drawing set is on the bench already.', 'info'); return undefined; }
    const usual = (device: Overview['devices'][number]): [number, number, number] => (device.role === 'terminal' ? [Number((device.pins * 5.2 + 12).toFixed(1)), 48, 45] : device.role === 'plc' ? [35, 125, 120] : /^K/.test(device.name) ? [device.pins > 6 ? 45 : 18, 90, 65] : /^F/.test(device.name) ? [18, 85, 70] : [45, 90, 60]);
    const number = (key: string, value: number): string => `<input class="number-control" type="number" min="0.1" step="any" data-size="${key}" value="${value}" aria-label="${key}" />`;
    return this.host.modal.open<{ devices: RailDevice[]; rules: PlateRules }>({
      title: 'Mounting plate', subtitle: 'Devices of all sheets, on 35 mm rails', size: 'large', confirmLabel: 'Put on the bench',
      body: `<div class="form-grid">${fieldRow('Plate width mm', textControl('plate-width', PLATE_RULES.widthMm, { type: 'number', min: 50, step: 10 }))}${fieldRow('Free above and below a row mm', textControl('plate-gap', PLATE_RULES.rowGapMm, { type: 'number', min: 0, step: 5 }))}</div>
        <div class="callout">The sizes are only usual ones for such parts. Type those of your parts before you trust the plate or a cable length.</div>
        <table class="data-table"><thead><tr><th></th><th>Device</th><th>What it is</th><th>Width</th><th>Height</th><th>Depth</th></tr></thead><tbody>${devices.map((device, index) => { const [width, height, depth] = usual(device); return `<tr data-plate="${index}"><td><input type="checkbox" checked aria-label="Take ${escapeAttribute(device.tag)}" /></td><td>${escapeHtml(device.tag)}</td><td>${escapeHtml(device.partNumber || device.what)}</td><td>${number('width', width)}</td><td>${number('height', height)}</td><td>${number('depth', depth)}</td></tr>`; }).join('')}</tbody></table>`,
      onConfirm: ({ body }) => {
        const chosen = [...body.querySelectorAll<HTMLElement>('[data-plate]')].filter((row) => query<HTMLInputElement>('input[type=checkbox]', row).checked).map((row) => {
          const device = devices[Number(row.dataset.plate)]!, size = (key: string): number => Number(query<HTMLInputElement>(`[data-size="${key}"]`, row).value);
          return { tag: device.tag, name: device.name, widthMm: size('width'), heightMm: size('height'), depthMm: size('depth'), components: device.places.filter((place) => place.pageId === pageId).map((place) => place.componentId!) };
        });
        if (!chosen.length) throw new Error('Choose at least one device.');
        const rules = { ...PLATE_RULES, widthMm: Number(query<HTMLInputElement>('#plate-width', body).value), rowGapMm: Number(query<HTMLInputElement>('#plate-gap', body).value) };
        const wide = chosen.find((device) => device.widthMm > rules.widthMm - 2 * rules.edgeMm);
        if (wide) throw new Error(`${wide.name} is wider than a rail of this plate.`);
        if (chosen.some((device) => !(device.widthMm > 0 && device.heightMm > 0 && device.depthMm > 0))) throw new Error('Every device needs a width, a height and a depth.');
        return { devices: chosen, rules };
      },
    });
  }

  // --- lists --------------------------------------------------------------------------------------------------------
  public render(root: HTMLElement): void {
    if (!this.overview) { root.innerHTML = `<div class="panel-empty">${escapeHtml(this.error || 'Reading the sheets…')}</div>`; return; }
    const { reports } = this.overview, report = reports.find((item) => item.id === this.chosen) || reports[0]!;
    const top = root.scrollTop;
    root.innerHTML = `<div class="cabling-bar plant-bar">${reports.map((item) => `<button class="plant-list${item === report ? ' active' : ''}" data-plant-list="${item.id}">${escapeHtml(item.title)}${item.id === 'checks' && item.rows.length ? ` <span class="badge">${item.rows.length}</span>` : ''}</button>`).join('')}
      <span class="plant-tools"><button class="secondary-button" data-plant-do="number">Number…</button><button class="secondary-button" data-plant-do="csv">CSV</button><button class="secondary-button" data-plant-do="book" title="All sheets with title block and all lists, in one file to print">Drawing set</button></span></div>
      <table class="data-table"><thead><tr>${report.columns.map((column) => `<th>${escapeHtml(column)}</th>`).join('')}</tr></thead><tbody>${report.rows.map((row, index) => `<tr class="problem-row" data-plant-row="${index}">${row.cells.map((cell, column) => `<td${row.level && !column ? ` class="severity-${row.level}"` : ''}>${escapeHtml(cell)}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${report.columns.length}" class="panel-empty">${report.id === 'checks' ? 'Nothing found.' : `${escapeHtml(report.about)} There is nothing to list yet.`}</td></tr>`}</tbody></table>`;
    root.scrollTop = top;
  }
  public async click(target: Element): Promise<boolean> {
    const list = target.closest<HTMLElement>('[data-plant-list]')?.dataset.plantList;
    if (list) { this.chosen = list; this.host.changed(); return true; }
    const report = this.overview?.reports.find((item) => item.id === this.chosen);
    const row = target.closest<HTMLElement>('[data-plant-row]')?.dataset.plantRow;
    if (row !== undefined) { const at = report?.rows[Number(row)]?.at; if (at) await this.goTo(at); return true; }
    const work = target.closest<HTMLElement>('[data-plant-do]')?.dataset.plantDo;
    if (!work) return false;
    await this.host.save();
    if (work === 'number') await this.numberDialog();
    if (work === 'book') this.host.download('plant-book-html');
    if (work === 'csv') { if (this.chosen === 'contents') this.host.status('Choose a list first; the contents are part of the drawing set.', 'warning'); else this.host.download(`plant-${this.chosen}-csv`); }
    return true;
  }
  public async numberDialog(): Promise<void> {
    await this.host.save();
    const { modelId, viewKind } = this.place;
    const made = await this.host.modal.open<WorkspacePayload>({
      title: 'Number over all sheets', confirmLabel: 'Number', size: 'normal',
      body: `<div class="form-grid">${fieldRow('What', selectControl('number-what', 'wires', [{ value: 'wires', label: 'Wires: one number per potential' }, { value: 'devices', label: 'Devices: per letter, in sheet order' }]))}${fieldRow('Start at', textControl('number-start', 1, { type: 'number', min: 0, step: 1 }))}${fieldRow('Step', textControl('number-step', 1, { type: 'number', min: 1, step: 1 }))}
        <div data-for="wires">${fieldRow('Only wires without a number', '<input id="number-empty" type="checkbox" class="form-control" />')}${fieldRow('Named potentials keep their name', '<input id="number-names" type="checkbox" class="form-control" checked />')}</div></div>
        <div id="number-preview" class="compact-table-wrap"></div>`,
      onMount: ({ body, setError }) => {
        let asked = 0;
        const preview = async (): Promise<void> => {
          const ask = asked += 1;
          query<HTMLElement>('[data-for="wires"]', body).hidden = query<HTMLSelectElement>('#number-what', body).value !== 'wires';
          try {
            const { changes } = await this.host.api.post<{ changes: Renumbered[] }>('/api/project/plant/number', { ...this.readNumbering(body), modelId, viewKind });
            if (ask !== asked) return;
            const pages = this.sheets.map((page) => page.id);
            query('#number-preview', body).innerHTML = changes.length ? `<table class="data-table"><thead><tr><th>Sheet</th><th>Now</th><th>New</th></tr></thead><tbody>${changes.slice(0, 200).map((change) => `<tr><td>${pages.indexOf(change.pageId) + 1}</td><td>${escapeHtml(change.from || '—')}</td><td><strong>${escapeHtml(change.to)}</strong></td></tr>`).join('')}</tbody></table>${changes.length > 200 ? `<div class="hint">and ${changes.length - 200} more</div>` : ''}` : '<div class="panel-empty">Nothing would change.</div>';
            setError(null);
          } catch (error) { if (ask === asked) setError(error instanceof Error ? error.message : String(error)); }
        };
        body.addEventListener('change', () => void preview());
        void preview();
      },
      onConfirm: async ({ body }) => (await this.host.api.post<{ workspace?: WorkspacePayload }>('/api/project/plant/number', { ...this.readNumbering(body), modelId, viewKind, apply: true })).workspace,
    });
    if (made) await this.host.adopt(made, 'Numbered over all sheets.');
  }
  private readNumbering(root: HTMLElement): Record<string, unknown> {
    return { what: query<HTMLSelectElement>('#number-what', root).value, start: Number(query<HTMLInputElement>('#number-start', root).value), step: Number(query<HTMLInputElement>('#number-step', root).value), onlyEmpty: query<HTMLInputElement>('#number-empty', root).checked, useNames: query<HTMLInputElement>('#number-names', root).checked };
  }
}
