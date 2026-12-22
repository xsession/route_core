// Reads the text of a PDF with the place of every piece, for the reader of data sheets (part-document.mjs). It needs
// nothing but Node: objects, object streams, Flate with predictors, LZW, ASCII filters, documents that open without a
// password though they are encrypted (RC4, AES-128, AES-256), simple and composite fonts. Pictures and drawings are not
// read; a page that is only a scan has no text, and says so.
import { createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { inflateSync, constants } from 'node:zlib';

const MOST = { bytes: 64 * 1024 * 1024, stream: 48 * 1024 * 1024, pages: 80, glyphs: 400000, depth: 6 };
class Name { constructor(name) { this.name = name; } }
class Ref { constructor(id) { this.id = id; } }
class Op { constructor(op) { this.op = op; } }
const SPACE = new Set([0, 9, 10, 12, 13, 32]), STOP = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));
const latin = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('latin1');

/** Reads tokens and objects from bytes. */
class Reader {
  constructor(bytes, at = 0) { this.b = bytes; this.at = at; }
  skip() {
    for (;;) {
      while (this.at < this.b.length && SPACE.has(this.b[this.at])) this.at += 1;
      if (this.b[this.at] !== 37) return;
      while (this.at < this.b.length && this.b[this.at] !== 10 && this.b[this.at] !== 13) this.at += 1;
    }
  }
  word() { const from = this.at; while (this.at < this.b.length && !SPACE.has(this.b[this.at]) && !STOP.has(this.b[this.at])) this.at += 1; return latin(this.b.subarray(from, this.at)); }
  /** The next object; undefined at the end. `refs` joins "12 0 R". */
  next(refs = true, depth = 0) {
    this.skip();
    const c = this.b[this.at];
    if (c === undefined || depth > 60) { this.at = c === undefined ? this.at : this.b.length; return undefined; }
    if (c === 47) { this.at += 1; return new Name(this.word().replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))); }
    if (c === 40) return this.string();
    if (c === 60 && this.b[this.at + 1] === 60) {
      this.at += 2;
      const dict = {};
      for (;;) {
        this.skip();
        if (this.b[this.at] === 62) { this.at += 2; return dict; }
        const key = this.next(refs, depth + 1);
        if (key === undefined) return dict;
        if (!(key instanceof Name)) continue;
        this.skip();
        if (this.b[this.at] === 62) continue;
        dict[key.name] = this.next(refs, depth + 1);
      }
    }
    if (c === 60) {
      const end = this.b.indexOf(62, this.at), hex = latin(this.b.subarray(this.at + 1, end < 0 ? this.b.length : end)).replace(/[^0-9a-f]/gi, '');
      this.at = end < 0 ? this.b.length : end + 1;
      return Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex');
    }
    if (c === 91) {
      this.at += 1;
      const list = [];
      for (;;) {
        this.skip();
        if (this.b[this.at] === 93) { this.at += 1; return list; }
        const item = this.next(refs, depth + 1);
        if (item === undefined) return list;
        list.push(item);
      }
    }
    if (STOP.has(c)) { this.at += 1; return new Op(String.fromCharCode(c)); }
    const word = this.word();
    if (/^[+-]?(\d+\.?\d*|\.\d+)/.test(word) || /^[+-]+\d/.test(word)) {
      const value = parseFloat(word.replace(/^[+-]*-/, '-'));
      if (refs && /^\d+$/.test(word)) {                                 // perhaps "12 0 R"
        const back = this.at;
        this.skip();
        if (/^\d+$/.test(this.word())) { this.skip(); if (this.b[this.at] === 82 && (this.at + 1 >= this.b.length || SPACE.has(this.b[this.at + 1]) || STOP.has(this.b[this.at + 1]))) { this.at += 1; return new Ref(value); } }
        this.at = back;
      }
      return value;
    }
    return word === 'true' ? true : word === 'false' ? false : word === 'null' ? null : new Op(word);
  }
  string() {
    const out = [];
    let deep = 1;
    this.at += 1;
    while (this.at < this.b.length) {
      let c = this.b[this.at]; this.at += 1;
      if (c === 40) deep += 1;
      else if (c === 41) { deep -= 1; if (!deep) break; }
      else if (c === 92) {
        c = this.b[this.at]; this.at += 1;
        const plain = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[c];
        if (plain) c = plain;
        else if (c >= 48 && c <= 55) { let n = c - 48; for (let k = 0; k < 2 && this.b[this.at] >= 48 && this.b[this.at] <= 55; k += 1) { n = n * 8 + this.b[this.at] - 48; this.at += 1; } c = n & 255; }
        else if (c === 13) { if (this.b[this.at] === 10) this.at += 1; continue; }
        else if (c === 10) continue;
      }
      out.push(c);
    }
    return Buffer.from(out);
  }
}

