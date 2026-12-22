// The outline sizes of the catalogue's parts, for their 3D models and pictures (public/src/part-models.ts).
//
// `sizes` says how sure a set is: 'drawing' = read off the maker's drawing (JST's ePH/eXH/eSH/eGH/eVH, Molex's catalogue
// sheets of 53047 and 6410, Würth's 61201023021 and 61300411121), 'distributor' = a distributor's page, 'typical' =
// usual sizes of the kind of part that nobody has checked against a drawing: measure before a tight fit depends on it.
// `more` is what the width is beyond the outer pins: width = (columns - 1) * pitch + more.
const WHITE = '#eceae2', IVORY = '#e6dfc8', BLACK = '#2a2d33', GREEN = '#2f8f4e', GREY = '#8c9199';
const drawing = 'drawing', typical = 'typical', distributor = 'distributor';

const SIZES = {
  'jst-ph': {
    plug: { more: 3.8, depthMm: 4.5, heightMm: 6.85, flangeMm: 0.9, color: WHITE, sizes: drawing },
    headers: [{ form: 'header', more: 3.9, depthMm: 4.5, heightMm: 6, matedMm: 8, tailMm: 3.4, pinMm: 0.5, color: WHITE, sizes: drawing },
      { form: 'header-side', more: 3.9, depthMm: 7.6, heightMm: 4.8, matedMm: 9.6, tailMm: 3.4, pinMm: 0.5, color: WHITE, sizes: drawing }],
  },
  'jst-xh': {
    plug: { more: 4.8, depthMm: 5.7, heightMm: 7.75, flangeMm: 0.9, color: WHITE, sizes: drawing },
    headers: [{ form: 'header', more: 4.9, depthMm: 5.75, heightMm: 7, matedMm: 9.8, tailMm: 3.4, pinMm: 0.64, color: WHITE, sizes: drawing },
      { form: 'header-side', more: 4.9, depthMm: 11.5, heightMm: 6.1, tailMm: 3.4, pinMm: 0.64, color: WHITE, sizes: drawing }],
  },
  'jst-sh': {
    plug: { more: 4, depthMm: 2.8, heightMm: 5, flangeMm: 1, color: WHITE, sizes: drawing },
    headers: [{ form: 'header-side', more: 3, depthMm: 4.25, heightMm: 2.95, matedMm: 6.25, smd: true, pinMm: 0.25, color: IVORY, sizes: drawing },
      { form: 'header', more: 3, depthMm: 2.9, heightMm: 4.3, matedMm: 6.3, smd: true, pinMm: 0.25, color: IVORY, sizes: drawing }],
  },
  'jst-gh': {
    plug: { more: 2.5, depthMm: 4.15, heightMm: 5.7, latch: true, color: WHITE, sizes: drawing },
    headers: [{ form: 'header-side', more: 4.5, depthMm: 4.05, heightMm: 4.35, matedMm: 7.15, smd: true, pinMm: 0.3, color: IVORY, sizes: drawing },
      { form: 'header', more: 4.5, depthMm: 4.25, heightMm: 4.2, matedMm: 7.3, smd: true, pinMm: 0.3, color: IVORY, sizes: drawing }],
  },
  'jst-vh': {
    plug: { more: 3.9, depthMm: 10.5, heightMm: 13.3, latch: true, color: WHITE, sizes: drawing },
    headers: [{ form: 'friction-header', more: 3.9, depthMm: 8.5, heightMm: 10.9, matedMm: 16.5, tailMm: 3.7, pinMm: 1.14, color: WHITE, sizes: drawing }],
  },
  'molex-picoblade': {
    plug: { more: 2.4, depthMm: 2.7, heightMm: 4.3, color: WHITE, sizes: typical },
    headers: [{ form: 'header', more: 3, depthMm: 3.2, heightMm: 4.2, matedMm: 5.2, tailMm: 2.3, pinMm: 0.3, color: WHITE, sizes: drawing },
      { form: 'header-side', more: 3, depthMm: 5.5, heightMm: 3.4, tailMm: 2.3, pinMm: 0.3, color: WHITE, sizes: typical }],
  },
  'molex-kk254': {
    plug: { more: 2.54, depthMm: 6.35, heightMm: 12.7, latch: true, color: WHITE, sizes: typical },
    headers: [{ form: 'friction-header', more: 2.54, depthMm: 5.8, heightMm: 11.7, matedMm: 16, tailMm: 3.6, pinMm: 0.64, color: WHITE, sizes: drawing }],
  },
  'molex-microfit3-dual': {
    plug: { more: 3.85, depthMm: 11.56, heightMm: 14, latch: true, color: BLACK, sizes: distributor },
    headers: [{ form: 'header', more: 6.65, depthMm: 9.4, heightMm: 9.9, matedMm: 17.64, tailMm: 3.18, pinMm: 0.64, color: BLACK, sizes: typical }],
  },
  'molex-microfit3-single': {
    plug: { more: 3.85, depthMm: 8.4, heightMm: 14, latch: true, color: BLACK, sizes: typical },
    headers: [{ form: 'header', more: 6.65, depthMm: 6.4, heightMm: 9.9, matedMm: 17.64, tailMm: 3.18, pinMm: 0.64, color: BLACK, sizes: typical }],
  },
  'molex-minifit-jr': {
    plug: { more: 5.4, depthMm: 12.8, heightMm: 19.6, latch: true, color: WHITE, sizes: typical },
    headers: [{ form: 'header', more: 5.4, depthMm: 9.6, heightMm: 12.8, matedMm: 26.5, tailMm: 3.5, pinMm: 1.07, color: WHITE, sizes: typical }],
  },
  'molex-milligrid': {
    plug: { more: 2.2, depthMm: 4.8, heightMm: 10, color: BLACK, sizes: distributor },
    headers: [{ form: 'header', more: 6.1, depthMm: 6.2, heightMm: 7.5, matedMm: 12, tailMm: 2.5, pinMm: 0.5, color: BLACK, sizes: typical }],
  },
  'wurth-wr-bhd': {
    plug: { form: 'idc-socket', more: 7.22, depthMm: 6, heightMm: 14.8, color: BLACK, sizes: drawing },
    headers: [{ form: 'header', more: 10.2, depthMm: 8.8, heightMm: 9.1, matedMm: 17.5, tailMm: 3, pinMm: 0.64, color: BLACK, sizes: typical }],
  },
  'wurth-wr-phd-254': { headers: [{ form: 'pin-strip', more: 2.54, depthMm: 2.54, heightMm: 8.54, tailMm: 3, pinMm: 0.64, color: BLACK, sizes: drawing }] },
  'hirose-fh12': { headers: [{ form: 'ffc-connector', more: 4.6, depthMm: 5.4, heightMm: 2, smd: true, color: IVORY, sizes: typical }] },
  'phoenix-mstb-508': {
    plug: { form: 'screw-plug', more: 5.08, depthMm: 15, heightMm: 18.2, color: GREEN, sizes: typical },
    headers: [{ form: 'screw-header', more: 5.08, depthMm: 12, heightMm: 8.6, matedMm: 25, tailMm: 3.5, color: GREEN, sizes: typical }],
  },
};
/** DT housings by pin count: [columns' pitch, row pitch, rows, width, depth]. The lengths: plug 40 mm, receptacle 40 mm. */
const DT = { 2: [8, 0, 1, 23, 16], 3: [8, 7, 2, 25, 22], 4: [8, 8, 2, 23, 20], 6: [7, 9, 2, 28, 22], 8: [6.5, 9, 2, 33, 24], 12: [6.4, 10, 2, 47, 26] };

