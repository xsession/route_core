// The connector and cable catalogue: real manufacturer families with their housings, board headers, crimp contacts,
// wires and cables. It seeds the parts store (parts-store.mjs) and the placeable component and cable library.
//
// Written by hand for RouteCore from the manufacturers' published numbering schemes (no data was copied from a
// distributor or a datasheet). Part numbers of a family are built from its scheme, so check the exact number, plating
// and options in the manufacturer's datasheet (the `datasheet` link) before ordering: `checked` says how sure the
// number is ('scheme' = built from the published scheme, 'listed' = a single number as the manufacturer lists it).
import { ComponentBuilder } from '../../../packages/harness-editor-core/dist/index.js';
import { cableModel, connectorModel, contactModel, ferruleModel, wireModel } from './part-sizes.mjs';

export const CATALOGUE_VERSION = 2;
export const CATALOGUE_SOURCE = 'routecore-catalogue';

const range = (from, to, step = 1) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);
const two = (n) => String(n).padStart(2, '0');

/**
 * A family: one mating system. `plug` is the cable-side housing (it takes crimp contacts), `header` the board-side
 * part, `contacts` the crimp contacts of the plug. Pin counts list what the family is made in.
 */
export const FAMILIES = [
  {
    id: 'jst-ph', family: 'JST PH', manufacturer: 'JST', pitchMm: 2.0, rows: 1, pins: range(2, 16),
    ratedCurrentA: 2, ratedVoltageV: 100, awg: [24, 32], use: 'batteries, small boards, sensors',
    datasheet: 'https://www.jst-mfg.com/product/pdf/eng/ePH.pdf',
    plug: { mpn: (n) => `PHR-${n}`, gender: 'receptacle', description: 'PH crimp housing' },
    header: { mpn: (n) => `B${n}B-PH-K-S`, mount: 'THT vertical', description: 'PH header, top entry' },
    headers: [{ mpn: (n) => `S${n}B-PH-K-S`, mount: 'THT side entry', description: 'PH header, side entry' }],
    contacts: [{ mpn: 'SPH-002T-P0.5S', awg: [24, 30], gender: 'socket', description: 'PH crimp contact' }],
  },
  {
    id: 'jst-xh', family: 'JST XH', manufacturer: 'JST', pitchMm: 2.5, rows: 1, pins: range(2, 16),
    ratedCurrentA: 3, ratedVoltageV: 250, awg: [22, 28], use: 'balance leads, LED strips, boards',
    datasheet: 'https://www.jst-mfg.com/product/pdf/eng/eXH.pdf',
    plug: { mpn: (n) => `XHP-${n}`, gender: 'receptacle', description: 'XH crimp housing' },
    header: { mpn: (n) => `B${n}B-XH-A`, mount: 'THT vertical', description: 'XH header, top entry' },
    headers: [{ mpn: (n) => `S${n}B-XH-A`, mount: 'THT side entry', description: 'XH header, side entry' }],
    contacts: [{ mpn: 'SXH-001T-P0.6', awg: [22, 28], gender: 'socket', description: 'XH crimp contact' }],
  },
  {
    id: 'jst-sh', family: 'JST SH', manufacturer: 'JST', pitchMm: 1.0, rows: 1, pins: range(2, 15),
    ratedCurrentA: 1, ratedVoltageV: 50, awg: [28, 32], use: 'Qwiic / STEMMA QT (4 pins), small sensors',
    datasheet: 'https://www.jst-mfg.com/product/pdf/eng/eSH.pdf',
    plug: { mpn: (n) => `SHR-${two(n)}V-S-B`, gender: 'receptacle', description: 'SH crimp housing' },
    header: { mpn: (n) => `SM${two(n)}B-SRSS-TB`, mount: 'SMD side entry', description: 'SH header, side entry' },
    headers: [{ mpn: (n) => `BM${two(n)}B-SRSS-TB`, mount: 'SMD top entry', description: 'SH header, top entry' }],
    contacts: [{ mpn: 'SSH-003T-P0.2-H', awg: [28, 32], gender: 'socket', description: 'SH crimp contact' }],
  },
  {
    id: 'jst-gh', family: 'JST GH', manufacturer: 'JST', pitchMm: 1.25, rows: 1, pins: range(2, 15),
    ratedCurrentA: 1, ratedVoltageV: 50, awg: [26, 30], use: 'latching small signal (flight controllers, Pixhawk)',
    datasheet: 'https://www.jst-mfg.com/product/pdf/eng/eGH.pdf',
    plug: { mpn: (n) => `GHR-${two(n)}V-S`, gender: 'receptacle', description: 'GH crimp housing, latched' },
    header: { mpn: (n) => `SM${two(n)}B-GHS-TB`, mount: 'SMD side entry', description: 'GH header, side entry' },
    headers: [{ mpn: (n) => `BM${two(n)}B-GHS-TBT`, mount: 'SMD top entry', description: 'GH header, top entry' }],
    contacts: [{ mpn: 'SSHL-002T-P0.2', awg: [26, 30], gender: 'socket', description: 'GH crimp contact' }],
  },
  {
    id: 'jst-vh', family: 'JST VH', manufacturer: 'JST', pitchMm: 3.96, rows: 1, pins: range(2, 11),
    ratedCurrentA: 10, ratedVoltageV: 250, awg: [18, 22], use: 'power, mains-side wiring in appliances',
    datasheet: 'https://www.jst-mfg.com/product/pdf/eng/eVH.pdf',
    plug: { mpn: (n) => `VHR-${n}N`, gender: 'receptacle', description: 'VH crimp housing' },
    header: { mpn: (n) => (n === 11 ? 'B11P-VH-B' : `B${n}P-VH`), mount: 'THT vertical', description: 'VH header, top entry' },
    contacts: [{ mpn: 'SVH-21T-P1.1', awg: [18, 22], gender: 'socket', description: 'VH crimp contact' }],
  },
  {
    id: 'molex-picoblade', family: 'Molex PicoBlade', manufacturer: 'Molex', pitchMm: 1.25, rows: 1, pins: range(2, 15),
    ratedCurrentA: 1, ratedVoltageV: 125, awg: [26, 32], use: 'small signal inside devices',
    datasheet: 'https://www.molex.com/en-us/products/connectors/wire-to-board-connectors/picoblade-connectors',
    plug: { mpn: (n) => `51021-${two(n)}00`, gender: 'receptacle', description: 'PicoBlade receptacle housing' },
    header: { mpn: (n) => `53047-${two(n)}10`, mount: 'THT vertical', description: 'PicoBlade header, vertical' },
    headers: [{ mpn: (n) => `53048-${two(n)}10`, mount: 'THT right angle', description: 'PicoBlade header, right angle' }],
    contacts: [{ mpn: '50079-8000', awg: [26, 28], gender: 'socket', description: 'PicoBlade crimp terminal' }],
  },
  {
    id: 'molex-kk254', family: 'Molex KK 254', manufacturer: 'Molex', pitchMm: 2.54, rows: 1, pins: range(2, 12),
    ratedCurrentA: 4, ratedVoltageV: 250, awg: [22, 30], use: '0.1 in headers, fans, general wire-to-board',
    datasheet: 'https://www.molex.com/en-us/products/connectors/wire-to-board-connectors/kk-connectors',
    plug: { mpn: (n) => `22-01-3${two(n)}7`, gender: 'receptacle', description: 'KK 254 crimp housing (2695)' },
    header: { mpn: (n) => `22-27-2${two(n)}1`, mount: 'THT vertical', description: 'KK 254 friction-lock header (6410)' },
    contacts: [{ mpn: '08-50-0114', awg: [22, 30], gender: 'socket', description: 'KK 254 crimp terminal (2759)' }],
  },
  {
    id: 'molex-microfit3-dual', family: 'Molex Micro-Fit 3.0 dual row', manufacturer: 'Molex', pitchMm: 3.0, rows: 2, pins: range(2, 24, 2),
    ratedCurrentA: 5, ratedVoltageV: 600, awg: [20, 24], use: 'board power, motor drives, ATX-like supplies',
    datasheet: 'https://www.molex.com/en-us/products/connectors/wire-to-board-connectors/micro-fit-connectors',
    plug: { mpn: (n) => `43025-${two(n)}00`, gender: 'receptacle', description: 'Micro-Fit 3.0 receptacle housing, dual row' },
    header: { mpn: (n) => `43045-${two(n)}12`, mount: 'THT vertical', description: 'Micro-Fit 3.0 header, dual row, vertical', checked: 'scheme' },
    contacts: [{ mpn: '43030-0001', awg: [20, 24], gender: 'socket', description: 'Micro-Fit 3.0 female crimp terminal' }],
  },
  {
    id: 'molex-microfit3-single', family: 'Molex Micro-Fit 3.0 single row', manufacturer: 'Molex', pitchMm: 3.0, rows: 1, pins: range(2, 12),
    ratedCurrentA: 5, ratedVoltageV: 600, awg: [20, 24], use: 'board power, motor drives',
    datasheet: 'https://www.molex.com/en-us/products/connectors/wire-to-board-connectors/micro-fit-connectors',
    plug: { mpn: (n) => `43645-${two(n)}00`, gender: 'receptacle', description: 'Micro-Fit 3.0 receptacle housing, single row' },
    header: { mpn: (n) => `43650-${two(n)}00`, mount: 'THT vertical', description: 'Micro-Fit 3.0 header, single row, vertical' },
    contacts: [{ mpn: '43030-0001', awg: [20, 24], gender: 'socket', description: 'Micro-Fit 3.0 female crimp terminal' }],
  },
  {
    id: 'molex-minifit-jr', family: 'Molex Mini-Fit Jr. dual row', manufacturer: 'Molex', pitchMm: 4.2, rows: 2, pins: range(2, 24, 2),
    ratedCurrentA: 9, ratedVoltageV: 600, awg: [18, 24], use: 'power supplies, PC power, motor power',
    datasheet: 'https://www.molex.com/en-us/products/connectors/wire-to-board-connectors/mini-fit-connectors',
    plug: { mpn: (n) => `39-01-2${two(n)}0`, gender: 'receptacle', description: 'Mini-Fit Jr. receptacle housing (5557)' },
    header: { mpn: (n) => `39-28-1${two(n)}3`, mount: 'THT vertical', description: 'Mini-Fit Jr. header, vertical (5566)', checked: 'scheme' },
    contacts: [{ mpn: '39-00-0039', awg: [18, 24], gender: 'socket', description: 'Mini-Fit Jr. female crimp terminal (5556)' }],
  },
  {
    id: 'te-deutsch-dt', family: 'TE Deutsch DT', manufacturer: 'TE Connectivity', pitchMm: null, rows: 1, pins: [2, 3, 4, 6, 8, 12],
    ratedCurrentA: 13, ratedVoltageV: 250, awg: [16, 20], sealed: 'IP68', use: 'sealed wire-to-wire, vehicles and machines',
    datasheet: 'https://www.te.com/en/products/brands/deutsch.html',
    plug: { mpn: (n) => `DT06-${n}S`, gender: 'plug (socket contacts)', description: 'DT plug, takes socket contacts',
      accessories: [{ mpn: (n) => `W${n}S`, description: 'DT plug wedgelock' }] },
    header: { mpn: (n) => `DT04-${n}P`, mount: 'in-line / panel', gender: 'receptacle (pin contacts)', description: 'DT receptacle, takes pin contacts',
      accessories: [{ mpn: (n) => `W${n}P`, description: 'DT receptacle wedgelock' }], contacts: '0460-202-16141' },
    contacts: [{ mpn: '0462-201-16141', awg: [16, 20], gender: 'socket', description: 'DT size 16 socket contact, stamped' },
      { mpn: '0460-202-16141', awg: [16, 20], gender: 'pin', description: 'DT size 16 pin contact, stamped', side: 'header' }],
  },
  {
    id: 'phoenix-mstb-508', family: 'Phoenix Contact MSTB 2,5 5.08', manufacturer: 'Phoenix Contact', pitchMm: 5.08, rows: 1, pins: [2, 3, 4],
    ratedCurrentA: 12, ratedVoltageV: 320, awg: [12, 24], termination: 'screw', use: 'pluggable terminal blocks: field wiring, supplies',
    datasheet: 'https://www.phoenixcontact.com/en-pc/products/pcb-plug-mstb-25-2-st-508-1757019',
    plug: { mpn: (n) => ({ 2: '1757019', 3: '1757022', 4: '1757035' })[n], name: (n) => `MSTB 2,5/${n}-ST-5,08`, gender: 'plug', description: 'pluggable screw terminal block' },
    header: { mpn: (n) => ({ 2: '1757242', 3: '1757255', 4: '1757268' })[n], name: (n) => `MSTBA 2,5/${n}-G-5,08`, mount: 'THT', description: 'PCB header for MSTB' },
    contacts: [],
    ferrules: ['3200014', '3200519', '3200030'],
  },
  {
    id: 'wurth-wr-phd-254', family: 'Würth WR-PHD 2.54 pin header', manufacturer: 'Würth Elektronik', pitchMm: 2.54, rows: 1, pins: range(2, 12),
    ratedCurrentA: 3, ratedVoltageV: 250, awg: null, use: 'board-side 0.64 mm square posts; mates with KK 254 / 2.54 crimp housings',
    datasheet: 'https://www.we-online.com/en/components/products/WR-PHD_2_54_THT_PIN_HEADER',
    header: { mpn: (n) => `6130${two(n)}11121`, mount: 'THT vertical', description: 'WR-PHD pin header, single row, vertical' },
    mates: 'molex-kk254',
  },
  {
    id: 'molex-milligrid', family: 'Molex Milli-Grid', manufacturer: 'Molex', pitchMm: 2.0, rows: 2, pins: [10, 14, 16, 20, 26, 30, 40, 50],
    ratedCurrentA: 2, ratedVoltageV: 125, awg: [24, 30], use: 'dense board connections with loose wires',
    datasheet: 'https://www.molex.com/en-us/products/series-chart/51110',
    plug: { mpn: (n) => `51110-${two(n)}51`, gender: 'receptacle', description: 'Milli-Grid crimp housing' },
    header: { mpn: (n) => `87831-${two(n)}20`, mount: 'THT vertical', description: 'Milli-Grid shrouded header, vertical' },
    contacts: [{ mpn: '50394-8051', awg: [24, 30], gender: 'socket', description: 'Milli-Grid crimp terminal' }],
  },
  {
    id: 'wurth-wr-bhd', family: 'Würth WR-BHD 2.54 IDC', manufacturer: 'Würth Elektronik', pitchMm: 2.54, rows: 2, pins: [10, 14, 16, 20, 26, 34, 40, 50],
    ratedCurrentA: 1, ratedVoltageV: 250, awg: [28, 28], termination: 'IDC', use: 'grey 1.27 mm ribbon cable (3M 3365 and equal)',
    datasheet: 'https://www.we-online.com/components/products/datasheet/61201023021.pdf',
    plug: { mpn: (n) => `6120${two(n)}23021`, gender: 'receptacle', description: 'IDC socket with strain relief' },
    header: { mpn: (n) => `6120${two(n)}21621`, mount: 'THT vertical', description: 'box header, vertical' },
    contacts: [],
  },
  {
    id: 'hirose-fh12', family: 'Hirose FH12 0.5 mm FFC', manufacturer: 'Hirose', pitchMm: 0.5, rows: 1, pins: [10, 20, 24, 30, 40],
    ratedCurrentA: 0.5, ratedVoltageV: 50, awg: null, use: 'FFC/FPC 0.3 mm thick between boards, contacts at the bottom',
    datasheet: 'https://www.hirose.com/product/series/FH12',
    header: { mpn: (n) => `FH12-${n}S-0.5SH(55)`, mount: 'SMD side entry', description: 'FFC connector with flap, contacts at the bottom' },
    matesCable: (n) => `FFC 0.5 mm ${n}-way`,
  },
];