// --- filters ----------------------------------------------------------------------------------------------------------
function lzw(data, early) {
  const out = [];
  let table = [], bits = 9, hold = 0, have = 0, before = null;
  const clear = () => { table = Array.from({ length: 256 }, (_, k) => [k]); table.push(null, null); bits = 9; before = null; };
  clear();
  for (const byte of data) {
    hold = (hold << 8) | byte; have += 8;
    if (have < bits) continue;
    have -= bits;
    const code = (hold >> have) & ((1 << bits) - 1);
    hold &= (1 << have) - 1;
    if (code === 256) { clear(); continue; }
    if (code === 257) break;
    const entry = code < table.length ? table[code] : before ? [...before, before[0]] : null;
    if (!entry || out.length > MOST.stream) break;
    for (const value of entry) out.push(value);
    if (before) table.push([...before, entry[0]]);
    before = entry;
    bits = table.length + early >= 2048 ? 12 : table.length + early >= 1024 ? 11 : table.length + early >= 512 ? 10 : 9;
  }
  return Buffer.from(out);
}
function ascii85(data) {
  const out = [];
  let group = [];
  const flush = (count) => { while (group.length < 5) group.push(84); let n = 0; for (const v of group) n = n * 85 + v; for (let k = 0; k < count; k += 1) out.push(Math.floor(n / 256 ** (3 - k)) & 255); group = []; };
  for (const c of data) {
    if (c === 126) break;
    if (c === 122 && !group.length) { out.push(0, 0, 0, 0); continue; }
    if (c < 33 || c > 117) continue;
    group.push(c - 33);
    if (group.length === 5) flush(4);
  }
  if (group.length > 1) flush(group.length - 1);
  return Buffer.from(out);
}
function unpredict(data, parms) {
  const kind = parms.Predictor || 1;
  if (kind < 2) return data;
  const bytes = Math.max(1, Math.ceil(((parms.Colors || 1) * (parms.BitsPerComponent || 8)) / 8)), wide = Math.ceil(((parms.Columns || 1) * (parms.Colors || 1) * (parms.BitsPerComponent || 8)) / 8);
  if (kind === 2) { const out = Buffer.from(data); if ((parms.BitsPerComponent || 8) === 8) for (let y = 0; y + wide <= out.length; y += wide) for (let x = bytes; x < wide; x += 1) out[y + x] = (out[y + x] + out[y + x - bytes]) & 255; return out; }
  const rows = Math.floor(data.length / (wide + 1)), out = Buffer.alloc(rows * wide);
  for (let y = 0; y < rows; y += 1) {
    const type = data[y * (wide + 1)];
    for (let x = 0; x < wide; x += 1) {
      const raw = data[y * (wide + 1) + 1 + x], a = x >= bytes ? out[y * wide + x - bytes] : 0, b = y ? out[(y - 1) * wide + x] : 0, c = y && x >= bytes ? out[(y - 1) * wide + x - bytes] : 0;
      let add = 0;
      if (type === 1) add = a; else if (type === 2) add = b; else if (type === 3) add = (a + b) >> 1;
      else if (type === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[y * wide + x] = (raw + add) & 255;
    }
  }
  return out;
}

// --- documents that open without a password ---------------------------------------------------------------------------
const PAD = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...parts) => { const h = createHash('md5'); for (const part of parts) h.update(part); return h.digest(); };
function rc4(key, data) {
  const s = Uint8Array.from({ length: 256 }, (_, k) => k), out = Buffer.alloc(data.length);
  for (let i = 0, j = 0; i < 256; i += 1) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  for (let k = 0, i = 0, j = 0; k < data.length; k += 1) { i = (i + 1) & 255; j = (j + s[i]) & 255; [s[i], s[j]] = [s[j], s[i]]; out[k] = data[k] ^ s[(s[i] + s[j]) & 255]; }
  return out;
}
function aes(key, iv, data) { const d = createDecipheriv(`aes-${key.length * 8}-cbc`, key, iv); d.setAutoPadding(false); return Buffer.concat([d.update(data.subarray(0, data.length - (data.length % 16))), d.final()]); }
function hash2b(salt) {
  let k = createHash('sha256').update(salt).digest();
  for (let i = 0; ; i += 1) {
    const block = Buffer.concat(Array(64).fill(k)), c = createCipheriv('aes-128-cbc', k.subarray(0, 16), k.subarray(16, 32));
    c.setAutoPadding(false);
    const e = Buffer.concat([c.update(block), c.final()]), kind = e.subarray(0, 16).reduce((sum, v) => sum + v, 0) % 3;
    k = createHash(['sha256', 'sha384', 'sha512'][kind]).update(e).digest();
    if (i >= 63 && e[e.length - 1] <= i - 31) return k.subarray(0, 32);
  }
}
/** Gives (object number, bytes) => bytes in clear, or null when a password is needed. */
function opener(encrypt, id) {
  const v = encrypt.V || 0, r = encrypt.R || 2, o = encrypt.O, u = encrypt.U;
  if (!Buffer.isBuffer(o) || !Buffer.isBuffer(u)) return null;
  const method = v >= 4 ? encrypt.CF?.[encrypt.StmF?.name || 'StdCF']?.CFM?.name || 'None' : 'V2';
  if (v >= 5) {
    const check = r >= 6 ? hash2b(u.subarray(32, 40)) : createHash('sha256').update(u.subarray(32, 40)).digest();
    if (!check.equals(u.subarray(0, 32))) return null;
    const key = aes(r >= 6 ? hash2b(u.subarray(40, 48)) : createHash('sha256').update(u.subarray(40, 48)).digest(), Buffer.alloc(16), encrypt.UE.subarray(0, 32));
    return (_, data) => (method === 'None' || data.length < 32 ? data : unpad(aes(key, data.subarray(0, 16), data.subarray(16))));
  }
  const size = v === 1 ? 5 : Math.min(16, Math.max(5, (encrypt.Length || (v >= 4 ? 128 : 40)) / 8)), flags = Buffer.alloc(4);
  flags.writeInt32LE((encrypt.P || 0) | 0);
  let key = md5(PAD, o.subarray(0, 32), flags, id, ...(r >= 4 && encrypt.EncryptMetadata === false ? [Buffer.from([255, 255, 255, 255])] : []));
  if (r >= 3) for (let k = 0; k < 50; k += 1) key = md5(key.subarray(0, size));
  key = key.subarray(0, size);
  let test;
  if (r >= 3) { test = rc4(key, md5(PAD, id)); for (let k = 1; k < 20; k += 1) test = rc4(Buffer.from(key.map((b) => b ^ k)), test); } else test = rc4(key, PAD);
  if (!test.subarray(0, 16).equals(u.subarray(0, 16))) return null;
  return (num, data) => {
    if (method === 'None') return data;
    const tail = Buffer.from([num & 255, (num >> 8) & 255, (num >> 16) & 255, 0, 0]), own = md5(key, tail, ...(method === 'AESV2' ? [Buffer.from('sAlT')] : [])).subarray(0, Math.min(16, size + 5));
    return method === 'AESV2' ? (data.length < 32 ? data : unpad(aes(own, data.subarray(0, 16), data.subarray(16)))) : rc4(own, data);
  };
}
const unpad = (data) => { const n = data[data.length - 1]; return n >= 1 && n <= 16 ? data.subarray(0, data.length - n) : data; };

