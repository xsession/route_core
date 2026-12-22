// Reads the data sheet of a connector or a cable (the text of pdf-text.mjs) and proposes library parts: the order
// numbers with their pin counts and widths, ratings, wire range, cores. Every value comes with the words it was read
// from and their page, so that a person can check it; nothing is invented, and what is missing is said. Sizes that are
// only in a drawing cannot be read: the studio asks for them.

const MAKERS = [['JST', /\bJST\b|J\.S\.T\./], ['Molex', /\bmolex\b/i], ['Würth Elektronik', /W(ü|ue|u)rth\s+Elektronik|\bWE eiSos\b|we-online/i], ['TE Connectivity', /TE Connectivity|\bTyco\b|\bAMP\b(?!ERE)/], ['Deutsch', /\bDEUTSCH\b/i], ['Hirose', /\bHirose\b|\bHRS\b/i],
  ['Phoenix Contact', /Phoenix\s+Contact/i], ['Samtec', /\bSamtec\b/i], ['Amphenol', /\bAmphenol\b/i], ['LAPP', /\bLAPP\b|ÖLFLEX|UNITRONIC/i], ['3M', /\b3M\b/], ['Belden', /\bBelden\b/i], ['HARTING', /\bHARTING\b/i], ['WAGO', /\bWAGO\b/], ['Weidmüller', /Weidm(ü|ue)ller/i],
  ['Turck', /\bTurck\b/i], ['Alpha Wire', /Alpha\s+Wire/i], ['HELUKABEL', /HELUKABEL/i], ['igus', /\bigus\b|chainflex/i], ['Harwin', /\bHarwin\b/i], ['Yazaki', /\bYazaki\b/i], ['Sumitomo', /\bSumitomo\b/i], ['binder', /\bbinder\b/i], ['Lumberg', /\bLumberg\b/i], ['JAE', /\bJAE\b/],
  ['LEMO', /\bLEMO\b/], ['ODU', /\bODU\b/], ['Souriau', /\bSouriau\b/i], ['Fischer Connectors', /Fischer\s+Connectors/i], ['ERNI', /\bERNI\b/], ['Nexans', /\bNexans\b/i], ['Prysmian', /\bPrysmian\b/i], ['Omron', /\bOmron\b/i]];
const COLORS = { black: '#23262b', white: '#eceae2', natural: '#eceae2', grey: '#8b939e', gray: '#8b939e', red: '#c62828', blue: '#1f5fbf', green: '#2e8b57', yellow: '#e6c229', orange: '#e07b28', brown: '#6b4426', beige: '#ddd3b8', ivory: '#ece5cf', violet: '#7b4fa3', pink: '#e79ab5' };

const number = (text) => { const n = parseFloat(String(text).replace(/(\d),(\d{3})\b(?!\d)/g, '$1$2').replace(',', '.')); return Number.isFinite(n) ? n : null; };
const round = (n) => Math.round(n * 100) / 100;

/** Words of a line with their places (a cell's words are spread over it). */
function wordsOf(line) {
  const out = [];
  for (const cell of line.cells) {
    const wide = (cell.end - cell.x) / Math.max(1, cell.text.length);
    for (const m of cell.text.matchAll(/\S+/g)) out.push({ text: m[0], x: cell.x + m.index * wide, end: cell.x + (m.index + m[0].length) * wide });
  }
  return out;
}
const isNumber = (text) => {
  const bare = text.replace(/^[•·*▲△■□○●]+/, '').replace(/[,;:]$/, '');
  if (bare.length < 4 || bare.length > 32 || !/^[A-Z0-9][A-Z0-9./_-]*[A-Z0-9]$/i.test(bare)) return '';
  const digits = (bare.match(/\d/g) || []).length;
  if (digits < 1 || /^\d*[.,]\d+$/.test(bare) || /^(\d{1,3},)+\d{3}$/.test(bare) || /^(UL|RoHS|IEC|EN|DIN|ISO|IP|VDE|CSA|UL94|AWG|PA|PBT|REACH)\W?\d*/i.test(bare) || /^(0?[1-9]|[12]\d|3[01])[./-](0?[1-9]|1[0-2])[./-](\d{2}|(19|20)\d{2})$/.test(bare) || /^(19|20)\d{2}-\d{2}-\d{2}$/.test(bare)) return '';
  if (/^\d+$/.test(bare) ? digits < 6 : !/[A-Z]/i.test(bare) && !/^\d{2,}[-/]\d{2,}/.test(bare)) return '';
  if (/^\d+(mm|cm|m|v|a|kv|ma|g|kg|pcs|p|pin|pins|way|°c)$/i.test(bare) || /^[a-z]+\d?$/.test(bare)) return '';
  return bare;
};