/** Ferrules and other terminals that are not part of a mating family. */
export const TERMINALS = [
  { mpn: '3200014', name: 'AI 0,5-8 WH', manufacturer: 'Phoenix Contact', kind: 'ferrule', awg: [20, 20], crossSectionMm2: 0.5,
    description: 'insulated ferrule 0.5 mm², 8 mm, white', datasheet: 'https://www.phoenixcontact.com/en-pc/products/ferrule-ai-05-8-wh-3200014' },
  { mpn: '3200519', name: 'AI 0,75-8 GY', manufacturer: 'Phoenix Contact', kind: 'ferrule', awg: [18, 18], crossSectionMm2: 0.75,
    description: 'insulated ferrule 0.75 mm², 8 mm, grey', datasheet: 'https://www.phoenixcontact.com/en-pc/products/ferrule-ai-075-8-gy-3200519' },
  { mpn: '3200030', name: 'AI 1-8 RD', manufacturer: 'Phoenix Contact', kind: 'ferrule', awg: [18, 18], crossSectionMm2: 1.0,
    description: 'insulated ferrule 1.0 mm², 8 mm, red', datasheet: 'https://www.phoenixcontact.com/en-pc/products/ferrule-ai-1-8-rd-3200030' },
];

/** Hook-up wire (one conductor, sold by length) and multi-core cables. */
export const WIRES = [
  { id: 'WIRE-UL1007-22', outerDiameterMm: 1.6, mpn: '3051', manufacturer: 'Alpha Wire', awg: 22, kind: 'wire', insulation: 'PVC UL1007', ratedVoltageV: 300,
    description: 'hook-up wire 22 AWG 7/30, UL1007 PVC', colors: { black: '3051 BK005', red: '3051 RD005', white: '3051 WH005' },
    datasheet: 'https://www.alphawire.com/en/Products/Wire/Hook-up-Wire/UL1007/3051' },
  { id: 'WIRE-UL1007-24', outerDiameterMm: 1.42, mpn: '3050', manufacturer: 'Alpha Wire', awg: 24, kind: 'wire', insulation: 'PVC UL1007', ratedVoltageV: 300,
    description: 'hook-up wire 24 AWG 7/32, UL1007 PVC', checked: 'scheme', datasheet: 'https://www.alphawire.com/en/Products/Wire/Hook-up-Wire/UL1007' },
  { id: 'WIRE-UL1007-28', outerDiameterMm: 1.2, mpn: '28 AWG UL1007', manufacturer: '', awg: 28, kind: 'wire', insulation: 'PVC UL1007', ratedVoltageV: 300,
    description: 'hook-up wire 28 AWG, UL1007 PVC (any maker)', checked: 'generic' },
  { id: 'WIRE-UL1015-18', outerDiameterMm: 2.8, mpn: '18 AWG UL1015', manufacturer: '', awg: 18, kind: 'wire', insulation: 'PVC UL1015', ratedVoltageV: 600,
    description: 'hook-up wire 18 AWG, UL1015 PVC (any maker)', checked: 'generic' },
  { id: 'WIRE-M22759-11-26', outerDiameterMm: 0.97, mpn: 'M22759/11-26', manufacturer: '', awg: 26, kind: 'wire', insulation: 'PTFE M22759/11', ratedVoltageV: 600, color: '#f1f1ee',
    description: 'aerospace wire 26 AWG, silver-plated copper, PTFE, 200 °C (any qualified maker)', checked: 'listed' },
];