// --- the document ------------------------------------------------------------------------------------------------------
class Document {
  constructor(bytes) {
    this.b = bytes; this.objects = new Map(); this.trailer = {}; this.open = (_, data) => data;
    const text = latin(bytes), find = /(\d{1,8})[ \t\r\n]+(\d{1,5})[ \t\r\n]+obj\b|\btrailer\b/g;
    for (let m = find.exec(text); m; m = find.exec(text)) {
      const reader = new Reader(bytes, find.lastIndex), value = reader.next();
      if (m[1] === undefined) { if (value && typeof value === 'object') this.trailer = { ...value, ...this.trailer, ...(value.Root ? { Root: value.Root } : {}) }; continue; }
      const entry = { value, id: Number(m[1]) };
      reader.skip();
      if (bytes[reader.at] === 115 && text.startsWith('stream', reader.at)) {
        let from = reader.at + 6;
        if (bytes[from] === 13) from += 1;
        if (bytes[from] === 10) from += 1;
        const given = typeof value?.Length === 'number' ? value.Length : -1;
        let end = given >= 0 && /^\s*endstream/.test(text.slice(from + given, from + given + 20)) ? from + given : text.indexOf('endstream', from);
        if (end < 0) end = bytes.length;
        entry.data = bytes.subarray(from, end); entry.loose = !(given >= 0);
        find.lastIndex = Math.max(end, find.lastIndex);
        if (value?.Type?.name === 'XRef') this.trailer = { ...value, ...this.trailer, ...(value.Root ? { Root: value.Root } : {}) };
      } else find.lastIndex = Math.max(reader.at, find.lastIndex);
      this.objects.set(entry.id, entry);
    }
    const encrypt = this.get(this.trailer.Encrypt);
    if (encrypt) {
      const plain = Object.fromEntries(Object.entries(encrypt).map(([k, x]) => [k, this.get(x)])), id = this.get(this.trailer.ID)?.[0];
      const open = opener(plain, Buffer.isBuffer(id) ? id : Buffer.alloc(0));
      if (!open) throw new Error('The PDF needs a password: save a copy without one first.');
      this.open = open;
    }
    for (const entry of [...this.objects.values()]) {
      if (entry.value?.Type?.name !== 'ObjStm') continue;
      const data = this.data(entry), reader = new Reader(data), pairs = [];
      for (let k = 0; k < (this.get(entry.value.N) || 0) && k < 20000; k += 1) pairs.push([reader.next(false), reader.next(false)]);
      for (const [id, at] of pairs) if (typeof id === 'number' && !(this.objects.get(id)?.direct)) { const known = this.objects.get(id); if (!known || known.packed) this.objects.set(id, { id, packed: true, value: new Reader(data, this.get(entry.value.First) + at).next() }); }
    }
  }
  entry(value) { return value instanceof Ref ? this.objects.get(value.id) : null; }
  get(value) { for (let k = 0; k < 20 && value instanceof Ref; k += 1) value = this.objects.get(value.id)?.value; return value; }
  /** A stream's bytes, all filters undone. */
  data(entry) {
    if (!entry?.data) return Buffer.alloc(0);
    if (entry.clear) return entry.clear;
    const list = (value) => { const got = this.get(value); return got === undefined || got === null ? [] : Array.isArray(got) ? got.map((x) => this.get(x)) : [got]; };
    let raw = entry.data;
    if (entry.loose) { let end = raw.length; const length = this.get(entry.value.Length); if (typeof length === 'number' && length <= end) end = length; else while (end && (raw[end - 1] === 10 || raw[end - 1] === 13)) end -= 1; raw = raw.subarray(0, end); }
    let data = entry.value?.Type?.name === 'XRef' ? raw : this.open(entry.id, raw);
    const filters = list(entry.value.Filter ?? entry.value.F), parms = list(entry.value.DecodeParms ?? entry.value.DP);
    filters.forEach((filter, k) => {
      const own = Object.fromEntries(Object.entries(parms[k] || {}).map(([key, x]) => [key, this.get(x)]));
      if (filter.name === 'FlateDecode' || filter.name === 'Fl') data = unpredict(inflate(data), own);
      else if (filter.name === 'LZWDecode' || filter.name === 'LZW') data = unpredict(lzw(data, own.EarlyChange ?? 1), own);
      else if (filter.name === 'ASCII85Decode' || filter.name === 'A85') data = ascii85(data);
      else if (filter.name === 'ASCIIHexDecode' || filter.name === 'AHx') data = Buffer.from(latin(data).replace(/>.*/s, '').replace(/[^0-9a-f]/gi, ''), 'hex');
      else if (filter.name !== 'Crypt') data = Buffer.alloc(0);           // a picture
    });
    entry.clear = data;
    return data;
  }
}
function inflate(data) { try { return inflateSync(data, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: MOST.stream }); } catch { return Buffer.alloc(0); } }

