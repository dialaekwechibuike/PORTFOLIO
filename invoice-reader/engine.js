/* Invoice reader, online version. The Python program read every made-up document once (data.json).
   This file does the rest in the visitor's browser: checks, decisions, audit trail and export. Nothing is sent to a server. */
(function (root) {
'use strict';
class Refused extends Error {}
// ---- exact decimal numbers, like Python's Decimal
const P = k => 10n ** BigInt(k), abs = n => n < 0n ? -n : n;
class Dec {
  constructor(n, s) { this.n = n; this.s = s; }
  static of(v) { const m = /^([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d+))?$/i.exec(String(v)); if (!m || !(m[2] + m[3])) return null;
    let n = BigInt(m[2] + m[3]), s = m[3].length - +(m[4] || 0); if (Math.abs(s) > 60) return null; if (s < 0) { n *= P(-s); s = 0; } return new Dec(m[1] === '-' ? -n : n, s); }
  al(o) { const s = Math.max(this.s, o.s); return [this.n * P(s - this.s), o.n * P(s - o.s), s]; }
  add(o) { const [a, b, s] = this.al(o); return new Dec(a + b, s); }
  sub(o) { const [a, b, s] = this.al(o); return new Dec(a - b, s); }
  mul(o) { return new Dec(this.n * o.n, this.s + o.s); }
  pct() { return new Dec(this.n, this.s + 2); }
  cmp(o) { const [a, b] = this.al(o); return a < b ? -1 : a > b ? 1 : 0; }
  abs() { return new Dec(abs(this.n), this.s); }
  cents() { return this.s <= 2 ? new Dec(this.n * P(2 - this.s), 2) : new Dec(half(this.n, P(this.s - 2)), 2); }
  num() { return Number(this.str()); }
  str() { const t = abs(this.n).toString().padStart(this.s + 1, '0'); return (this.n < 0n ? '-' : '') + (this.s ? t.slice(0, -this.s) + '.' + t.slice(-this.s) : t); }
}
const half = (a, b) => { const neg = (a < 0n) !== (b < 0n), x = abs(a), y = abs(b), q = (2n * x + y) / (2n * y); return neg ? -q : q; };
const per = (t, q) => new Dec(half(t.n * P(q.s) * 100n, q.n * P(t.s)), 2); // t / q in cents
const Z = Dec.of('0'), TOL = Dec.of('0.01'), far = (a, b) => a.sub(b).abs().cmp(TOL) > 0;

const NAMES = { supplier_name: 'Supplier', supplier_vat_id: 'VAT ID', invoice_number: 'Invoice number', invoice_date: 'Date', due_date: 'Pay until', net_total: 'Net', vat_total: 'VAT', gross_total: 'Total', iban: 'IBAN', currency: 'Currency', vat_breakdown: 'VAT split', document_type: 'Document type' };
const AMOUNTS = ['net_total', 'vat_total', 'gross_total', 'allowance_total'], LINE = ['quantity', 'unit_price', 'discount_percent', 'discount_amount', 'total', 'vat_rate'];
const FIELDS = ['supplier_name', 'supplier_vat_id', 'invoice_number', 'invoice_date', 'due_date', 'net_total', 'vat_total', 'gross_total', 'iban', 'po_number'];

function dec(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  let s = String(v).replace(/[€%\s]|EUR/g, '');
  if (s.endsWith('-')) s = '-' + s.slice(0, -1);
  if (s.includes(',')) s = s.replace(/\./g, '').replace(/,/g, '.');
  else if (typeof v === 'string' && /^-?[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const d = Dec.of(s); return d && d.abs().cmp(Dec.of('1000000000000')) < 0 ? d : null;
}
const num = d => d === null ? null : d.num();
function de(d) { const [a, b] = d.cents().abs().str().split('.'); return (d.cents().n < 0n ? '-' : '') + a.replace(/\B(?=(\d{3})+$)/g, '.') + ',' + b + ' €'; }
const key = s => String(s || '').toLowerCase().replace(/[^0-9a-zäöüß]/g, '');
const issue = (level, code, text, field = null, line = null) => ({ level, code, text, field, line });
function parseDate(v) {
  const s = String(v).trim(); let m, y, mo, d;
  if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s))) [, d, mo, y] = m; else if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) [, y, mo, d] = m;
  else if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{2})$/.exec(s))) { [, d, mo, y] = m; y = +y + (+y < 69 ? 2000 : 1900); } else return null;
  y = +y; mo = +mo; d = +d; const t = new Date(Date.UTC(2000, 0, 1)); t.setUTCFullYear(y, mo - 1, d);
  return y > 0 && t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
}
function clean(raw) {
  const d = {}, cut = (v, n) => [...String(v)].slice(0, n).join('');
  for (const k of ['document_type', 'supplier_name', 'supplier_vat_id', 'invoice_number', 'currency', 'iban', 'po_number']) { const v = raw[k] ?? null; d[k] = typeof v === 'string' ? cut(v.trim(), 200) || null : v; }
  for (const k of ['supplier_vat_id', 'iban']) if (d[k]) d[k] = d[k].replace(/\s/g, '').toUpperCase();
  d.document_type = d.document_type || 'invoice'; d.currency = d.currency || 'EUR';
  for (const k of ['invoice_date', 'due_date']) d[k] = raw[k] ? parseDate(raw[k]) ?? cut(raw[k], 40) : null;
  for (const k of AMOUNTS) { const x = dec(raw[k]); d[k] = x ? x.cents().num() : raw[k] ? cut(raw[k], 40) : null; }
  d.vat_breakdown = (raw.vat_breakdown || []).slice(0, 10).map(b => ({ rate: num(dec(b.rate)), net: num(dec(b.net)), vat: num(dec(b.vat)) }));
  d.line_items = (raw.line_items || []).slice(0, 200).map(l => ({ description: cut(l.description || '', 200), ...Object.fromEntries(LINE.map(k => [k, num(dec(l[k]))])) }));
  return d;
}
const full = b => Object.values(b).every(v => v !== null);
/** Required fields and formats first; sums and dates only when every field is fine (same order as the Python schema). */
function basic(d) {
  const out = [], seen = new Set(), put = i => { const k = i.code + '|' + i.field; if (!seen.has(k)) { seen.add(k); out.push(i); } };
  const bad = k => put(!d[k] && !(d[k] === 0) ? issue('stop', 'missing', `${NAMES[k] || k} is missing.`, k) : issue('stop', 'format', Array.isArray(d[k]) ? `${NAMES[k] || k} is not valid.` : `${NAMES[k] || k} is not valid: ${d[k]}`, k));
  const split = d.vat_breakdown.filter(full);
  if (!['invoice', 'credit_note'].includes(d.document_type)) bad('document_type');
  if (!d.supplier_name) bad('supplier_name');
  if (!/^DE\d{9}$/.test(d.supplier_vat_id || '')) bad('supplier_vat_id');
  if (!d.invoice_number) bad('invoice_number');
  if (!d.invoice_date || !parseDate(d.invoice_date)) bad('invoice_date');
  if (d.due_date && !parseDate(d.due_date)) bad('due_date');
  if (typeof d.net_total !== 'number') bad('net_total');
  for (const b of split) if (!Number.isInteger(b.rate)) bad('vat_breakdown'); else if (![0, 7, 19].includes(b.rate)) put(issue('stop', 'vat_rate_unknown', 'Only 0 %, 7 % and 19 % VAT are supported.', 'vat_breakdown'));
  if (typeof d.vat_total !== 'number') bad('vat_total');
  if (typeof d.gross_total !== 'number') bad('gross_total');
  if (d.iban && !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(d.iban)) bad('iban');
  if (d.line_items.some(l => l.quantity !== null && l.unit_price !== null && l.total !== null && l.vat_rate !== null && !Number.isInteger(l.vat_rate))) bad('line_items');
  if (!out.length) {
    const net = dec(d.net_total), vat = dec(d.vat_total), gross = dec(d.gross_total);
    if (split.length && far(split.reduce((a, b) => a.add(dec(b.vat).cents()), Z), vat)) put(issue('stop', 'vat_sum', 'The VAT amounts do not add up to the VAT total.', 'vat_total'));
    else if (far(net.add(vat), gross)) put(issue('stop', 'total', `Net plus VAT is ${de(net.add(vat))}, but the total says ${de(gross)}.`, 'gross_total'));
    else if (d.due_date && d.due_date < d.invoice_date) put(issue('stop', 'due_date', 'The payment date is before the invoice date.', 'due_date'));
  }
  return [!out.length, out];
}
function vatSplit(d) {
  const net = dec(d.net_total), vat = dec(d.vat_total);
  if (d.vat_breakdown.length || !net || !vat) return [];
  const fits = [19, 7, 0].filter(r => !far(net.mul(Dec.of(r)).pct().cents(), vat));
  if (fits.length === 1) { d.vat_breakdown = [{ rate: fits[0], net: num(net), vat: num(vat) }]; return [issue('note', 'vat_split_derived', `The VAT rate was not found, but only ${fits[0]} % fits the amounts.`, 'vat_breakdown')]; }
  return [issue('stop', 'vat_split', 'The VAT split is missing: which amount belongs to 7 % and which to 19 %?', 'vat_breakdown')];
}
const less = (p, pc) => p.mul(Dec.of('100').sub(pc || Z)).pct(); // price after a discount in percent
function reconcile(d) {
  const out = [], sums = {}, L = d.line_items, net = dec(d.net_total), off = dec(d.allowance_total) || Z; let total = Z;
  L.forEach((l, i) => {
    const n = i + 1, q = dec(l.quantity), p = dec(l.unit_price), t = dec(l.total);
    if (!q || !p || !t) return out.push(issue('stop', 'line_incomplete', `Line ${n}: quantity, price or total is missing.`, 'line_items', n));
    const want = less(q.mul(p), dec(l.discount_percent)).sub(dec(l.discount_amount) || Z).cents();
    if (far(want, t)) out.push(issue('stop', 'line_total', `Line ${n}: it should be ${de(want)}, but the invoice says ${de(t)}.`, 'line_items', n));
    total = total.add(t); const r = String(l.vat_rate); sums[r] = (sums[r] || Z).add(t);
  });
  if (L.length && net && far(total.sub(off), net)) out.push(issue('stop', 'lines_net', `The lines add up to ${de(total.sub(off))}, but net says ${de(net)}.`, 'net_total'));
  if (!L.length) out.push(issue('note', 'no_lines', 'The single lines were not found, so only the totals were checked.', 'line_items'));
  if (!d.vat_breakdown.every(full)) return [...out, issue('stop', 'vat_split', 'One VAT line is not complete.', 'vat_breakdown')];
  const split = d.vat_breakdown.map(b => [dec(b.rate), dec(b.net), dec(b.vat)]);
  for (const [r, n, v] of split) {
    if (far(n.mul(r).pct().cents(), v)) out.push(issue('stop', 'vat_amount', `${num(r)} % of ${de(n)} is ${de(n.mul(r).pct())}, but the invoice says ${de(v)}.`, 'vat_breakdown'));
    const s = sums[String(num(r))] || Z;
    if (L.length && !('null' in sums) && off.n === 0n && far(s, n)) out.push(issue('stop', 'rate_net', `The lines with ${num(r)} % add up to ${de(s)}, but the VAT split says ${de(n)}.`, 'vat_breakdown'));
  }
  if (split.length && net && far(split.reduce((a, x) => a.add(x[1]), Z), net)) out.push(issue('stop', 'vat_net', 'The net amounts of the VAT split do not add up to net.', 'vat_breakdown'));
  const g = dec(d.gross_total);
  if (g && g.n !== 0n && (g.n > 0n) === (d.document_type === 'credit_note')) out.push(issue('stop', 'sign', g.n > 0n ? 'A credit note must have a minus total.' : 'The total is negative, but this is not marked as a credit note.', 'gross_total'));
  return out;
}
function suppliers(d, records) {
  if (!d.supplier_vat_id) return [];
  const r = records.find(x => x.vat_id === d.supplier_vat_id), out = [];
  if (!r) return [issue('ask', 'supplier_unknown', 'This supplier is not in the sample supplier list.', 'supplier_name')];
  if (d.supplier_name && key(r.name) !== key(d.supplier_name)) out.push(issue('ask', 'supplier_name', `The VAT ID belongs to ${r.name} in the supplier list.`, 'supplier_name'));
  if (d.iban && r.iban !== d.iban) out.push(issue('ask', 'iban_changed', 'The bank account is different from the one in the supplier list. Call the supplier before anyone pays.', 'iban'));
  return out;
}
function order(d, orders) {
  if (!d.po_number) return [];
  const o = orders.find(x => key(x.po_number) === key(d.po_number)), out = [];
  if (!o) return [issue('ask', 'po_unknown', `The order ${d.po_number} is not in the sample order list.`, 'po_number')];
  if (d.supplier_vat_id && o.vat_id !== d.supplier_vat_id) return [issue('ask', 'po_supplier', `The order ${o.po_number} belongs to another supplier.`, 'po_number')];
  const want = Object.fromEntries(o.lines.map(l => [key(l.description), l])), price = w => less(dec(w.unit_price), dec(w.discount_percent));
  d.line_items.forEach((l, i) => {
    const n = i + 1, w = want[key(l.description)], q = dec(l.quantity), t = dec(l.total);
    if (!w) return out.push(issue('ask', 'po_line', `Line ${n} (${l.description}) was not ordered.`, 'line_items', n));
    if (!q || !t || q.n === 0n) return;
    const wq = dec(w.quantity), wp = price(w), room = q.abs().mul(Dec.of('0.005'));
    if (q.cmp(wq) > 0) out.push(issue('ask', 'po_quantity', `Line ${n}: ${num(q)} on the invoice, but only ${num(wq)} ordered.`, 'line_items', n));
    if (t.sub(wp.mul(q)).abs().cmp(room.cmp(TOL) > 0 ? room : TOL) > 0) out.push(issue('ask', 'po_price', `Line ${n}: the order says ${de(wp)} each, the invoice ${de(per(t, q))}.`, 'line_items', n));
  });
  if (!d.line_items.length && dec(d.net_total)) {
    const t = o.lines.reduce((a, w) => a.add(dec(w.quantity).mul(price(w))), Z);
    if (far(t.cents(), dec(d.net_total))) out.push(issue('ask', 'po_total', `The order is ${de(t)} net, the invoice ${de(dec(d.net_total))}.`, 'net_total'));
  }
  return out.length ? out : [issue('note', 'po_ok', `Matches the order ${o.po_number}.`, 'po_number')];
}
function duplicates(d, sha, others) {
  const who = d.supplier_vat_id || key(d.supplier_name);
  for (const o of others) if (sha && o.sha === sha) return [{ ...issue('ask', 'dup_file', `This is exactly the same file as ${o.file}.`), other: o.id }];
  if (!who) return [];
  const same = others.filter(o => [o.data.supplier_vat_id, key(o.data.supplier_name)].includes(who) && o.data.document_type === d.document_type);
  for (const o of same) if (key(d.invoice_number) && key(d.invoice_number) === key(o.data.invoice_number)) return [{ ...issue('ask', 'dup_number', `The invoice number ${d.invoice_number} from this supplier is already there (${o.file}).`, 'invoice_number'), other: o.id }];
  for (const o of same) if (d.invoice_date && d.gross_total !== null && d.invoice_date === o.data.invoice_date && d.gross_total === o.data.gross_total) return [{ ...issue('ask', 'dup_maybe', `Same supplier, date and amount as ${o.file}, but another invoice number.`, 'invoice_number'), other: o.id }];
  return [];
}
function run(raw, master, sha = null, others = [], extra = []) {
  const d = clean(raw); let found = vatSplit(d); const [fine, base] = basic(d);
  found = [...found, ...base, ...reconcile(d), ...suppliers(d, master.suppliers), ...order(d, master.orders), ...duplicates(d, sha, others), ...extra];
  return [fine, d, found];
}
const openPoints = f => f.filter(i => i.level !== 'note');