/** The model of a family's plug (`header` null) or of its header number `header`. */
export function connectorModel(family, header, pins) {
  if (family.id === 'te-deutsch-dt') {
    const [pitchMm, rowPitchMm, rows, widthMm, depthMm] = DT[pins];
    return { form: header === null ? 'sealed-plug' : 'sealed-receptacle', pins, rows, pitchMm, rowPitchMm, widthMm, depthMm, heightMm: 40, matedMm: 66, color: GREY, accent: '#e07a2f', sizes: typical };
  }
  const size = header === null ? SIZES[family.id]?.plug : SIZES[family.id]?.headers[header];
  if (!size) return null;
  const { more, ...rest } = size, columns = Math.ceil(pins / family.rows), mated = SIZES[family.id].headers[0]?.matedMm;
  return { form: 'plug', pins, rows: family.rows, pitchMm: family.pitchMm, widthMm: Math.round(((columns - 1) * family.pitchMm + more) * 100) / 100, ...(header === null && mated ? { matedMm: mated } : {}), ...rest };
}

const CONTACTS = { // [width, depth, length], from the drawings of the JST sheets
  'SPH-002T-P0.5S': [1.5, 2.08, 5.7, drawing], 'SXH-001T-P0.6': [1.95, 2.4, 6.1, drawing], 'SSH-003T-P0.2-H': [0.8, 1.35, 3.9, drawing],
  'SSHL-002T-P0.2': [0.8, 0.75, 4.8, drawing], 'SVH-21T-P1.1': [3, 3.8, 10.6, drawing],
};
export function contactModel(contact, family) {
  if (contact.gender === 'pin') return { form: 'pin-contact', widthMm: 2.7, depthMm: 2.7, heightMm: 24, sizes: typical };
  const [widthMm, depthMm, heightMm, sizes] = CONTACTS[contact.mpn] || [(family.pitchMm || 4) * 0.68, (family.pitchMm || 4) * 0.8, Math.max(5, (family.pitchMm || 4) * 3), typical];
  return { form: 'contact', widthMm, depthMm, heightMm, sizes };
}
/** Ferrules of the DIN 46228-4 sizes; the collar has the maker's colour. */
export function ferruleModel(terminal) {
  const color = /white/.test(terminal.description) ? '#f1f1ee' : /grey/.test(terminal.description) ? '#9aa1a9' : /red/.test(terminal.description) ? '#cf2f2a' : '#3b82f6';
  return { form: 'ferrule', widthMm: { 0.5: 2.6, 0.75: 2.8, 1: 3 }[terminal.crossSectionMm2] || 3.5, depthMm: 3, heightMm: 14, color, sizes: typical };
}
export const wireModel = (wire) => ({ form: 'wire', widthMm: wire.outerDiameterMm || 1.6, depthMm: wire.outerDiameterMm || 1.6, heightMm: (wire.outerDiameterMm || 1.6) * 9, cores: [{ color: wire.color || '#c81e1e' }], sizes: wire.outerDiameterMm ? distributor : typical });
export function cableModel(cable) {
  const d = cable.definition, cores = d.cores.map((core) => ({ color: core.color, ...(core.stripe ? { stripe: core.stripe } : {}), ...(core.outerDiameterMm ? { diameterMm: core.outerDiameterMm } : {}) })), pins = cores.length;
  if (d.kind === 'flat-ribbon') return { form: 'ribbon', pins, rows: 1, pitchMm: d.pitchMm, widthMm: pins * d.pitchMm, depthMm: 0.9, heightMm: 45, cores: cores.map((core, k) => ({ color: k ? '#a3a8b0' : core.color })), sizes: distributor };
  if (d.kind === 'ffc') return { form: 'ffc', pins, rows: 1, pitchMm: d.pitchMm, widthMm: (pins + 1) * d.pitchMm, depthMm: 0.3, heightMm: 40, sizes: typical };
  const widthMm = d.nominalOuterDiameterMm || 6;
  return { form: 'cable', widthMm, depthMm: widthMm, heightMm: widthMm * 5, cores, jacket: d.jacket || '#5b626d', shield: Boolean(d.shield), sizes: d.nominalOuterDiameterMm ? distributor : typical };
}