// --- fonts --------------------------------------------------------------------------------------------------------------
const GLYPHS = { space: ' ', hyphen: '-', minus: '−', period: '.', comma: ',', colon: ':', semicolon: ';', slash: '/', backslash: '\\', parenleft: '(', parenright: ')', bracketleft: '[', bracketright: ']', plus: '+', equal: '=', percent: '%', numbersign: '#', ampersand: '&', asterisk: '*', at: '@', quotesingle: "'", quoteright: '’', quoteleft: '‘', quotedbl: '"', quotedblleft: '“', quotedblright: '”',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', degree: '°', plusminus: '±', multiply: '×', mu: 'µ', Omega: 'Ω', Ohm: 'Ω', phi: 'φ', Phi: 'Φ', oslash: 'ø', Oslash: 'Ø', diameter: '⌀', bullet: '•', endash: '–', emdash: '—', fi: 'fi', fl: 'fl', ffi: 'ffi', ff: 'ff', less: '<', greater: '>', lessequal: '≤', greaterequal: '≥', underscore: '_', registered: '®', trademark: '™', copyright: '©',
  adieresis: 'ä', odieresis: 'ö', udieresis: 'ü', Adieresis: 'Ä', Odieresis: 'Ö', Udieresis: 'Ü', germandbls: 'ß', eacute: 'é', twosuperior: '²', threesuperior: '³', onehalf: '½', question: '?', exclam: '!', bar: '|', asciitilde: '~', braceleft: '{', braceright: '}', dollar: '$', filledbox: '■', nbspace: ' ', sfthyphen: '-' };