// ---- files for accounting. Text from an invoice can never become a formula
const safe = s => /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
const COLUMNS = ['Umsatz (ohne Soll/Haben-Kz)', 'Soll/Haben-Kennzeichen', 'WKZ Umsatz', 'Konto', 'Gegenkonto (ohne BU-Schlüssel)', 'BU-Schlüssel', 'Belegdatum', 'Belegfeld 1', 'Buchungstext'], ACC = { 19: ['3400', '9'], 7: ['3300', '8'], 0: ['3200', ''] };
function csv(docs) {
  const q = v => /[;"\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v, cut = (s, n) => [...safe(s)].slice(0, n).join(''), rows = [COLUMNS];
  for (const d of docs) for (const b of d.vat_breakdown.filter(full)) { const g = dec(b.net).cents().add(dec(b.vat).cents()), [k, bu] = ACC[b.rate] || ['3200', ''], cur = String(d.currency).trim().toUpperCase();
    rows.push([g.abs().str().replace('.', ','), g.n < 0n ? 'H' : 'S', ['€', 'EURO'].includes(cur) ? 'EUR' : cur, k, '70000', bu, d.invoice_date.slice(8) + d.invoice_date.slice(5, 7), cut(d.invoice_number, 36), cut(d.supplier_name, 60)]); }
  return rows.map(r => r.map(q).join(';') + '\r\n').join('');
}
const W1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ', cp1252 = s => Uint8Array.from([...s], c => { const n = c.codePointAt(0), i = W1252.indexOf(c); return n < 128 || (n >= 160 && n < 256) ? n : i >= 0 && n > 255 ? 128 + i : 63; });
const utf8 = s => new TextEncoder().encode(s), xe = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
class Money { constructor(v) { this.v = v; } }
function sheet(rows) {
  const out = rows.map((row, r) => `<row r="${r + 1}">` + row.map((v, c) => { const m = v instanceof Money, x = m ? v.v : v, ref = String.fromCharCode(65 + c) + (r + 1), st = r === 0 ? ' s="1"' : m ? ' s="2"' : '';
    if (x === null || x === undefined || x === '') return ''; if (typeof x === 'number') return `<c r="${ref}"${st}><v>${x}</v></c>`;
    return `<c r="${ref}"${st} t="inlineStr"><is><t xml:space="preserve">${xe(String(x).replace(/[\0-\x09\x0b-\x1f]/g, ''))}</t></is></c>`; }).join('') + '</row>');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${Math.max(...rows.map(r => r.length))}" width="20" customWidth="1"/></cols><sheetData>${out.join('')}</sheetData></worksheet>`;
}
const CRC = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; });
const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
function zip(files) { // a plain ZIP without compression, which is what an .xlsx file is
  const parts = [], dir = []; let at = 0;
  const head = (n, w) => { const b = new Uint8Array(n), v = new DataView(b.buffer); for (const [o, s, x] of w) s === 4 ? v.setUint32(o, x, true) : v.setUint16(o, x, true); return b; };
  for (const [name, text] of files) { const n = utf8(name), b = utf8(text), c = crc(b), mid = o => [[o, 2, 20], [o + 2, 2, 0x800], [o + 8, 2, 0x21], [o + 10, 4, c], [o + 14, 4, b.length], [o + 18, 4, b.length], [o + 22, 2, n.length]];
    dir.push(head(46, [[0, 4, 0x02014b50], [4, 2, 20], ...mid(6), [42, 4, at]]), n); parts.push(head(30, [[0, 4, 0x04034b50], ...mid(4)]), n, b); at += 30 + n.length + b.length; }
  const size = dir.reduce((a, b) => a + b.length, 0), all = [...parts, ...dir, head(22, [[0, 4, 0x06054b50], [8, 2, files.length], [10, 2, files.length], [12, 4, size], [16, 4, at]])], out = new Uint8Array(all.reduce((a, b) => a + b.length, 0)); let p = 0;
  for (const b of all) { out.set(b, p); p += b.length; } return out;
}
function tables(docs) {
  const f = v => v === null || v === undefined ? null : new Money(Number(v)), a = [['File', 'Type', 'Supplier', 'VAT ID', 'Invoice number', 'Date', 'Pay until', 'Order', 'Net', 'VAT', 'Total', 'IBAN', 'Released by', 'Reason']], b = [['File', 'Invoice number', 'Line', 'Description', 'Quantity', 'Unit price', 'Discount %', 'Discount amount', 'VAT %', 'Line total']], c = [['File', 'Invoice number', 'VAT %', 'Net', 'VAT']];
  for (const x of docs) { const d = x.data; a.push([x.file, d.document_type.replace(/_/g, ' '), d.supplier_name, d.supplier_vat_id, d.invoice_number, d.invoice_date, d.due_date, d.po_number, f(d.net_total), f(d.vat_total), f(d.gross_total), d.iban, x.released, x.reason]);
    d.line_items.forEach((l, i) => b.push([x.file, d.invoice_number, i + 1, l.description, f(l.quantity), f(l.unit_price), f(l.discount_percent), f(l.discount_amount), l.vat_rate, f(l.total)])); d.vat_breakdown.forEach(v => c.push([x.file, d.invoice_number, v.rate, f(v.net), f(v.vat)])); }
  return [a, b, c];
}
function xlsx(docs) {
  const h = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>', ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pk = 'http://schemas.openxmlformats.org/package/2006', ct = 'application/vnd.openxmlformats-officedocument.spreadsheetml', N = ['Invoices', 'Line items', 'VAT'];
  return zip([['[Content_Types].xml', `${h}<Types xmlns="${pk}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${ct}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${ct}.styles+xml"/>${[1, 2, 3].map(i => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="${ct}.worksheet+xml"/>`).join('')}</Types>`],
    ['_rels/.rels', `${h}<Relationships xmlns="${pk}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `${h}<workbook ${ns} xmlns:r="${rel}"><sheets>${N.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${h}<Relationships xmlns="${pk}/relationships">${[1, 2, 3].map(i => `<Relationship Id="rId${i}" Type="${rel}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join('')}<Relationship Id="rId4" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ['xl/styles.xml', `${h}<styleSheet ${ns}><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf fontId="1" applyFont="1" xfId="0"/><xf numFmtId="4" applyNumberFormat="1" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ...tables(docs).map((t, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(t)])]);
}

// ---- the documents of this visit. They live in this browser tab only
const now = () => { const t = new Date(), o = -t.getTimezoneOffset(), p = (n, k = 2) => String(Math.abs(n)).padStart(k, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}.${p(t.getMilliseconds(), 3)}${o < 0 ? '-' : '+'}${p(Math.trunc(o / 60))}:${p(o % 60)}`; };
const show = (k, v) => v === null || v === undefined || v === '' ? 'empty' : typeof v === 'number' && (AMOUNTS.includes(k) || !Number.isInteger(v)) ? de(dec(v)).slice(0, -2) : /^\d{4}-\d\d-\d\d$/.test(v) ? v.split('-').reverse().join('.') : String(v);
const copy = o => JSON.parse(JSON.stringify(o)), eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
class Store {
  constructor(data) { this.D = data; this.docs = []; this.batches = []; this.audit = []; }
  file_(name) { const f = Object.hasOwn(this.D.docs, name || '') && this.D.docs[name]; if (!f) throw new Refused('Unknown file.'); return f; }
  log(batch, doc, who, action, detail = '') { this.audit.push(Object.freeze({ id: this.audit.length + 1, batch, doc, at: now(), who, action, detail })); }
  row(i) { const r = this.docs[i - 1]; if (!r) throw new Refused('This document does not exist.'); return r; }
  out(r) { const d = r.data, ok = ['ready', 'approved'].includes(r.status); return copy({ id: r.id, batch: r.batch, file: r.file, source: r.source, status: r.status, supplier: d.supplier_name, number: d.invoice_number, day: d.invoice_date, gross: typeof d.gross_total === 'number' ? d.gross_total : null, touched: r.touched, reason: r.reason, exported: r.exported, found: r.found, ok, data: d, csv: ok ? csv([d]) : null }); }
  of(b) { return this.docs.filter(r => r.batch === b); }
  batch() { const i = this.batches.push({ id: this.batches.length + 1, started: now() }); return { batch: i, order: [...this.D.order], done: [] }; }
  n9(d) { return FIELDS.slice(0, 9).filter(k => d[k] !== null && d[k] !== undefined && d[k] !== '').length; }
  read({ batch, file, slip }) {
    const old = this.docs.find(r => r.batch === batch && r.file === file); if (old) return { ...this.out(old), n: this.n9(old.data) };
    if (!this.batches[batch - 1]) throw new Refused('Unknown batch.');
    const f = this.file_(file), d = copy(f.data), bad = !!slip && typeof d.gross_total === 'number'; if (bad) d.gross_total = dec(d.gross_total).add(Dec.of('100')).num();
    const r = { id: this.docs.length + 1, batch, file, sha: f.sha, source: f.source, status: 'read', data: d, found: [], extra: f.extra, ms: f.ms, touched: 0, reason: null, exported: null, first: [] }; this.docs.push(r);
    const n = this.n9(d); this.log(batch, r.id, 'Reader', 'read', `${n} of 9 main values found, ${d.line_items.length} lines, ${Math.round(f.ms)} ms`);
    if (bad) this.log(batch, r.id, 'You', 'test mistake', 'changed the total by 100 € on purpose');
    return { ...this.out(r), n, slipped: bad };
  }
  check({ i }, data) {
    const r = this.row(i), others = this.of(r.batch).filter(o => o.id !== r.id && o.status !== 'rejected' && (o.id < r.id || ['ready', 'approved'].includes(o.status)));
    const [, d, found] = run(data || r.data, this.D.master, r.sha, others, data ? r.extra.filter(x => x.level !== 'stop') : r.extra), bad = openPoints(found);
    if (r.status === 'read') r.first = bad.map(x => ({ code: x.code, level: x.level }));
    r.status = bad.length ? 'review' : 'ready'; r.found = found; r.data = d;
    this.log(r.batch, i, 'Checker', 'checked', bad.map(x => x.text).join(' ') || 'all checks passed'); return this.out(r);
  }
  file({ i }) { const r = this.row(i); if (r.status === 'read') throw new Refused('This document was not checked yet.'); this.log(r.batch, i, 'Filer', 'filed', ['review', 'rejected'].includes(r.status) ? 'drawer: for a person' : 'drawer: accounting'); return this.out(r); }
  correct({ i, data }) {
    const r = this.row(i);
    if (r.status === 'rejected') throw new Refused('This document cannot be corrected any more.'); if (r.status === 'read') throw new Refused('This document was not checked yet.');
    if (r.exported) throw new Refused('This document was already exported, so it cannot be changed.');
    const old = r.data, neu = clean(data), diff = [], was = r.status;
    for (const k of [...Object.keys(NAMES), 'po_number', 'allowance_total']) if (!eq(old[k], neu[k])) diff.push(`${NAMES[k] || (k === 'po_number' ? 'Order' : 'Discount')}: ${Array.isArray(neu[k]) ? 'changed' : show(k, old[k]) + ' → ' + show(k, neu[k])}`);
    for (let n = 0; n < Math.max(old.line_items.length, neu.line_items.length); n++) { const a = old.line_items[n], b = neu.line_items[n]; if (!eq(a, b)) diff.push(`Line ${n + 1} ` + (!a ? 'added' : !b ? 'removed' : 'changed: ' + Object.keys(b).filter(k => a[k] !== b[k]).map(k => `${k.replace(/_/g, ' ')} ${show(k, a[k])} → ${show(k, b[k])}`).join(', '))); }
    if (diff.length) { r.touched = 1; this.log(r.batch, i, 'You', 'corrected', diff.join('; ').slice(0, 1500)); }
    const res = this.check({ i }, neu); if (res.ok && was === 'review') this.log(r.batch, i, 'Filer', 'filed', 'drawer: accounting'); return res;
  }
  decide(i, reason, word) { const r = this.row(i), why = String(reason || '').trim().slice(0, 300), bad = openPoints(r.found);
    if (r.status !== 'review') throw new Refused(`Only documents that wait for a person can be ${word}.`); if (word === 'approved' && bad.some(x => x.level === 'stop')) throw new Refused('The red points must be corrected first. They cannot be approved.');
    if (why.length < 3) throw new Refused('Please write a short reason.'); r.status = word; r.reason = why; r.touched = 1; return [r, bad, why]; }
  approve({ i, reason }) { const [r, bad, why] = this.decide(i, reason, 'approved'); this.log(r.batch, i, 'You', 'approved', `${why} (open points: ${bad.map(x => x.text).join(' ')})`); this.log(r.batch, i, 'Filer', 'filed', 'drawer: accounting'); return this.out(r); }
  reject({ i, reason }) { const [r, , why] = this.decide(i, reason, 'rejected'); this.log(r.batch, i, 'You', 'rejected', why); return this.out(r); }
  docs_({ batch, q = '', status = '' }) {
    const rel = r => ['ready', 'approved'].includes(r.status), w = q.toLowerCase().split(/\s+/).filter(Boolean);
    const hay = d => ['supplier', 'number', 'file', 'day', 'source'].map(k => d[k] || '').join(' ').toLowerCase() + (d.day ? ' ' + d.day.split('-').reverse().join('.') : '') + (d.gross !== null ? ' ' + de(dec(d.gross)) : '');
    return { rows: this.of(batch).filter(r => !status || (status === 'exported' ? r.exported : status === 'release' ? !r.exported && rel(r) : r.status === status)).reverse().map(r => { const { data, csv: _, ...o } = this.out(r); return { ...o, due: data.due_date, po: data.po_number }; }).filter(d => w.every(x => hay(d).includes(x))) };
  }
  marks(f, d) { const was = f.data, keep = ([k]) => k.startsWith('line_') ? d.line_items[k.slice(5) - 1]?.description === was.line_items[k.slice(5) - 1]?.description : eq(d[k], was[k]); return { image: f.image, boxes: Object.fromEntries(Object.entries(f.boxes).filter(keep)) }; }
  view({ i }) { const r = this.row(i), d = this.out(r); return { ...d, audit: this.trail({ batch: r.batch }, i).rows, ...this.marks(this.file_(r.file), d.data) }; }
  loose(data, name) { const f = name && this.file_(name), [fine, d, found] = run(f ? f.data : data, this.D.master, null, [], f ? f.extra : []), bad = openPoints(found); return { ok: !bad.length, found, errors: bad.map(x => x.text), data: d, source: f ? f.source : 'form', csv: fine && !bad.length ? csv([d]) : null, ...(f ? this.marks(f, d) : {}) }; }
  trail({ batch }, doc) { return { rows: this.audit.filter(a => a.batch === batch && (!doc || a.doc === doc)).reverse().slice(0, 400).map(a => { const r = this.docs[a.doc - 1]; return { ...a, file: r?.file, supplier: r?.data.supplier_name }; }) }; }
  stats({ batch }) {
    const b = this.batches[batch - 1]; if (!b) throw new Refused('Unknown batch.'); const L = this.of(batch), done = L.filter(r => r.status !== 'read'), ms = done.map(r => r.ms).sort((x, y) => x - y), tally = k => L.reduce((o, r) => (o[r[k]] = (o[r[k]] || 0) + 1, o), {}), why = {}, h = ms.length >> 1;
    for (const r of L) { const seen = new Set(); for (const { code, level } of r.first) { const t = this.D.reasons[code] || code, k = t + '|' + level; if (!seen.has(k)) { seen.add(k); (why[k] ||= { text: t, level, n: 0 }).n++; } } }
    return { batch, started: b.started, size: Math.max(this.D.order.length, L.length), count: tally('status'), checked: done.length, alone: L.filter(r => r.status === 'ready' && !r.touched).length, stopped: L.filter(r => r.first.length).length, corrected: new Set(this.audit.filter(a => a.batch === batch && a.action === 'corrected').map(a => a.doc)).size, exported: L.filter(r => r.exported).length,
      median_ms: ms.length ? Math.round(ms.length % 2 ? ms[h] : (ms[h - 1] + ms[h]) / 2) : null, slowest_ms: ms.length ? Math.round(ms[ms.length - 1]) : null, source: tally('source'), why: Object.values(why).sort((x, y) => y.n - x.n || (x.text < y.text ? -1 : 1)), batches: [...this.batches].reverse().slice(0, 8), ocr: true };
  }
  export({ batch, kind, only_new = true }) {
    const rows = this.of(batch).filter(r => ['ready', 'approved'].includes(r.status) && (!only_new || !r.exported)); if (!rows.length) throw new Refused('There is nothing to export right now.'); if (!['csv', 'xlsx', 'json'].includes(kind)) throw new Refused('Unknown file type.');
    const docs = rows.map(r => ({ file: r.file, source: r.source, released: r.status === 'approved' ? 'a person' : 'all checks passed', reason: r.reason, data: r.data }));
    const bytes = kind === 'csv' ? cp1252(csv(rows.map(r => r.data))) : kind === 'xlsx' ? xlsx(docs) : utf8(JSON.stringify({ note: 'Test data. All companies and amounts are made up.', invoices: docs }, null, 2)), t = now(); let bin = ''; for (const x of bytes) bin += String.fromCharCode(x);
    for (const r of rows) { r.exported = t; this.log(batch, r.id, 'You', 'exported', { csv: 'CSV', xlsx: 'Excel', json: 'JSON' }[kind]); } return { name: `invoices_batch_${batch}.${kind}`, n: rows.length, blob: btoa(bin) };
  }
  lists({ batch }) { const used = {}; for (const r of this.of(batch)) if (r.data.po_number) (used[key(r.data.po_number)] ||= []).push(r.id); return copy({ suppliers: this.D.master.suppliers, orders: this.D.master.orders.map(o => ({ ...o, docs: used[key(o.po_number)] || [] })) }); }
}

// ---- the connector's two tools for the help agent
const reasons = d => d.found.filter(x => x.level !== 'note').map(x => x.text);
function sumTool({ net, vat, total }) { const [a, b, c] = [net, vat, total].map(v => Dec.of(v)); return a && b && c ? { adds_up: !far(a.add(b), c), net_plus_vat: a.add(b).str(), total: c.str() } : undefined; }

// ---- help agent: compares the words of a question with written examples. The answers are fixed
const DE_ = /[äöüß]|\b(der|die|das|ist|sind|wie|was|wer|wo|ich|du|kann|und|nicht|mit|viele?|rechnung(en)?|lies|hallo|guten|geht|stimmt|prüfe|für|wem|welche[rsn]?|gibt|es|ein|eine)\b/i;
const STOP = new Set('a an the is are it i you do does to of in on for and or with my this that can how what who der die das ist sind es ich du kann man mit und in für ein eine einen wie was wer den dem mir'.split(' '));
function grams(q) { const g = {}, ws = q.toLowerCase().replace(/[^0-9a-zäöüß]+/g, ' ').trim().split(' '), add = (k, w) => { g[k] = (g[k] || 0) + w; }; for (const w of ws) { const v = STOP.has(w) ? .25 : 1; add('w:' + w, 1.6 * v); const p = ` ${w} `; for (let i = 0; i + 3 <= p.length; i++) add(p.slice(i, i + 3), .55 * v); } return g; }
class Help {
  constructor(H) { this.H = H; const df = {}; this.ex = Object.entries(H.kb).flatMap(([k, v]) => v[0].map(q => ({ k, g: grams(q) }))); for (const e of this.ex) for (const t in e.g) df[t] = (df[t] || 0) + 1; this.idf = t => Math.log(1 + this.ex.length / (1 + (df[t] || 0))); for (const e of this.ex) this.norm(e.g); }
  norm(g) { let s = 0; for (const t in g) { g[t] *= this.idf(t); s += g[t] ** 2; } s = Math.sqrt(s) || 1; for (const t in g) g[t] /= s; return g; }
  find(q) { const g = this.norm(grams(q)), best = {}; for (const e of this.ex) { let s = 0; for (const t in g) if (e.g[t]) s += g[t] * e.g[t]; (best[e.k] ||= []).push(s); } const r = Object.entries(best).map(([k, l]) => { l.sort((a, b) => b - a); return [k, .8 * l[0] + .2 * (l[1] || 0)]; }).sort((a, b) => b[1] - a[1]); return [r[0][0], r[0][1], r.slice(1).map(x => x[0])]; }
  reply(q) {
    const de_ = DE_.test(q), lang = de_ ? 'de' : 'en', T = this.H.titles, N = String.raw`-?\d[\d.,]*`, amount = s => { s = s.replace(/[.,]+$/, ''); if (s.includes(',') && s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.'); else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ''); return s.replace(/,/g, ''); };
    let m = new RegExp(String.raw`(${N})\s*€?\s*(?:\+|plus|and|und)\s*(${N})\s*€?\s*(?:=|is|ist|equals|gleich|macht|make)\s*(${N})`, 'i').exec(q); if (m) return { lang, act: 'sum', args: { net: amount(m[1]), vat: amount(m[2]), total: amount(m[3]) } };
    m = /(?:invoice|rechnung|inv)[\s_#]*(?:number|no\.?|nr\.?|nummer)?\s*0*(\d{1,3})\b/i.exec(q); if (m) return +m[1] >= 1 && +m[1] <= 60 ? { lang, act: 'read', args: { file: `inv_${m[1].padStart(3, '0')}.pdf` } } : { lang, text: de_ ? 'Es gibt die Testrechnungen 1 bis 60.' : 'There are test invoices 1 to 60.' };
    const [k, score, near] = this.find(q), more = near.filter(x => T[x]).slice(0, 3).map(x => T[x][+de_]);
    if (score < .2 || k === 'other') return { lang, id: null, score, act: 'maker', more: ['what', 'accuracy', 'try'].map(x => T[x][+de_]), text: de_ ? 'Das weiß ich leider nicht. Frag mich etwas zum Rechnungsleser, oder schreib Chibuike auf LinkedIn.' : "I don't know that one. Ask me about the invoice reader, or write to Chibuike on LinkedIn." };
    const r = { lang, id: k, score, text: this.H.kb[k][de_ ? 2 : 1] }; if (['maker', 'email', 'status', 'start', 'try', 'connect'].includes(k)) r.act = k;
    if (score < .42 && T[k]) Object.assign(r, { more, guess: (de_ ? 'Ich glaube, du meinst: ' : 'I think you mean: ') + T[k][+de_] }); return r;
  }
}

// ---- other connectors (MCP): the browser talks to them directly. No password, key or login is ever sent
const HEAD = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const inputs = s => Object.entries(s?.properties || {}).map(([name, v]) => ({ name, type: typeof v.type === 'string' ? v.type : 'string', required: (s.required || []).includes(name), enum: v.enum || null, help: String(v.description || '').slice(0, 140), default: v.default ?? null }));
async function rpc(url, h, method, params, id) {
  const r = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify({ jsonrpc: '2.0', ...(id ? { id } : {}), method, ...(params ? { params } : {}) }), credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(30000) });
  if (r.status === 401 || r.status === 403) throw { login: true }; if (!r.ok) throw Error('HTTP ' + r.status); if (!id) { r.body?.cancel(); return [r]; }
  if (!(r.headers.get('content-type') || '').includes('event-stream')) return [r, answer(await r.json())];
  const rd = r.body.getReader(), td = new TextDecoder(); let buf = '';
  for (;;) { const { value, done } = await rd.read(); buf += done ? '\n\n' : td.decode(value, { stream: true }); let i; while ((i = buf.search(/\r?\n\r?\n/)) >= 0) { const d = buf.slice(0, i).split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trimStart()).join('\n'); buf = buf.slice(i).replace(/^\r?\n\r?\n/, ''); if (d) { let j; try { j = JSON.parse(d); } catch { continue; } if (j.id === id) { rd.cancel(); return [r, answer(j)]; } } } if (done) throw Error('no answer'); }
}
const answer = j => { if (j.error) throw Error(j.error.message || 'error'); return j.result; };
async function connect(b, D) {
  if (b.local) return b.tool ? { text: JSON.stringify(holidays(D, b.args || {}), null, 2) } : { tools: [D.holidayTool] };
  let u; try { u = new URL(b.url); } catch { u = null; } if (!u || u.protocol !== 'https:' || u.username) return { failed: 'Please use a link that starts with https://' };
  try {
    const [r, i] = await rpc(b.url, HEAD, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'invoice-reader-demo', version: '1' } }, 1), s = r.headers.get('mcp-session-id'), h = { ...HEAD, 'mcp-protocol-version': i.protocolVersion, ...(s ? { 'mcp-session-id': s } : {}) };
    await rpc(b.url, h, 'notifications/initialized').catch(() => {});
    if (b.tool) { const x = (await rpc(b.url, h, 'tools/call', { name: b.tool, arguments: b.args || {} }, 2))[1], text = (x.content || []).map(c => c.text || `[${c.type}]`).join('\n').slice(0, 8000); return x.isError ? { failed: text } : { text }; }
    return { tools: (await rpc(b.url, h, 'tools/list', {}, 2))[1].tools.map(t => ({ name: t.name, about: String(t.description || '').split(/\s+/).join(' ').slice(0, 180), inputs: inputs(t.inputSchema) })) };
  } catch (e) { return e.login ? { login: true } : { failed: b.tool && e.message ? e.message : 'no connection' }; }
}
function holidays(D, { jahr, bundesland = 'NATIONAL', datum }) { const y = String(jahr || (datum || '').slice(0, 4) || new Date().getFullYear()), l = String(bundesland).toUpperCase(), L = D.holidays[y]?.[l]; if (!L) throw new Refused('This saved list has the years 2025 to 2028.'); const f = L.map(([datum, name]) => ({ name, datum })); return { jahr: +y, bundesland: l, feiertage: f, ...(datum ? { datum, ist_feiertag: f.some(x => x.datum === datum) } : {}) }; }
const REG = {};
async function registry(q, cursor) {
  const k = q + '|' + cursor; if (REG[k]) return REG[k];
  const r = await fetch('https://registry.modelcontextprotocol.io/v0.1/servers?' + new URLSearchParams({ limit: 30, version: 'latest', ...(q ? { search: q } : {}), ...(cursor ? { cursor } : {}) }), { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000) }); if (!r.ok) throw Error('HTTP ' + r.status); const d = await r.json(), items = [];
  for (const x of d.servers || []) { const s = x.server, web = (s.remotes || []).filter(m => m.type === 'streamable-http' && /^https:\/\/[^\s'"`$\\{}<>]{1,280}$/.test(m.url || '')); if ((x._meta?.['io.modelcontextprotocol.registry/official']?.status || 'active') !== 'active' || !web.length) continue; items.push({ id: s.name, name: s.title || s.name.split('/').pop(), about: s.description || '', url: web[0].url, key: (web[0].headers || []).some(h => h.isRequired) }); }
  return REG[k] = { items, next: d.metadata?.nextCursor || null };
}
async function search(q, cursor) {
  const words = q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) || []; if (cursor || words.length < 2) return registry(q, cursor);
  const got = [...(await registry(words.join('-'), '')).items], seen = new Set(got.map(x => x.id)), long = words.filter(w => w.length > 2);
  for (const w of [...long].sort((a, b) => b.length - a.length).slice(0, 3)) for (const x of (await registry(w, '')).items) { const t = (x.id + ' ' + x.name + ' ' + x.about).toLowerCase(); if (!seen.has(x.id) && long.every(v => t.includes(v))) { seen.add(x.id); got.push(x); } }
  return { items: got, next: null };
}

// ---- answers the same questions as the server of the local version
function start(load) {
  let ready; const all = () => ready ||= load().then(D => ({ D, S: new Store(D), H: new Help(D.help) })).catch(e => { ready = null; throw e; });
  return async function api(url, o) {
    const { D, S, H } = await all(), u = new URL(url, 'https://x/'), q = Object.fromEntries(u.searchParams), p = u.pathname, b = o?.body ? JSON.parse(o.body) : {};
    if (p.startsWith('/api/v2/')) { const op = p.slice(8); if (op === 'docs') return S.docs_(b); if (!['batch', 'read', 'check', 'file', 'correct', 'approve', 'reject', 'view', 'trail', 'stats', 'export', 'lists'].includes(op)) throw new Refused('Unknown step.'); return op === 'check' ? S.check(b) : S[op](b); }
    if (p === '/api/invoice') return S.loose(null, q.f); if (p === '/api/check') return S.loose(b);
    if (p === '/api/connector') return D.demos[q.demo]; if (p === '/api/skill') return D.skill;
    if (p === '/api/connect') return connect(b, D); if (p === '/api/registry') return search((q.q || '').trim().slice(0, 60), q.cursor || '');
    if (p === '/api/holidays') return holidays(D, { jahr: q.jahr, bundesland: q.land });
    if (p === '/api/help') { const a = H.reply(String(b.q || '').slice(0, 300)); if (a.act === 'sum') a.data = sumTool(a.args); if (a.act === 'read') { const d = S.loose(null, a.args.file); a.data = { file: a.args.file, status: d.ok ? 'ready' : 'needs_a_person', values: d.data, reasons: reasons(d) }; } return a; }
    throw new Refused('This is only in the local version.');
  };
}
const E = { start, Store, Help, run, clean, csv, xlsx, tables, dec, de, holidays, connect, search };
if (typeof module !== 'undefined') module.exports = E; else root.ENGINE = E;
})(typeof window === 'undefined' ? globalThis : window);