export const CABLES = [
  { id: 'CABLE-BELDEN-9841', mpn: '9841', manufacturer: 'Belden', name: 'Belden 9841 RS-485, 1 pair 24 AWG',
    description: 'RS-485 / CAN, 1 shielded twisted pair, 24 AWG, 120 Ω', datasheet: 'https://www.belden.com/products/cable/9841',
    definition: { kind: 'shielded-twisted-pair', impedanceOhm: 120, nominalOuterDiameterMm: 5.9, shield: { kind: 'foil+braid', drain: true },
      cores: [{ id: 'core-1', label: 'white/blue', color: '#f8fafc', stripe: '#2563eb', gaugeAwg: 24 },
        { id: 'core-2', label: 'blue/white', color: '#2563eb', stripe: '#f8fafc', gaugeAwg: 24 }] } },
  { id: 'CABLE-BELDEN-3105A', mpn: '3105A', manufacturer: 'Belden', name: 'Belden 3105A, 1 pair 22 AWG, 120 Ω',
    description: 'RS-485 / CAN / DeviceNet, 1 shielded twisted pair, 22 AWG, 120 Ω', datasheet: 'https://www.belden.com/products/cable/3105A',
    definition: { kind: 'shielded-twisted-pair', impedanceOhm: 120, nominalOuterDiameterMm: 6.9, shield: { kind: 'foil+braid', drain: true },
      cores: [{ id: 'core-1', label: 'white', color: '#f8fafc', gaugeAwg: 22 }, { id: 'core-2', label: 'blue', color: '#2563eb', gaugeAwg: 22 }] } },
  ...[['1119303', 3, 1.5, 6.7], ['1119305', 5, 1.5, 8.1], ['1119403', 3, 2.5, 8.1]].map(([mpn, n, mm2, mm]) => ({
    id: `CABLE-LAPP-${mpn}`, mpn, manufacturer: 'LAPP', name: `ÖLFLEX CLASSIC 110 ${n}G${mm2}`, datasheet: `https://www.lapp.com/en_GB/gb/GBP/oelflex-classic-110/p/${mpn}`,
    description: `power and control cable, ${n} × ${mm2} mm² with green-yellow earth, grey PVC, 300/500 V`,
    definition: { kind: 'multi-core', nominalOuterDiameterMm: mm, jacket: '#8b9097',
      cores: range(1, n).map((i) => ({ id: `core-${i}`, label: i === n ? 'PE' : String(i), color: i === n ? '#7cb518' : '#1f2329', ...(i === n ? { stripe: '#f4d03f' } : {}), crossSectionMm2: mm2 })) },
  })),
  ...[10, 16, 26, 40].map((n) => ({
    id: `CABLE-3M-3365-${n}`, mpn: `3365/${n}`, manufacturer: '3M', name: `3M 3365/${n} flat cable, ${n} × 28 AWG`,
    description: `grey flat ribbon cable, 1.27 mm pitch, ${n} conductors, 28 AWG (for 2.54 mm IDC)`,
    datasheet: 'https://www.3m.com/3M/en_US/p/d/b40071209/',
    definition: { kind: 'flat-ribbon', pitchMm: 1.27, cores: range(1, n).map((i) => ({ id: `core-${i}`, label: String(i), color: i === 1 ? '#dc2626' : '#9ca3af', gaugeAwg: 28 })) },
  })),
  ...[10, 20, 24, 30, 40].map((n) => ({
    id: `CABLE-FFC-0.5-${n}`, mpn: `FFC 0.5 mm ${n}-way`, manufacturer: '', name: `FFC 0.5 mm pitch, ${n}-way (any maker)`,
    description: `flexible flat cable, 0.5 mm pitch, ${n} conductors, for 0.3 mm FFC/FPC connectors: choose length and contact side`, datasheet: '', checked: 'generic',
    definition: { kind: 'ffc', pitchMm: 0.5, cores: range(1, n).map((i) => ({ id: `core-${i}`, label: String(i), color: '#aab4c0', crossSectionMm2: 0.0105 })) },
  })),
];