const MAC = { 0xa1: '°', 0xb1: '±', 0xa5: '•', 0xd0: '–', 0xd1: '—', 0xd2: '“', 0xd3: '”', 0xd4: '‘', 0xd5: '’', 0xde: 'fi', 0xdf: 'fl', 0xa8: '®', 0xa9: '©', 0xaa: '™', 0xb5: 'µ', 0xbd: 'Ω', 0x80: 'Ä', 0x85: 'Ö', 0x86: 'Ü', 0x8a: 'ä', 0x9a: 'ö', 0x9f: 'ü', 0xa7: 'ß', 0xbf: 'ø', 0xaf: 'Ø', 0xb2: '≤', 0xb3: '≥', 0xca: ' ' };
const win = new TextDecoder('windows-1252');
const utf16 = (bytes) => { let out = ''; for (let k = 0; k + 1 < bytes.length; k += 2) out += String.fromCharCode(bytes[k] * 256 + bytes[k + 1]); return out; };
const glyph = (name) => GLYPHS[name] ?? (name.length === 1 ? name : /^uni[0-9A-F]{4}/i.test(name) ? String.fromCharCode(parseInt(name.slice(3, 7), 16)) : /^u[0-9A-F]{4,5}$/i.test(name) ? String.fromCodePoint(Math.min(0x10ffff, parseInt(name.slice(1), 16))) : name.includes('.') ? glyph(name.split('.')[0] || '?') : '');

