// Money maths for invoices and quotes. Every amount is kept in minor units (pence/cents) as whole numbers.
const CUR = { GBP: '£', EUR: '€', USD: '$', INR: '₹', AUD: 'A$', CAD: 'C$' };
const round = n => Math.round(n + Number.EPSILON * Math.sign(n));
const toMinor = v => round((parseFloat(String(v ?? '').replace(/[^\d.-]/g, '')) || 0) * 100);
const fmt = (minor, cur = 'GBP') => { const s = (CUR[cur] ?? cur + ' '), neg = minor < 0, v = Math.abs(minor) / 100;
  return (neg ? '-' : '') + s + v.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
// lines: [{desc, qty, price (minor), vat (%)}]; discount: {type: 'pct'|'amt', value}
function totals(lines, discount = {}) {
  const ls = (lines || []).map(l => ({ net: round((+l.qty || 0) * (+l.price || 0)), rate: +l.vat || 0 }));
  const subtotal = ls.reduce((a, l) => a + l.net, 0);
  let disc = 0; if (discount && +discount.value > 0) disc = discount.type === 'pct' ? round(subtotal * Math.min(100, +discount.value) / 100) : Math.min(subtotal, round(+discount.value));
  // the discount is shared across the lines in proportion, so VAT is charged on what is really paid
  let left = disc; const vat = {};
  ls.forEach((l, i) => { const share = i === ls.length - 1 ? left : (subtotal ? round(disc * l.net / subtotal) : 0); left -= share; const taxable = l.net - share;
    vat[l.rate] = vat[l.rate] || { rate: l.rate, net: 0, vat: 0 }; vat[l.rate].net += taxable; });
  for (const r of Object.values(vat)) r.vat = round(r.net * r.rate / 100);
  const vatTotal = Object.values(vat).reduce((a, r) => a + r.vat, 0);
  return { subtotal, discount: disc, vat: Object.values(vat).filter(r => r.net || r.vat).sort((a, b) => b.rate - a.rate), vatTotal, total: subtotal - disc + vatTotal, lines: ls.map(l => l.net) };
}
const addDays = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const addMonths = (d, n) => { const [y, m, day] = d.split('-').map(Number), x = new Date(Date.UTC(y, m - 1 + n, 1, 12)), last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate();
  x.setUTCDate(Math.min(day, last)); return x.toISOString().slice(0, 10); };
const next = (d, every) => every === 'week' ? addDays(d, 7) : every === 'fortnight' ? addDays(d, 14) : every === 'quarter' ? addMonths(d, 3) : every === 'year' ? addMonths(d, 12) : addMonths(d, 1);
const daysBetween = (a, b) => Math.round((new Date(b + 'T12:00:00Z') - new Date(a + 'T12:00:00Z')) / 864e5);
const okDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !isNaN(new Date(d + 'T12:00:00Z'));
const nice = d => d ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
module.exports = { CUR, round, toMinor, fmt, totals, addDays, addMonths, next, daysBetween, okDate, nice };
