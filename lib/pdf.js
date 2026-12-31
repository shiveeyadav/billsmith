// Invoice and quote PDFs with pdf-lib: logo, addresses, the lines table, VAT by rate, totals, bank details and a PAID stamp.
const { PDFDocument, StandardFonts, rgb, degrees } = require('pdf-lib');
const C = require('./calc');
const MAP = { '₹': 'Rs ', '‘': "'", '’': "'", '“': '"', '”': '"', '…': '...', '•': '-', '−': '-', '\u00a0': ' ', '\u2009': ' ', '\u200b': '' };
const safe = s => String(s ?? '').replace(/[^\x09\x0a\x0d\x20-\x7e\u00a1-\u00ff€£–—]/g, c => MAP[c] ?? (c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '') || '?'));
const hex = h => { const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(h || ''); return m ? rgb(parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255) : rgb(0.06, 0.29, 0.22); };
const INK = rgb(0.1, 0.14, 0.13), GREY = rgb(0.42, 0.46, 0.45), LINE = rgb(0.84, 0.87, 0.86), A4 = [595.28, 841.89], M = 48;
function wrap(text, font, size, max) { const out = []; for (const para of safe(text).split('\n')) { let line = ''; if (!para.trim()) { out.push(''); continue; }
  for (const w of para.split(/\s+/)) { const t = line ? line + ' ' + w : w; if (font.widthOfTextAtSize(t, size) <= max) line = t; else { if (line) out.push(line); line = w; while (font.widthOfTextAtSize(line, size) > max && line.length > 1) { let k = line.length - 1; while (k > 1 && font.widthOfTextAtSize(line.slice(0, k), size) > max) k--; out.push(line.slice(0, k)); line = line.slice(k); } } }
  out.push(line); } return out; }