function readCMap(data) {
  const map = new Map(), sizes = new Set(), reader = new Reader(data), number = (b) => b.reduce((sum, v) => sum * 256 + v, 0);
  let stack = [];
  for (let token = reader.next(false); token !== undefined; token = reader.next(false)) {
    if (!(token instanceof Op)) { stack.push(token); continue; }
    if (token.op === 'endcodespacerange') for (const b of stack) { if (Buffer.isBuffer(b)) sizes.add(b.length); }
    if (token.op === 'endbfchar') for (let k = 0; k + 1 < stack.length; k += 2) { if (Buffer.isBuffer(stack[k]) && Buffer.isBuffer(stack[k + 1])) map.set(number(stack[k]), utf16(stack[k + 1])); }
    if (token.op === 'endbfrange') for (let k = 0; k + 2 < stack.length; k += 3) {
      const [a, b, to] = stack.slice(k, k + 3);
      if (!Buffer.isBuffer(a) || !Buffer.isBuffer(b)) continue;
      const from = number(a), most = Math.min(number(b), from + 65535);
      for (let code = from; code <= most; code += 1) {
        if (Array.isArray(to)) { if (Buffer.isBuffer(to[code - from])) map.set(code, utf16(to[code - from])); }
        else if (Buffer.isBuffer(to)) { const text = utf16(to); map.set(code, text.slice(0, -1) + String.fromCharCode(text.charCodeAt(text.length - 1) + code - from)); }
      }
    }
    stack = [];
  }
  return { map, size: sizes.size === 1 ? [...sizes][0] : 0 };
}
const eucjp = new TextDecoder('euc-jp');
/** The characters a data sheet needs of Adobe's character collections, for fonts that say no Unicode of their own. */
function collection(order, cid) {
  if (!['Japan1', 'GB1', 'CNS1', 'Korea1'].includes(order)) return '';
  if (cid >= 1 && cid <= 95) return String.fromCharCode(cid + 31);
  if (order !== 'Japan1') return '';
  if (cid >= 231 && cid <= 325) return String.fromCharCode(cid - 199);
  if (cid === 112) return 'fi';
  if (cid === 113) return 'fl';
  if (cid >= 633 && cid <= 740) return eucjp.decode(Uint8Array.of(cid < 727 ? 0xa1 : 0xa2, 0xa1 + (cid < 727 ? cid - 633 : cid - 727)));
  if (cid >= 780 && cid <= 841) return String.fromCharCode(cid < 790 ? cid - 780 + 48 : cid < 816 ? cid - 790 + 65 : cid - 816 + 97);
  if (cid >= 1011 && cid <= 1058) return eucjp.decode(Uint8Array.of(0xa6, (cid < 1035 ? 0xa1 : 0xc1 - 24) + cid - 1011));
  return '';
}
/** A font as a function: bytes => [{ text, wide (of 1000), space }]. */
function readFont(doc, dict) {
  const g = (value) => doc.get(value), unicode = doc.entry(dict.ToUnicode) ? readCMap(doc.data(doc.entry(dict.ToUnicode))) : null;
  if (g(dict.Subtype)?.name === 'Type0') {
    const child = g(g(dict.DescendantFonts)?.[0]) || {}, usual = g(child.DW) ?? 1000, wide = new Map(), list = g(child.W) || [];
    for (let k = 0; k < list.length;) {
      const from = g(list[k]), then = g(list[k + 1]);
      if (Array.isArray(then)) { then.forEach((w, n) => wide.set(from + n, g(w))); k += 2; }
      else { const w = g(list[k + 2]); for (let c = from; c <= Math.min(then, from + 65535); c += 1) wide.set(c, w); k += 3; }
    }
    const name = g(dict.Encoding)?.name || '', own = /RKSJ/.test(name) ? 'shift_jis' : /GBK|GB-EUC|GBpc/.test(name) ? 'gbk' : /B5|ETen/.test(name) ? 'big5' : /KSC/.test(name) ? 'euc-kr' : /UCS2|UTF16/.test(name) ? 'utf-16be' : '';
    const decoder = own ? new TextDecoder(own) : null, order = latin(g(g(child.CIDSystemInfo)?.Ordering) || Buffer.alloc(0));
    return (bytes) => {
      const out = [];
      for (let k = 0; k < bytes.length;) {
        const two = own && own !== 'utf-16be' ? (own === 'shift_jis' ? (bytes[k] >= 0x81 && bytes[k] <= 0x9f) || bytes[k] >= 0xe0 : bytes[k] >= 0x81) : true, size = Math.min(two ? 2 : 1, bytes.length - k), code = size === 2 ? bytes[k] * 256 + bytes[k + 1] : bytes[k];
        const text = unicode?.map.get(code) ?? (decoder ? decoder.decode(bytes.subarray(k, k + size)) : collection(order, code));
        out.push({ text, wide: wide.get(code) ?? (size === 1 ? 500 : usual), space: size === 1 && code === 32 });
        k += size;
      }
      return out;
    };
  }
  const first = g(dict.FirstChar) || 0, widths = (g(dict.Widths) || []).map(g), encoding = g(dict.Encoding), base = (encoding?.name || g(encoding?.BaseEncoding)?.name || ''), names = [];
  let at = 0;
  for (const item of g(encoding?.Differences) || []) { const value = g(item); if (typeof value === 'number') at = value; else if (value instanceof Name) { names[at] = value.name; at += 1; } }
  const symbol = /Symbol/.test(g(dict.BaseFont)?.name || '') ? { 0x57: 'Ω', 0x6d: 'µ', 0xb0: '°', 0xb1: '±', 0xb4: '×', 0x66: 'φ', 0xb7: '•', 0xa3: '≤', 0xb3: '≥' } : null;
  const chars = Array.from({ length: 256 }, (_, code) => unicode?.map.get(code) ?? (names[code] !== undefined ? glyph(names[code]) : symbol?.[code] ?? (/Mac/.test(base) && code > 126 ? MAC[code] ?? '' : code < 32 ? '' : win.decode(Uint8Array.of(code)))));
  const kind3 = g(dict.Subtype)?.name === 'Type3' ? Math.abs(g(dict.FontMatrix)?.[0] || 0.001) * 1000 : 1, missing = g(g(dict.FontDescriptor)?.MissingWidth) ?? 520;
  return (bytes) => Array.from(bytes, (code) => ({ text: chars[code], wide: (widths[code - first] ?? missing) * kind3, space: code === 32 }));
}

