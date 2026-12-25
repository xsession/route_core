// The Library's parts: cards with pictures, the dialog of one part (its views, both halves, sizes, cores, 3D model),
// and the 3D halves of a connector for the bench. The pictures and models come from the server, made from the sizes in
// the part's record (server/part-images.mjs).
import { byId, escapeAttribute, escapeHtml } from './dom.js';
import {} from './part-models.js';
const url = (part, file, more = {}) => `/api/parts/${encodeURIComponent(part)}/${file}?${new URLSearchParams(Object.entries(more).map(([k, v]) => [k, String(v)]))}`;
/** A picture of a part, loaded when it comes into sight; a part without sizes shows an empty place. */
export function partPicture(part, view = 'iso', width = 96, height = 72, mate = '') {
    if (!part)
        return `<span class="part-picture none" style="width:${width}px;height:${height}px"></span>`;
    return `<img class="part-picture" loading="lazy" alt="" width="${width}" height="${height}" src="${escapeAttribute(url(part, 'image.png', { view, w: width * 2, h: height * 2, ...(mate ? { mate } : {}) }))}" data-part-picture />`;
}
/** A picture that cannot be had (no sizes known) leaves its place empty. */
export function watchPictures(root) {
    root.addEventListener('error', (event) => { if (event.target instanceof HTMLImageElement && event.target.hasAttribute('data-part-picture'))
        event.target.classList.add('none'); }, true);
}
const SIZES = {
    drawing: 'read from the maker’s drawing', distributor: 'from a distributor’s page', user: 'entered by you or read from your document',
    typical: 'usual sizes, not checked against a drawing',
};
const mm = (value) => (typeof value === 'number' ? `${Math.round(value * 100) / 100}` : '');
/** What is worth knowing of a part, as rows. */
export function partRows(part) {
    const s = part.specs || {}, m = s.model, wire = part.kind === 'wire' || part.kind === 'cable';
    const rows = [
        ['Part', [part.manufacturer, part.mpn].filter(Boolean).join(' ')], ['Family', s.family], ['Pins', s.pins ? `${s.pins}${s.rows === 2 ? ' (2 rows)' : ''}` : ''],
        ['Pitch', s.pitchMm ? `${s.pitchMm} mm` : ''], ['Gender', s.gender], ['Mount', s.mountStyle || s.mount], ['Cores', s.cores],
        ['Wire', s.awgMin ? `AWG ${s.awgMin}–${s.awgMax}` : s.awg ? `AWG ${s.awg}` : ''], ['Section', s.crossSectionMm2 ? `${s.crossSectionMm2} mm²` : ''],
        ['Insulation', s.insulation], ['Outside', s.outerDiameterMm ? `${s.outerDiameterMm} mm` : ''], ['Impedance', s.impedanceOhm ? `${s.impedanceOhm} Ω` : ''],
        ['Rating', [s.ratedCurrentA ? `${s.ratedCurrentA} A` : '', s.ratedVoltageV ? `${s.ratedVoltageV} V` : ''].filter(Boolean).join(', ')], ['Temperature', s.temperature], ['Sealed', s.sealed],
        ['Size', m && !wire ? `${mm(m.widthMm)} × ${mm(m.depthMm)} × ${mm(m.heightMm)} mm${m.matedMm ? `, mated ${mm(m.matedMm)} mm` : ''}` : ''],
        ['Sizes are', m ? SIZES[m.sizes || 'typical'] : ''],
    ];
    return rows.filter(([, v]) => v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]);
}
export const partTable = (part) => `<table class="data-table"><tbody>${partRows(part).map(([k, v]) => `<tr><td>${escapeHtml(k)}</td><td>${escapeHtml(v)}</td></tr>`).join('')}</tbody></table>`;
const VIEWS = {
    connector: [['iso', 'From above'], ['mate', 'Mating face'], ['wire', 'Wire or board side'], ['back', 'From behind']],
    other: [['iso', 'From above'], ['back', 'From behind']],
};
const partCard = (part, picture) => `
  <button type="button" class="part-card" data-open-part="${escapeAttribute(part.mpn)}" title="${escapeAttribute(part.description)}">${picture}<strong>${escapeHtml(part.mpn)}</strong><span>${escapeHtml(part.specs.mountStyle ? String(part.specs.mountStyle) : part.name)}</span></button>`;