/** A family and what the part is, without saying a word twice. */
const described = (family, text) => { const words = family.split(' '); for (let k = words.length; k > 0; k -= 1) { const tail = words.slice(-k).join(' '); if (text.toLowerCase().startsWith(`${tail.toLowerCase()} `)) return `${family}${text.slice(tail.length)}`; } return `${family} ${text}`; };
const slug = (value) => String(value).toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Every part of the catalogue as a store row (parts-store.mjs). */
export function catalogueParts() {
  const parts = [];
  const add = (part) => parts.push({ source: CATALOGUE_SOURCE, supplier: '', supplierPn: '', url: '', ...part });
  for (const family of FAMILIES) {
    const common = { family: family.family, familyId: family.id, pitchMm: family.pitchMm, rows: family.rows,
      ratedCurrentA: family.ratedCurrentA, ratedVoltageV: family.ratedVoltageV, use: family.use };
    const contactsOf = (side) => (family.contacts || []).filter((c) => (c.side || 'plug') === side).map((c) => c.mpn);
    for (const n of family.pins) {
      const plugMpn = family.plug?.mpn(n);
      const headerMpns = [family.header, ...(family.headers || [])].filter(Boolean).map((h) => h.mpn(n)).filter(Boolean);
      const mateFamily = family.mates ? FAMILIES.find((f) => f.id === family.mates) : null;
      if (family.plug && plugMpn) {
        add({ id: `cat:${family.id}:plug:${n}`, kind: 'connector', manufacturer: family.manufacturer, mpn: plugMpn,
          name: family.plug.name ? family.plug.name(n) : plugMpn,
          description: `${described(family.family, family.plug.description)}, ${n} pins${family.pitchMm ? `, ${family.pitchMm} mm pitch` : ''}`,
          package: `${family.family} ${n}-pin housing`, datasheet: family.datasheet, checked: family.plug.checked || 'scheme',
          specs: { ...common, pins: n, gender: family.plug.gender, mount: 'cable', awgMin: family.awg?.[1] ?? null, awgMax: family.awg?.[0] ?? null,
            termination: family.termination || 'crimp', sealed: family.sealed || '',
            accessories: (family.plug.accessories || []).map((a) => ({ mpn: a.mpn(n), description: a.description })), model: connectorModel(family, null, n) },
          mates: headerMpns, contacts: contactsOf('plug') });
      }
      for (const [k, header] of [family.header, ...(family.headers || [])].filter(Boolean).entries()) {
        const mpn = header.mpn(n);
        if (!mpn) continue;
        const mates = family.plug ? [plugMpn] : mateFamily && mateFamily.pins.includes(n) ? [mateFamily.plug.mpn(n)] : family.matesCable ? [family.matesCable(n)] : [];
        add({ id: `cat:${family.id}:header:${slug(mpn)}`, kind: 'connector', manufacturer: family.manufacturer, mpn,
          name: header.name ? header.name(n) : mpn,
          description: `${described(family.family, header.description)}, ${n} pins${family.pitchMm ? `, ${family.pitchMm} mm pitch` : ''}`,
          package: `${family.family} ${n}-pin ${header.mount}`, datasheet: family.datasheet, checked: header.checked || 'scheme',
          specs: { ...common, pins: n, gender: header.gender || 'header', mount: header.mount.startsWith('in-line') ? 'cable' : 'board',
            mountStyle: header.mount, accessories: (header.accessories || []).map((a) => ({ mpn: a.mpn(n), description: a.description })), model: connectorModel(family, k, n) },
          mates, contacts: header.contacts ? [header.contacts] : [] });
      }
    }
    for (const contact of family.contacts || []) {
      if (parts.some((p) => p.kind === 'contact' && p.mpn === contact.mpn)) continue;
      add({ id: `cat:contact:${slug(contact.mpn)}`, kind: 'contact', manufacturer: family.manufacturer, mpn: contact.mpn, name: contact.mpn,
        description: `${contact.description}, AWG ${contact.awg[1]}–${contact.awg[0]}`, package: `${family.family} contact`,
        datasheet: family.datasheet, checked: 'listed',
        specs: { family: family.family, familyId: family.id, gender: contact.gender, awgMin: contact.awg[1], awgMax: contact.awg[0], model: contactModel(contact, family) }, mates: [], contacts: [] });
    }
  }
  for (const t of TERMINALS) {
    add({ id: `cat:terminal:${slug(t.mpn)}`, kind: 'terminal', manufacturer: t.manufacturer, mpn: t.mpn, name: t.name,
      description: t.description, package: t.kind, datasheet: t.datasheet, checked: 'listed',
      specs: { terminal: t.kind, awgMin: t.awg[0], awgMax: t.awg[1], crossSectionMm2: t.crossSectionMm2, model: ferruleModel(t) }, mates: [], contacts: [] });
  }
  for (const w of WIRES) {
    add({ id: `cat:wire:${slug(w.id)}`, kind: 'wire', manufacturer: w.manufacturer, mpn: w.mpn, name: `${w.awg} AWG ${w.insulation}`,
      description: w.description, package: 'by length', datasheet: w.datasheet || '', checked: w.checked || 'listed', unit: 'm',
      specs: { awg: w.awg, insulation: w.insulation, ratedVoltageV: w.ratedVoltageV, colors: w.colors || {}, outerDiameterMm: w.outerDiameterMm ?? null, model: wireModel(w) }, mates: [], contacts: [] });
  }
  for (const c of CABLES) {
    add({ id: `cat:cable:${slug(c.id)}`, kind: 'cable', manufacturer: c.manufacturer, mpn: c.mpn, name: c.name, description: c.description,
      package: 'by length', datasheet: c.datasheet, checked: c.checked || 'listed', unit: 'm',
      specs: { cores: c.definition.cores.length, awg: c.definition.cores[0].gaugeAwg ?? null, crossSectionMm2: c.definition.cores[0].crossSectionMm2 ?? null, kind: c.definition.kind,
        impedanceOhm: c.definition.impedanceOhm ?? null, outerDiameterMm: c.definition.nominalOuterDiameterMm ?? null, libraryCable: c.id, model: cableModel(c) },
      mates: [], contacts: [] });
  }
  return parts;
}