// --- a page's glyphs --------------------------------------------------------------------------------------------------
const times = (a, b) => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
function run(doc, data, resources, matrix, out, fonts, depth) {
  const reader = new Reader(data), saved = [];
  let ctm = matrix, stack = [], font = null, size = 1, charGap = 0, wordGap = 0, stretch = 1, lead = 0, rise = 0, tm = [1, 0, 0, 1, 0, 0], line = tm;
  const own = doc.get(resources) || {};
  const show = (bytes) => {
    if (!font || !Buffer.isBuffer(bytes)) return;
    for (const one of font(bytes)) {
      const at = times([size * stretch, 0, 0, size, 0, rise], times(tm, ctm)), move = ((one.wide / 1000) * size + charGap + (one.space ? wordGap : 0)) * stretch;
      if (one.text && out.glyphs.length < MOST.glyphs) out.glyphs.push({ text: one.text, x: at[4], y: at[5], dx: (at[0] * one.wide) / 1000, dy: (at[1] * one.wide) / 1000, size: Math.hypot(at[2], at[3]) });
      tm = times([1, 0, 0, 1, move, 0], tm);
    }
  };
  const newline = (x, y) => { line = times([1, 0, 0, 1, x, y], line); tm = line; };
  for (let token = reader.next(false); token !== undefined; token = reader.next(false)) {
    if (!(token instanceof Op)) { stack.push(token); if (stack.length > 5000) stack = []; continue; }
    const s = stack, n = (k) => (typeof s[k] === 'number' ? s[k] : 0);
    stack = [];
    switch (token.op) {
      case 'q': if (saved.length < 500) saved.push([ctm, font, size, charGap, wordGap, stretch, lead, rise]); break;
      case 'Q': if (saved.length) [ctm, font, size, charGap, wordGap, stretch, lead, rise] = saved.pop(); break;
      case 'cm': ctm = times([n(0), n(1), n(2), n(3), n(4), n(5)], ctm); break;
      case 'BT': tm = [1, 0, 0, 1, 0, 0]; line = tm; break;
      case 'Tf': {
        const given = doc.get(own.Font)?.[s[0]?.name], key = given instanceof Ref ? given.id : given, dict = doc.get(given);
        if (dict && !fonts.has(key)) { try { fonts.set(key, readFont(doc, dict)); } catch { fonts.set(key, null); } }
        font = fonts.get(key) || null; size = n(1); break;
      }
      case 'Tc': charGap = n(0); break;
      case 'Tw': wordGap = n(0); break;
      case 'Tz': stretch = n(0) / 100; break;
      case 'TL': lead = n(0); break;
      case 'Ts': rise = n(0); break;
      case 'Td': newline(n(0), n(1)); break;
      case 'TD': lead = -n(1); newline(n(0), n(1)); break;
      case 'Tm': line = [n(0), n(1), n(2), n(3), n(4), n(5)]; tm = line; break;
      case 'T*': newline(0, -lead); break;
      case 'Tj': show(s[0]); break;
      case "'": newline(0, -lead); show(s[0]); break;
      case '"': wordGap = n(0); charGap = n(1); newline(0, -lead); show(s[2]); break;
      case 'TJ': for (const item of Array.isArray(s[0]) ? s[0] : []) { if (typeof item === 'number') tm = times([1, 0, 0, 1, (-item / 1000) * size * stretch, 0], tm); else show(item); } break;
      case 'Do': {
        const form = doc.entry(doc.get(own.XObject)?.[s[0]?.name]), kind = doc.get(form?.value?.Subtype)?.name;
        if (kind === 'Image') { const box = Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2]); out.picture = Math.max(out.picture, box); }
        if (kind === 'Form' && depth < MOST.depth) run(doc, doc.data(form), form.value.Resources ?? resources, times((doc.get(form.value.Matrix) || [1, 0, 0, 1, 0, 0]).map((v) => doc.get(v)), ctm), out, fonts, depth + 1);
        break;
      }
      case 'BI': {                                                       // a picture inside the page's own stream
        const text = latin(data.subarray(reader.at)), end = /\sEI(?=\s|$)/.exec(text.slice(Math.max(0, text.search(/\sID\s/))));
        reader.at += end ? Math.max(0, text.search(/\sID\s/)) + end.index + 3 : text.length;
        break;
      }
      default:
    }
  }
}