/** The groups of order numbers that count up with the pins: "PHR-#", "22-27-2#1". */
function seriesOf(pages) {
  const found = new Map();
  for (const page of pages) for (const line of page.lines) {
    const words = wordsOf(line), counts = words.map((w) => ({ ...w, text: w.text.replace(/^(\d{1,3})[- ](wire|way|pin|pole|pos|position|circuit)s?$/i, '$1') })).filter((w) => /^0*[1-9]\d{0,2}$/.test(w.text) && Number(w.text) <= 200);
    if (!counts.length) continue;
    for (const word of words) {
      const mpn = isNumber(word.text);
      if (!mpn) continue;
      for (const count of counts) {
        if (Math.abs(count.x - word.x) < 1) continue;
        const n = Number(count.text);
        for (const written of new Set([String(n), String(n).padStart(2, '0'), String(n).padStart(3, '0')])) {
          for (let at = mpn.indexOf(written); at >= 0; at = mpn.indexOf(written, at + 1)) {
            if (written.length === 1 && (/\d/.test(mpn[at - 1] || '') || /\d/.test(mpn[at + 1] || ''))) continue;      // a digit inside a longer number says nothing
            const key = `${mpn.slice(0, at)}#${written.length > String(n).length ? '0' : ''}${mpn.slice(at + written.length)}`.replace('#0', '#'), entry = found.get(key) || { key, items: new Map() };
            if (!entry.items.has(n)) entry.items.set(n, { mpn, pins: n, page, line, word });
            found.set(key, entry);
          }
        }
      }
    }
  }
  const taken = new Set(), out = [];
  for (const entry of [...found.values()].sort((a, b) => b.items.size - a.items.size || b.key.length - a.key.length)) {
    const items = [...entry.items.values()].filter((item) => !taken.has(item.mpn));
    if (items.length < 2 || items.length < entry.items.size * 0.6) continue;
    items.forEach((item) => taken.add(item.mpn));
    out.push({ pattern: entry.key, items: items.sort((a, b) => a.pins - b.pins) });
  }
  return out;
}
/** Finds the body width in the rows of a series: what grows with the pins by the pitch. */
function widthsOf(items, pitch, rows) {
  const tally = new Map(), per = items.map((item) => {
    const values = [...new Set(wordsOf(item.line).filter((w) => /^\(?\d{1,3}[.,]\d{1,3}\)?$/.test(w.text) && !w.text.startsWith('(')).map((w) => number(w.text)))];
    return values.map((v) => ({ v, rest: Math.round((v - (Math.ceil(item.pins / rows) - 1) * pitch) * 20) / 20 }));
  });
  for (const list of per) for (const rest of new Set(list.map((one) => one.rest))) tally.set(rest, (tally.get(rest) || 0) + 1);
  const enough = [...tally].filter(([rest, count]) => count >= Math.max(2, items.length * 0.6) && rest > -0.01).sort((a, b) => b[0] - a[0]), rest = enough[0]?.[0];
  if (rest === undefined) return null;
  const spans = enough.some(([one]) => Math.abs(one) < 0.06), body = rest >= pitch * 0.4 ? rest : null;
  return { support: Math.max(...enough.map(([, count]) => count)), spans, widths: body === null ? null : per.map((list) => list.find((one) => Math.abs(one.rest - body) < 0.03)?.v ?? null), rest: body };
}
function pitchOf(items) {
  const tally = new Map();
  for (let k = 1; k < items.length; k += 1) {
    const steps = items[k].pins - items[k - 1].pins, values = (item) => wordsOf(item.line).filter((w) => /^\d{1,3}[.,]\d{1,3}$/.test(w.text)).map((w) => number(w.text)), seen = new Set();
    if (steps > 0) for (const b of values(items[k])) for (const a of values(items[k - 1])) { const p = round((b - a) / steps); if (p >= 0.3 && p <= 15) seen.add(p); }
    for (const p of seen) tally.set(p, (tally.get(p) || 0) + 1);
  }
  const best = [...tally].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= Math.max(2, (items.length - 1) * 0.6) ? best[0] : null;
}