// doc: the invoice/quote; biz: business; client; t: totals; opts: {footer, paid, payUrl}
async function make(doc, biz, client, t, opts = {}) {
  const pdf = await PDFDocument.create(), F = await pdf.embedFont(StandardFonts.Helvetica), B = await pdf.embedFont(StandardFonts.HelveticaBold);
  const quote = doc.kind === 'quote', title = quote ? 'Quote' : (doc.kind === 'credit' ? 'Credit note' : 'Invoice'), accent = hex(biz.color), cur = doc.currency || biz.currency || 'GBP';
  const money = v => safe(C.fmt(v, cur));
  pdf.setTitle(safe(`${title} ${doc.number} — ${biz.name || ''}`)); pdf.setAuthor(safe(biz.name || '')); pdf.setCreator('Billsmith'); pdf.setProducer('Billsmith');
  let page = pdf.addPage(A4), y = A4[1] - M; const W = A4[0] - 2 * M, R = A4[0] - M;
  const text = (s, x, yy, size = 9.5, font = F, color = INK) => page.drawText(safe(s), { x, y: yy, size, font, color });
  const right = (s, x, yy, size = 9.5, font = F, color = INK) => text(s, x - font.widthOfTextAtSize(safe(s), size), yy, size, font, color);
  page.drawRectangle({ x: 0, y: A4[1] - 8, width: A4[0], height: 8, color: accent });
  // logo or name, top left
  let logoH = 0; if (biz.logo) { try { const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(biz.logo), bytes = Buffer.from(m[2], 'base64'), img = m[1] === 'png' ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
    const s = Math.min(150 / img.width, 54 / img.height); logoH = img.height * s; page.drawImage(img, { x: M, y: y - logoH + 4, width: img.width * s, height: logoH }); } catch (_) { logoH = 0; } }
  if (!logoH) { text(biz.name || 'Your business', M, y - 14, 17, B, INK); logoH = 22; }
  right(title.toUpperCase(), R, y - 12, 20, B, accent); right(doc.number || '', R, y - 30, 11, B, INK);
  y -= Math.max(logoH, 36) + 22;
  // from / to / dates
  const col = W / 3; let yy = y;
  const block = (x, head, lines) => { let z = yy; text(head, x, z, 8, B, GREY); z -= 14; for (const l of lines.filter(Boolean)) for (const w of wrap(l, F, 9.5, col - 12)) { text(w, x, z); z -= 13; } return z; };
  const fromLines = [biz.name, ...(String(biz.address || '').split('\n')), biz.email, biz.phone, biz.vatNo ? 'VAT no. ' + biz.vatNo : '', biz.companyNo ? 'Company no. ' + biz.companyNo : ''];
  const toLines = client ? [client.name, client.contact, ...(String(client.address || '').split('\n')), client.email, client.vatNo ? 'VAT no. ' + client.vatNo : ''] : ['—'];
  const dateLines = quote ? [`Date: ${C.nice(doc.date)}`, doc.due ? `Valid until: ${C.nice(doc.due)}` : '', doc.ref ? `Reference: ${doc.ref}` : ''] : [`Issued: ${C.nice(doc.date)}`, doc.due ? `Due: ${C.nice(doc.due)}` : '', doc.ref ? `PO / reference: ${doc.ref}` : '', doc.supply && doc.supply !== doc.date ? `Tax point: ${C.nice(doc.supply)}` : ''];
  const z1 = block(M, 'FROM', fromLines), z2 = block(M + col, quote ? 'FOR' : 'BILL TO', toLines), z3 = block(M + 2 * col, 'DETAILS', dateLines);
  y = Math.min(z1, z2, z3) - 16;
  // table
  const cx = { desc: M + 8, qty: M + W * 0.58, price: M + W * 0.72, vat: M + W * 0.82, amt: R - 8 };
  const head = () => { page.drawRectangle({ x: M, y: y - 6, width: W, height: 22, color: rgb(0.95, 0.97, 0.96) });
    text('Description', cx.desc, y + 1, 8.5, B, GREY); right('Qty', cx.qty, y + 1, 8.5, B, GREY); right('Price', cx.price, y + 1, 8.5, B, GREY); right('VAT', cx.vat, y + 1, 8.5, B, GREY); right('Amount', cx.amt, y + 1, 8.5, B, GREY); y -= 24; };
  const need = (h, bare) => { if (y - h < M + 40) { page = pdf.addPage(A4); y = A4[1] - M; if (!bare) head(); } };
  head();
  (doc.lines || []).forEach((l, i) => { const ds = wrap(l.desc || '', F, 9.5, W * 0.5), dd = l.detail ? wrap(l.detail, F, 8.3, W * 0.5) : [], h = (ds.length * 13) + dd.length * 11 + 8; need(h);
    let z = y; ds.forEach(d => { text(d, cx.desc, z); z -= 13; }); dd.forEach(d => { text(d, cx.desc, z, 8.3, F, GREY); z -= 11; });
    const q = +l.qty; right((Number.isInteger(q) ? q : q.toFixed(2)) + (l.unit ? ' ' + l.unit : ''), cx.qty, y); right(money(l.price), cx.price, y); right((+l.vat || 0) + '%', cx.vat, y); right(money(t.lines[i]), cx.amt, y);
    y = z - 2; page.drawLine({ start: { x: M, y: y + 4 }, end: { x: R, y: y + 4 }, thickness: 0.5, color: LINE }); y -= 8; });
  // totals
  need(40 + t.vat.length * 14 + (t.discount ? 14 : 0) + 60, true); y -= 4; const lx = M + W * 0.58;
  const row = (a, b, bold, size = 9.5) => { text(a, lx, y, size, bold ? B : F, bold ? INK : GREY); right(b, R - 8, y, size, bold ? B : F, INK); y -= size + 6; };
  row('Subtotal', money(t.subtotal)); if (t.discount) row('Discount' + (doc.discount && doc.discount.type === 'pct' ? ` (${doc.discount.value}%)` : ''), '-' + money(t.discount));
  for (const v of t.vat) row(`VAT ${v.rate}% on ${money(v.net)}`, money(v.vat));
  page.drawLine({ start: { x: lx, y: y + 8 }, end: { x: R, y: y + 8 }, thickness: 1, color: INK }); y -= 4;
  row(quote ? 'Total' : 'Total due', money(t.total), true, 12);
  if (!quote && opts.paidAmt) { row('Paid', '-' + money(opts.paidAmt)); row('Balance', money(t.total - opts.paidAmt), true, 11); }
  if (!quote && opts.paid) { page.drawText('PAID', { x: M + 40, y: y + 30, size: 46, font: B, color: rgb(0.1, 0.55, 0.35), opacity: 0.35, rotate: degrees(14) }); }
  y -= 14;
  // payment details, notes, terms
  const para = (head, body, size = 9) => { if (!String(body || '').trim()) return; const ls = wrap(body, F, size, W); need(ls.length * (size + 4) + 26, true); text(head, M, y, 8, B, GREY); y -= 14; for (const l of ls) { text(l, M, y, size); y -= size + 4; } y -= 10; };
  if (!quote && !opts.paid) { const bank = [biz.bankName ? `Account name: ${biz.bankName}` : '', biz.sortCode ? `Sort code: ${biz.sortCode}` : '', biz.accountNo ? `Account number: ${biz.accountNo}` : '', biz.iban ? `IBAN: ${biz.iban}` : '', biz.bic ? `BIC/SWIFT: ${biz.bic}` : '', (biz.sortCode || biz.iban) ? `Reference: ${doc.number}` : ''].filter(Boolean).join('\n');
    para('HOW TO PAY', [bank, opts.payUrl ? `Pay by card online: ${opts.payUrl}` : ''].filter(Boolean).join('\n')); }
  if (quote && opts.payUrl) para('ACCEPT THIS QUOTE', `Review and accept online: ${opts.payUrl}`);
  para('NOTES', doc.notes); para('TERMS', doc.terms);
  if (doc.accepted) para('ACCEPTED', `Accepted by ${doc.accepted.name} on ${new Date(doc.accepted.at).toUTCString()}`);
  // footer on every page
  const pages = pdf.getPages(); pages.forEach((pg, i) => { const f = [biz.footer, opts.footer ? 'Made with Billsmith — free invoicing at billsmith.shipvolta.com' : ''].filter(Boolean).join('   ·   ');
    if (f) { const s = safe(f).slice(0, 160); pg.drawText(s, { x: M, y: 26, size: 7.5, font: F, color: GREY }); }
    if (pages.length > 1) { const s = `Page ${i + 1} of ${pages.length}`; pg.drawText(s, { x: R - F.widthOfTextAtSize(s, 7.5), y: 26, size: 7.5, font: F, color: GREY }); } });
  return Buffer.from(await pdf.save());
}
module.exports = { make, safe };