/** Puts glyphs into lines and cells: a wide gap begins a new cell. y runs down from the top of the page. */
export function linesOf(glyphs, height) {
  const flat = glyphs.filter((g) => Math.abs(g.dy) <= Math.abs(g.dx) * 0.1 && g.dx >= 0 && g.size > 0.5).map((g) => ({ ...g, y: height - g.y })), rows = [];
  flat.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const g of flat) {
    let row = null;
    for (let k = rows.length - 1; k >= Math.max(0, rows.length - 6); k -= 1) if (Math.abs(rows[k].y - g.y) <= Math.min(rows[k].size, g.size) * 0.35) { row = rows[k]; break; }
    if (row) { row.glyphs.push(g); if (g.size > row.size) { row.size = g.size; } } else rows.push({ y: g.y, size: g.size, glyphs: [g] });
  }
  return rows.map((row) => {
    const cells = [], sorted = row.glyphs.sort((a, b) => a.x - b.x);
    let cell = null, last = null;
    for (const g of sorted) {
      if (last && g.text === last.text && Math.abs(g.x - last.x) < g.size * 0.12) continue;      // painted twice, for bold
      const gap = last ? g.x - (last.x + last.dx) : 0, blank = !g.text.trim();
      if (!cell || gap > Math.max(g.size, last.size) * 0.95) { if (blank) { last = g; continue; } cell = { x: g.x, end: g.x, text: '' }; cells.push(cell); }
      else if (gap > g.size * 0.17 && !cell.text.endsWith(' ') && !blank) cell.text += ' ';
      if (!(blank && cell.text.endsWith(' '))) cell.text += blank ? ' ' : g.text;
      if (!blank) cell.end = g.x + g.dx;
      last = blank ? last && { ...g } : g;
    }
    for (const one of cells) one.text = one.text.normalize('NFKC').replace(/[\u2010\u2011\u2212\u00ad]/g, '-').trim();
    return { y: row.y, size: row.size, cells: cells.filter((one) => one.text) };
  }).filter((row) => row.cells.length).sort((a, b) => a.y - b.y);
}

/** The pages of a PDF: { pages: [{ number, width, height, lines: [{ y, size, cells: [{ x, end, text }] }], scan }], count }. */
export function readPdf(bytes) {
  if (bytes.length > MOST.bytes) throw new Error('The document must be 64 MB or smaller.');
  if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('This is not a PDF.');
  const doc = new Document(bytes), pages = [], fonts = new Map(), seen = new Set();
  const walk = (value, from) => {
    const key = value instanceof Ref ? value.id : value, node = doc.get(value);
    if (!node || seen.has(key) || pages.length >= 5000) return;
    seen.add(key);
    const all = { ...from };
    for (const name of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) if (node[name] !== undefined) all[name] = node[name];
    const kids = doc.get(node.Kids);
    if (Array.isArray(kids)) for (const kid of kids) walk(kid, all);
    else pages.push({ node, all });
  };
  walk(doc.get(doc.trailer.Root)?.Pages, {});
  if (!pages.length) for (const entry of doc.objects.values()) if (entry.value?.Type?.name === 'Page') pages.push({ node: entry.value, all: entry.value });      // a broken page tree
  if (!pages.length) throw new Error('No pages could be read: the PDF is damaged.');
  return { count: pages.length, pages: pages.slice(0, MOST.pages).map(({ node, all }, k) => {
    const box = (doc.get(all.CropBox) || doc.get(all.MediaBox) || [0, 0, 595, 842]).map((v) => Number(doc.get(v)) || 0), turn = ((((doc.get(all.Rotate) || 0) % 360) + 360) % 360), w = Math.abs(box[2] - box[0]), h = Math.abs(box[3] - box[1]);
    const x0 = Math.min(box[0], box[2]), y0 = Math.min(box[1], box[3]);
    const matrix = turn === 90 ? [0, -1, 1, 0, -y0, w + x0] : turn === 180 ? [-1, 0, 0, -1, w + x0, h + y0] : turn === 270 ? [0, 1, -1, 0, h + y0, -x0] : [1, 0, 0, 1, -x0, -y0];
    const contents = doc.get(node.Contents), streams = Array.isArray(contents) ? contents : [node.Contents], out = { glyphs: [], picture: 0 }, width = turn % 180 ? h : w, height = turn % 180 ? w : h;
    try { run(doc, Buffer.concat(streams.flatMap((s) => [doc.data(doc.entry(s)), Buffer.from('\n')])), all.Resources, matrix, out, fonts, 0); } catch (error) { if (error instanceof RangeError) throw error; }
    return { number: k + 1, width, height, lines: linesOf(out.glyphs, height), scan: out.glyphs.length < 20 };
  }) };
}