/** A connector of the store as a placeable library component (the studio's Library tab). */
export function componentOfPart(part, prefix = 'CAT', tag = 'catalogue') {
  const id = `${prefix}-${slug(part.mpn)}`, board = part.specs.mount === 'board', side = board ? 'west' : 'east', bank = `${id}:${side}`;
  const builder = new ComponentBuilder(id, board ? 'J?' : 'P?', 'connector')
    .withLabels({ title: part.name || part.mpn, subtitle: part.specs.family || '', manufacturer: part.manufacturer, partNumber: part.mpn, description: part.description })
    .addBank({ id: bank, side, flow: 'forward', rowGap: 2, edgePadding: 12, collapseEmpty: false });
  for (const n of range(1, part.specs.pins)) builder.addPort({ id: `${id}:${n}`, label: String(n), side, bankId: bank, electricalClass: 'passive' });
  const component = builder.build();
  component.metadata = { ...(component.metadata || {}), catalogue: { partId: part.id, mpn: part.mpn, mates: part.mates, contacts: part.contacts } };
  return { id, name: `${part.name || part.mpn} (${[part.specs.family, `${part.specs.pins}p`].filter(Boolean).join(', ')})`, category: 'connector', manufacturer: part.manufacturer, partNumber: part.mpn,
    tags: [tag, part.specs.familyId || part.specs.family, `${part.specs.pins}-way`, part.specs.mount, `pitch ${part.specs.pitchMm ?? '-'}`].filter(Boolean), component };
}
/** A cable of the store as a library cable. */
export function cableOfPart(part, prefix = 'MY', tag = 'own') {
  const s = part.specs, cores = s.model?.cores?.length ? s.model.cores : range(1, Number(s.cores) || 1).map(() => ({ color: '#8b939e' }));
  const kind = ['ribbon', 'ffc'].includes(s.model?.form) ? (s.model.form === 'ffc' ? 'ffc' : 'flat-ribbon') : s.kind || 'multicore';
  return { id: `${prefix}-${slug(part.mpn)}`, name: part.name || part.mpn, manufacturer: part.manufacturer, partNumber: part.mpn, tags: [tag, kind], definition: { kind,
    ...(s.outerDiameterMm ? { nominalOuterDiameterMm: s.outerDiameterMm } : {}), ...(s.pitchMm ? { pitchMm: s.pitchMm } : {}), ...(s.impedanceOhm ? { impedanceOhm: s.impedanceOhm } : {}), ...(s.model?.jacket ? { jacketColor: s.model.jacket } : {}),
    cores: cores.map((core, k) => ({ id: `core-${k + 1}`, label: core.label || String(k + 1), color: core.color, ...(core.stripe ? { stripe: core.stripe } : {}), ...(s.awg ? { gaugeAwg: s.awg } : {}), ...(s.crossSectionMm2 ? { crossSectionMm2: s.crossSectionMm2 } : {}) })) } };
}

/** The catalogue's connectors as placeable library components (the studio's Library tab). */
export function catalogueComponents() {
  return catalogueParts().filter((part) => part.kind === 'connector').map((part) => componentOfPart(part));
}

/** The catalogue's cables as library cables (the studio's Library tab and the spatial editor). */
export function catalogueCables() {
  return CABLES.map((c) => ({ id: c.id, name: c.name, manufacturer: c.manufacturer, partNumber: c.mpn,
    tags: ['catalogue', c.definition.kind], definition: c.definition }));
}