const JST = /\bJST\b|\b[A-Z]{2} CONNECTOR\b.*Crimp style/;
const KINDS = [
  ['idc', /\bIDC\b/], ['contact', /\b(crimp )?(contacts?|terminals?|crimps?)\b(?! (resistance|material|plating|type|area|us|jst|information|finish))/i],
  ['plug', /\b(crimp |receptacle |socket |plug )?housings?\b|\bcable plug\b|\breceptacle housings?\b/i],
  ['header', /\b(shrouded |box |pin )?headers?\b|\bwafers?\b|\bpost assembly\b|\bpin strip\b|\bbase post\b/i],
];
/** What a series is: from the nearest heading above its first row, and the words over its column. */
function kindOf(group, pages, title) {
  const first = group.items[0], lines = first.page.lines, at = lines.indexOf(first.line);
  let kind = '', quote = '';
  for (let k = at - 1; k >= 0 && !kind; k -= 1) {
    const text = lines[k].cells.map((c) => c.text).join(' ');
    for (const cell of lines[k].cells) if (cell.text.length < 60 && !/[:：]\s*\S/.test(cell.text) && !/^(note|\*|\d+\.)/i.test(cell.text) && !kind) for (const [id, test] of KINDS) if (test.test(cell.text)) { kind = id; quote = text.slice(0, 120); break; }
  }
  const near = Boolean(kind) || at < 0;
  if (!kind) for (const [id, test] of KINDS.filter(([one]) => one !== 'contact')) if (test.test(title)) { kind = id; quote = title.slice(0, 120); break; }
  let entry = '';
  const mine = group.items[0].word;
  for (let k = at - 1; k >= Math.max(0, at - 14) && !entry; k -= 1) {
    if (first.line.y - lines[k].y > 110) break;
    // the word whose middle is nearest to the middle of the column
    const said = wordsOf(lines[k]).map((w) => ({ far: Math.abs((w.x + w.end) / 2 - (mine.x + mine.end) / 2), entry: /^side|^right[- ]?angle|^horizontal|^angled/i.test(w.text) ? 'side' : /^top|^vertical|^straight/i.test(w.text) ? 'top' : '' })).filter((w) => w.entry && w.far < 45).sort((a, b) => a.far - b.far)[0];
    if (said) entry = said.entry;
  }
  if (!entry) entry = /right[- ]?angle|side entry|horizontal/i.test(title) && !/vertical|top entry/i.test(title) ? 'side' : 'top';
  if (JST.test(title) && kind === 'header' && /^S/.test(group.items[0].mpn || '')) entry = 'side';           // JST's own scheme: S… lies, B… stands
  const around = lines.slice(Math.max(0, at - 16), at).map((l) => l.cells.map((c) => c.text).join(' ')).join(' ');
  return { kind: kind || 'plug', sure: near, quote, entry, smd: /\bSM[TD]\b|surface mount/i.test(around) && !/through[- ]hole/i.test(around) };
}