/** The body of a part's dialog. */
export function partDialog(part, can) {
    const views = VIEWS[part.kind] || VIEWS.other, cores = part.specs.model?.cores || [], wires = ['wire', 'cable'].includes(part.kind);
    return `<div class="part-dialog">
    <div class="part-look">
      <img id="part-look" alt="${escapeAttribute(part.name)}" width="460" height="345" src="${escapeAttribute(url(part.id, 'image.png', { view: 'iso', w: 920, h: 690 }))}" data-part-picture />
      ${part.specs.model ? `<div class="part-views">${views.map(([id, label], k) => `<button type="button" class="secondary-button${k ? '' : ' active'}" data-part-view="${id}">${label}</button>`).join('')}</div>` : '<p class="hint">No sizes are known for this part, so it has no picture or 3D model.</p>'}
    </div>
    <div class="part-facts">
      <p>${escapeHtml(part.description)}</p>
      ${partTable(part)}
      <div class="button-row">
        ${can.place ? '<button type="button" class="primary-button" data-part-do="place">Place on the drawing</button>' : ''}
        ${can.bench && part.specs.model ? '<button type="button" class="secondary-button" data-part-do="bench">Put on the 3D bench</button>' : ''}
        ${part.specs.model ? `<a class="secondary-button" href="${escapeAttribute(url(part.id, 'model.glb'))}" download>3D model (GLB)</a>` : ''}
        ${part.datasheet ? `<a class="secondary-button" href="${escapeAttribute(part.datasheet)}" target="_blank" rel="noopener noreferrer">Data sheet</a>` : ''}
        ${part.source === 'routecore-catalogue' ? '' : '<button type="button" class="danger-button" data-part-do="delete">Delete</button>'}
      </div>
      ${part.checked === 'scheme' ? '<p class="hint">The number is built from the maker’s scheme: check it in the data sheet before you order.</p>' : ''}
    </div>
    ${part.mateParts?.length ? `<section><h4>${part.specs.mount === 'cable' ? 'Goes into' : 'Takes'}</h4><div class="part-cards">${part.mateParts.map((mate) => partCard(mate, `${partPicture(mate.id, 'iso', 112, 84)}${part.specs.model && mate.specs.model ? partPicture(part.id, 'pair', 112, 84, mate.id) : ''}`)).join('')}</div></section>` : ''}
    ${part.contactParts?.length ? `<section><h4>Contacts</h4><div class="part-cards">${part.contactParts.map((c) => partCard(c, partPicture(c.id, 'iso', 112, 84))).join('')}</div></section>` : ''}
    ${wires && cores.length > 1 ? `<section><h4>${cores.length} cores</h4><div class="core-swatches large">${cores.map((core, k) => `<span title="core ${k + 1}" style="background:${core.stripe ? `linear-gradient(135deg, ${escapeAttribute(core.color)} 0 40%, ${escapeAttribute(core.stripe)} 40% 60%, ${escapeAttribute(core.color)} 60%)` : escapeAttribute(core.color)}">${k + 1}</span>`).join('')}</div></section>` : ''}
    ${part.usedIn?.length ? `<section><h4>Used in</h4><p>${escapeHtml([...new Set(part.usedIn.map((u) => u.assembly))].join(', '))}</p></section>` : ''}
  </div>`;
}
/** Makes the view buttons of an open part dialog work. */
export function wireDialog(root, part) {
    watchPictures(root);
    root.addEventListener('click', (event) => {
        const button = event.target.closest('[data-part-view]');
        if (!button)
            return;
        byId('part-look').src = url(part.id, 'image.png', { view: button.dataset.partView, w: 920, h: 690 });
        for (const other of root.querySelectorAll('[data-part-view]'))
            other.classList.toggle('active', other === button);
    });
}
export const modelUrl = (part) => url(part.id, 'model.glb');
/** The real halves of the drawing's connectors, by part number, each asked for once. */
export class ConnectorHalves {
    api;
    known = new Map();
    constructor(api) {
        this.api = api;
    }
    of(mpn) { return (mpn && this.known.get(mpn)) || undefined; }
    forget() { this.known.clear(); }
    /** Fetches what is not known yet; true when something new came. */
    async load(numbers) {
        const missing = [...new Set(numbers)].filter((mpn) => mpn && !this.known.has(mpn));
        const found = await Promise.all(missing.map(async (mpn) => {
            try {
                const halves = halvesOf(await this.api.get(`/api/parts/${encodeURIComponent(mpn)}`));
                this.known.set(mpn, halves);
                return halves;
            }
            catch {
                this.known.set(mpn, null);
                return null;
            }
        }));
        return found.some(Boolean);
    }
}
/** The model of the board's half with this part number. */
export const halfOf = (parts, mpn) => (parts?.sideMpn === mpn ? parts.side : parts?.headerMpn === mpn ? parts.header : undefined);
/** Sorts a connector and what it mates with into the plug, the header that stands and the one that lies on the board. */
export function halvesOf(part) {
    if (part.kind !== 'connector')
        return null;
    const halves = { mates: [...new Set([...(part.mates || []), ...(part.mateParts || []).map((mate) => mate.mpn)])] };
    for (const one of [part, ...(part.mateParts || [])]) {
        const model = one.specs.model;
        if (!model)
            continue;
        const onBoard = one.specs.mount === 'board', slot = !onBoard ? 'plug' : model.form === 'header-side' || /side|right|horizontal/i.test(String(one.specs.mountStyle || '')) ? 'side' : 'header';
        if (halves[slot])
            continue;
        halves[slot] = model;
        halves[`${slot}Mpn`] = one.mpn;
    }
    return halves.plug || halves.header || halves.side ? halves : null;
}
//# sourceMappingURL=part-library.js.map