/** Looks for the first of some patterns in the lines, best pattern first. */
function finder(pages) {
  const lines = pages.flatMap((page) => page.lines.flatMap((line, k) => {
    const text = line.cells.map((c) => c.text).join('  '), next = page.lines[k + 1], cells = line.cells.length > 1 ? line.cells.map((c) => ({ text: c.text, page: page.number })) : [];
    return [{ text, page: page.number }, ...cells, ...(next ? [{ text: `${text} ${next.cells.map((c) => c.text).join('  ')}`, page: page.number, two: true }] : [])];
  }));
  return (tests, take = (m) => m[1]) => {
    for (const test of tests) for (const both of [false, true]) for (const line of lines) {
      if (Boolean(line.two) !== both) continue;
      const m = test.exec(line.text);
      if (!m) continue;
      const value = take(m);
      if (value !== null && value !== undefined && value !== '') return { value, quote: line.text.slice(Math.max(0, m.index - 20), m.index + m[0].length + 40).trim(), page: line.page };
    }
    return null;
  };
}
const RANGE = String.raw`([-+]?\s?\d{1,3})\s*°?\s*C?\s*(?:to|up to|\.\.\.|…|\/|~|–|bis)\s*(\+?\s?\d{2,3})\s*°?\s*C`;

function commonFields(pages, fileName) {
  const find = finder(pages), all = pages.flatMap((p) => p.lines.map((l) => l.cells.map((c) => c.text).join(' '))).join('\n'), fields = {};
  const put = (key, got) => { if (got) fields[key] = got; };
  const makers = MAKERS.map(([name, test]) => ({ name, count: (all.match(new RegExp(test.source, `${test.flags.replace('g', '')}g`)) || []).length + (test.test(fileName.replace(/[_-]/g, ' ')) ? 3 : 0), test })).filter((m) => m.count).sort((a, b) => b.count - a.count);
  if (makers[0]) { const line = find([makers[0].test], () => makers[0].name); put('manufacturer', line || { value: makers[0].name, quote: fileName, page: 0 }); }
  const cell = (label, value = String.raw`([^\n]{2,60})`) => new RegExp(String.raw`^\s*(?:${label})\s*(?:\(.*?\))?\s*[:：]?\s{1,}${value}`, 'i');
  put('family', find([cell('product name'), /^([A-Z0-9][\w.+-]*(?: [A-Z0-9][\w.+-]*){0,2}) (?:CONNECTORS?|SERIES)\b/, /\b((?:ÖLFLEX|UNITRONIC)®?(?: [A-Z0-9®]+){1,3})/, /\b([A-Z][\w.-]*(?: [\w.-]+)?) series\b/i], (m) => (/^(the|this|features?|mating)\b/i.test(m[1]) ? null : m[1].trim())));
  put('description', find([/product description\s*:?\s+(.{8,120})/i, cell('description', '(.{8,120})')], (m) => (/[a-z]{4,}.*[a-z]{4,}/i.test(m[1]) ? m[1].trim() : null)));
  put('pitchMm', find([/pitch(?:\s*-\s*[\w ]+?)?(?:\s*\(?P\)?)?\s*[:=]?\s+(\d+[.,]\d+|\d)\s*(?:mm\b|$)/i, /(\d+[.,]\d+|\d)\s*mm\s*(?:\([^)]*\)\s*)?(?:contact\s+)?pitch/i, /pitch of (\d+[.,]\d+) ?mm/i, /^pitch\s+P?\s*(\d+[.,]\d+)/i], (m) => { const n = number(m[1]); return n >= 0.2 && n <= 30 ? n : null; }));
  put('rows', find([/number of rows\s+(\d)/i, /\b(dual|double|two|single|one)[- ]rows?\b/i, /\b([12])[- ]rows?\b/i], (m) => ({ dual: 2, double: 2, two: 2, single: 1, one: 1 }[m[1].toLowerCase()] ?? Number(m[1]))));
  put('circuits', find([/^\s*(?:circuits|(?:number of )?(?:positions|contacts|pins|ways|poles))\s*(?:\((?:maximum|loaded)\))?\s*[:：]?\s+(\d{1,3})\s*$/i, /\b(\d{1,3})[- ](?:circuits?|positions?|pins?|ways?|poles?|contacts?)\b(?! or more)/i], (m) => (Number(m[1]) > 0 && Number(m[1]) <= 600 ? Number(m[1]) : null)));
  put('ratedCurrentA', find([/(?:rated current|current rating|current\s*-\s*maximum[^\d]*|nominal current|rating current|^\s*current|\bcurrent(?=:))\s*(?:per contact|I\s*R|IR|I)?\s*[:：/]?\s*(\d+(?:[.,]\d+)?)\s*(?:A\b|$)/i, /(\d+(?:[.,]\d+)?)\s*A\s*(?:AC|DC|max|per)/], (m) => number(m[1])));
  put('ratedVoltageV', find([/\b(?:U0\/U|nominal voltage|rated voltage)[^\d]{0,30}(\d{2,4}\s?\/\s?\d{2,4})\s*V/i, /(?:rated voltage|voltage rating|working voltage|nominal voltage|voltage\s*-\s*maximum|^\s*voltage|(?<!withstanding )\bvoltage(?=:))\s*(?:\w{1,3}\s)?\s*[:：/]?\s*(\d{2,4})\s*(?:V|$)/i, /(\d{2,4})\s*V\s*(?:AC|DC)/], (m) => (/\//.test(m[1]) ? Number(m[1].split('/')[1]) : number(m[1]))));
  put('temperature', find([new RegExp(String.raw`(?:operating|temperature|temp\.?|fixed|occasional)[^\d+-]{0,40}${RANGE}`, 'i'), new RegExp(RANGE, 'i')], (m) => `${m[1].replace(/\s/g, '')} to ${/^[+]/.test(m[2]) ? '' : '+'}${m[2].replace(/\s/g, '')} °C`));
  const awg = find([/AWG\s*#?\s*(\d{1,2})\s*(?:to|-|–|~|…)\s*(?:AWG\s*)?#?\s*(\d{1,2})/i, /#\s*(\d{1,2})\s*(?:to|-|–|~)\s*#\s*(\d{1,2})/, /(\d{1,2})\s*(?:to|-|–|~)\s*(\d{1,2})\s*AWG/i], (m) => [Number(m[1]), Number(m[2])]);
  if (awg) { put('awgMin', { ...awg, value: Math.max(...awg.value) }); put('awgMax', { ...awg, value: Math.min(...awg.value) }); }
  put('insulationMm', find([/insulation\s*(?:O\.?D\.?|diameter)?[^\d]{0,14}(\d+[.,]\d+)\s*(?:mm)?\s*(?:to|-|–|~)\s*[φØ⌀]?\s*(\d+[.,]\d+)/i], (m) => `${number(m[1])}–${number(m[2])}`));
  put('color', find([/(?:colou?r\s*-\s*resin|insulator colou?r|housing colou?r|housing)\s*[:：]?\s+[^\n]{0,30}?\b(black|white|natural|gr[ea]y|red|blue|green|yellow|orange|brown|beige|ivory)\b/i, /\b(?:PA|PBT|LCP|nylon)[^\n]{0,20}\b(black|white|natural)\b/i, /\b(black|white|natural)\b/i], (m) => m[1].toLowerCase()));
  put('material', find([/(?:insulator material|material\s*-\s*resin|housing)\s*[:：]?\s+([^\n;]{2,40})/i], (m) => m[1].trim()));
  put('gender', find([/^\s*gender\s+(\w+)/i], (m) => m[1].toLowerCase()));
  put('mates', find([/mates with\s*[:：]\s*(.{3,80}?)(?=\s{2}|$)/i], (m) => m[1].trim()));
  put('category', find([/(?:product )?category\s*:?\s+(.{4,60})/i], (m) => m[1].trim()));
  put('orderNumber', find([/part number\s*[:：]\s*(\S{4,30})/i, /(?:order(?:ing)?|article|part|item|material)\s*(?:no\.?|number|code)\s*[:：]?\s+([A-Z0-9][A-Z0-9./-]{4,29})/i, /\bP\/N\s*[:：]?\s*([A-Z0-9][A-Z0-9./-]{4,29})/], (m) => isNumber(m[1]) || null));
  const labelled = (label, take) => { for (const page of pages) for (let k = 0; k < page.lines.length; k += 1) { if (!page.lines[k].cells.some((c) => label.test(c.text))) continue; for (const line of page.lines.slice(k, k + 9)) for (const c of line.cells) { const value = !label.test(c.text) && take(c.text); if (value) return { value, quote: `${line.cells.map((x) => x.text).join('  ').slice(0, 120)}`, page: page.number }; } } return null; };
  if (!fields.orderNumber) put('orderNumber', labelled(/^(order(ing)? (code|no\.?|number)|article no\.?|part no\.?)$/i, isNumber));
  if (!fields.orderNumber && isNumber(fileName.replace(/\.pdf$/i, '')) && !/^webfetch/.test(fileName)) put('orderNumber', { value: isNumber(fileName.replace(/\.pdf$/i, '')), quote: `the file's name, ${fileName}`, page: 0 });
  if (!fields.description) put('description', labelled(/^description$/i, (text) => (/[a-z]{4}/i.test(text) && text.length > 9 ? text : '')));
  put('widthMm', find([/^\s*length\s+L\s+(\d+[.,]\d+)/i], (m) => number(m[1])));
  const span = find([/^pin to pin.{0,20}?(\d+[.,]\d+)/i], (m) => number(m[1]));
  if (span && fields.pitchMm && fields.circuits && !fields.rows) { const columns = Math.round(span.value / fields.pitchMm.value) + 1, rows = fields.circuits.value / columns; if (rows === 1 || rows === 2) put('rows', { ...span, value: rows, quote: `${span.quote} (${columns} columns for ${fields.circuits.value} pins)` }); }
  put('heightMm', find([/mounting height of (\d+(?:[.,]\d+)?) ?mm/i, /\bH\s*=\s*(\d+(?:[.,]\d+)?)\s*mm/], (m) => number(m[1])));
  put('depthMm', find([/\bwidth\s+of only (\d+(?:[.,]\d+)?) ?mm/i, /\bwidth of (\d+(?:[.,]\d+)?) ?mm/i, /\bW\s*=\s*(\d+(?:[.,]\d+)?)\s*mm/], (m) => number(m[1])));
  return { fields, all, find };
}

// --- cables -------------------------------------------------------------------------------------------------------------
function cablesOf(pages, common) {
  const { fields, all, find } = common, items = [];
  for (const page of pages) for (const line of page.lines) {
    const words = wordsOf(line), text = words.map((w) => w.text).join(' '), m = /(?:^|\s)(\d{1,3})\s*([xX×G])\s*(?:(2)\s*[xX×]\s*)?(\d{1,3}(?:[.,]\d{1,3})?)(?=\s|$|mm|\()/.exec(text);
    if (!m) continue;
    const mpn = words.map((w) => isNumber(w.text)).find((w) => w && !/^\d+[xXG]\d/.test(w));
    if (!mpn || items.some((item) => item.mpn === mpn)) continue;
    const pairs = Boolean(m[3]), cores = Number(m[1]) * (pairs ? 2 : 1), section = number(m[4]), after = text.slice(m.index + m[0].length), outer = /(\d{1,3}[.,]\d{1,2})/.exec(after.replace(/\(?\d+\s*AWG\)?|AWG\s*\d+/gi, ''));
    const awg = /(\d{1,2})\s*AWG|AWG\s*(\d{1,2})/i.exec(text);
    if (cores < 1 || cores > 200 || !section || section > 400) continue;
    items.push({ mpn, cores, pairs, earth: m[2] === 'G', crossSectionMm2: section, outerDiameterMm: outer ? number(outer[1]) : null, awg: awg ? Number(awg[1] || awg[2]) : null, quote: text.slice(0, 140), page: page.number });
  }
  const code = find([/DIN\s*47100/i], () => 'din47100') || find([/\bnumbered\b|numbers?\s+(?:on|printed)|white numbers|nummeriert/i], () => 'numbered') || find([/0293-308|HD\s*308|VDE\s*0293/i], () => 'hd308');
  const put = (key, got) => { if (got) fields[key] = got; };
  put('coreCode', code);
  put('shield', find([/\b(?:un)?(?:shielded|screened)\b|\bbraid(?:ed|ing)?\b|geschirmt/i], (m) => !/^un/i.test(m[0])));
  put('jacketColor', find([/(?:outer sheath|sheath|jacket|outer jacket)[^\n]{0,60}?\b(black|white|gr[ea]y|red|blue|green|yellow|orange|beige)\b/i], (m) => m[1].toLowerCase()));
  put('impedanceOhm', find([/impedance[^\d]{0,30}(\d{2,3})\s*(?:±\s*\d+\s*)?(?:Ω|ohm)/i], (m) => Number(m[1])));
  put('outerDiameterMm', find([/(?:outer|outside|overall)\s*(?:diameter|Ø)[^\d]{0,20}(\d+(?:[.,]\d+)?)\s*mm/i], (m) => number(m[1])));
  put('cores', find([/(\d{1,3})\s*(?:cores?|conductors?)\b/i, /(?:number of (?:cores|conductors))\s*[:：]?\s*(\d{1,3})/i], (m) => Number(m[1])));
  put('awg', find([/(\d{1,2})\s*AWG\b/i, /AWG\s*#?\s*(\d{1,2})/i], (m) => Number(m[1])));
  put('bendRadius', find([/bend(?:ing)? radius[^\d]{0,40}(\d+(?:[.,]\d+)?\s*(?:x|×|mm)[^\n,;]{0,24})/i], (m) => m[1].trim()));
  const flat = /flexible flat cable|\bFFC\b/i.test(all) ? 'ffc' : /flat (?:ribbon )?cable|ribbon cable/i.test(all) ? 'flat-ribbon' : '';
  return { items, flat };
}

/** The proposal for a document: { kind, fields, groups, cables, notes, pages, scan }. */
export function proposeParts(pdf, fileName = '') {
  const pages = pdf.pages, common = commonFields(pages, fileName), { fields, all } = common, notes = [];
  const head = `${fields.description?.value || ''} ${fields.category?.value || ''} ${pages[0]?.lines.slice(0, 16).map((l) => l.cells.map((c) => c.text).join(' ')).join(' ') || ''} ${fileName.replace(/[_-]/g, ' ')}`;
  if (pages.every((page) => page.scan)) return { kind: 'connector', fields: {}, groups: [], cables: [], pages: pdf.count, scan: true, notes: ['The pages are pictures, without any text to read. Fill in the values from the document yourself.'] };
  const count = (test) => (head.match(test) || []).length * 3 + (all.match(test) || []).length;
  const cableWords = count(/\bcables?\b|\bsheath\b|\bjacket\b|\bcores?\b|\bstrand(s|ed)?\b/gi), connectorWords = count(/\bconnectors?\b|\bheaders?\b|\bhousings?\b|\bcircuits?\b|\breceptacles?\b|\bplugs?\b|\bcrimp/gi);
  const cable = cablesOf(pages, { ...common, fields: { ...fields } }), isCable = cable.items.length >= 2 ? cableWords * 2 > connectorWords : cableWords > connectorWords * 1.5;
  if (isCable) {
    const own = { ...fields }, again = cablesOf(pages, { ...common, fields: own }), code = own.coreCode?.value || 'hd308';
    for (const key of ['circuits', 'rows', 'pitchMm', 'color', 'heightMm', 'depthMm', 'gender', 'awgMin', 'awgMax']) if (!(again.flat && key === 'pitchMm')) delete own[key];
    let items = again.items;
    if (!items.length) {
      const series = seriesOf(pages)[0];
      items = series ? series.items.map((item) => ({ mpn: item.mpn, cores: item.pins, earth: false, crossSectionMm2: null, outerDiameterMm: null, awg: own.awg?.value || null, quote: item.line.cells.map((c) => c.text).join(' ').slice(0, 140), page: item.page.number }))
        : own.orderNumber ? [{ mpn: own.orderNumber.value, cores: own.cores?.value || null, earth: false, crossSectionMm2: null, outerDiameterMm: own.outerDiameterMm?.value || null, awg: own.awg?.value || null, quote: own.orderNumber.quote, page: own.orderNumber.page }] : [];
    }
    if (!items.length) notes.push('No order numbers with cores were found: add them by hand.');
    return { kind: 'cable', fields: own, flat: again.flat, coreCode: code, cables: items, groups: [], pages: pdf.count, scan: false, notes };
  }
  // connectors
  const groups = [], contacts = [];
  for (const page of pages) page.lines.forEach((line) => {
    const text = line.cells.map((c) => c.text).join(' '), range = /#\s*(\d{1,2})\s*(?:to|-|–|~)\s*#\s*(\d{1,2})/.exec(text);
    if (!range) return;
    const mpn = wordsOf(line).map((w) => isNumber(w.text)).find((w) => w && /[A-Z]/i.test(w)), insulation = /\)\s*(\d[.,]\d+)\s*(?:to|-|–|~)\s*(\d[.,]\d+)/.exec(text);
    if (mpn && !contacts.some((c) => c.mpn === mpn)) contacts.push({ mpn, awgMin: Math.max(Number(range[1]), Number(range[2])), awgMax: Math.min(Number(range[1]), Number(range[2])), insulationMm: insulation ? `${number(insulation[1])}–${number(insulation[2])}` : '', quote: text.slice(0, 140), page: page.number });
  });
  const series = seriesOf(pages).filter((group) => !group.items.some((item) => contacts.some((c) => c.mpn === item.mpn)));
  if (!fields.pitchMm) { for (const group of series) { const pitch = pitchOf(group.items); if (pitch) { fields.pitchMm = { value: pitch, quote: `the sizes of ${group.pattern} grow by ${pitch} mm a pin`, page: group.items[0].page.number }; break; } } }
  for (const group of series) {
    const what = kindOf(group, pages, head), pitch = fields.pitchMm?.value;
    let rows = fields.rows?.value || 1, sized = null;
    if (pitch) { const tried = (fields.rows ? [rows] : [1, 2]).map((r) => ({ r, got: widthsOf(group.items, pitch, r) })).filter((t) => t.got).sort((a, b) => b.got.support - a.got.support || Number(b.got.spans) - Number(a.got.spans)); if (tried[0]) { rows = tried[0].r; sized = tried[0].got; } }
    groups.push({ id: `g${groups.length + 1}`, pattern: group.pattern, ...what, rows, page: group.items[0].page.number, row: group.items[0].line.cells.map((c) => c.text).join('  ').slice(0, 140),
      items: group.items.map((item, k) => ({ mpn: item.mpn, pins: item.pins, widthMm: sized?.widths?.[k] ?? null })) });
  }
  if (!groups.length && fields.orderNumber && fields.circuits) {
    const what = kindOf({ items: [{ page: { lines: [] }, line: null, word: { x: 0, end: 0 } }] }, pages, head);
    groups.push({ id: 'g1', pattern: fields.orderNumber.value, ...what, rows: fields.rows?.value || 1, page: fields.orderNumber.page, row: fields.orderNumber.quote, items: [{ mpn: fields.orderNumber.value, pins: fields.circuits.value, widthMm: fields.widthMm?.value ?? null }] });
  }
  if (!groups.length) notes.push('No order numbers with pin counts were found: add them by hand.');
  return { kind: 'connector', fields, groups, contacts, cables: [], pages: pdf.count, scan: false, notes, colors: COLORS };
}
