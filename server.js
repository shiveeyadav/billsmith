// Billsmith — invoices, quotes and payments for freelancers and small businesses.
// Make an invoice in a minute, send it by e-mail or WhatsApp, let clients pay by card (into the business's own Stripe)
// or bank transfer, and Billsmith chases late payers for you. Quotes can be accepted online and turned into invoices.
// Recurring invoices, expenses, a VAT summary, CSV exports and a client portal. Needs Node 18+ and pdf-lib.
//
//   PUBLIC_URL          public address, e.g. https://billsmith.shipvolta.com (used in e-mailed links)
//   DATA_DIR            where the database lives (a persistent disk, e.g. /data)
//   RESEND_API_KEY      e-mail through Resend; MAIL_FROM (e.g. Billsmith <noreply@saintmichaelwebservices.com>)
//   STRIPE_SECRET_KEY   Billsmith's own plans (Pro and Business). Each business adds its own Stripe key for card payments.
//   MINIMAX_API_KEY     AI: turn a sentence into invoice lines; MINIMAX_MODEL, MINIMAX_BASE_URL
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET   optional "Continue with Google"
//   ADMIN_EMAILS        comma-separated e-mails that can see /api/admin
const http = require('http'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const C = require('./lib/calc'), P = require('./lib/pdf');
const PORT = process.env.PORT || 3000, DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data'), PUB = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/$/, ''), STRIPE = process.env.STRIPE_SECRET_KEY || '', TEST = !!process.env.TEST_MODE;
const MM_KEY = process.env.MINIMAX_API_KEY || '', MM_BASE = (process.env.MINIMAX_BASE_URL || 'https://api.minimax.io/v1').replace(/\/$/, ''), MM_MODEL = process.env.MINIMAX_MODEL || 'MiniMax-M2';
const G_ID = process.env.GOOGLE_CLIENT_ID || '', G_SECRET = process.env.GOOGLE_CLIENT_SECRET || '';
const ADMINS = (process.env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
const FREE_INVOICES = 5, AI_FREE = 5, AI_PAID = 200, TEAM_MAX = 5;
const PLANS = { pro: { name: 'Pro', price: 800, rank: 1 }, business: { name: 'Business', price: 1900, rank: 2 } };
const CURRENCIES = Object.keys(C.CUR);

// ---------- e-mail ----------
const RESEND = process.env.RESEND_API_KEY || '', MAIL_FROM = process.env.MAIL_FROM || 'Billsmith <onboarding@resend.dev>';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const outbox = [];
async function mail(to, subject, title, text, btn, opts = {}) {
  outbox.push({ to, subject, link: btn && btn[1], at: Date.now() }); if (outbox.length > 300) outbox.shift(); if (!RESEND || !to) return false;
  const brand = opts.brand || 'Billsmith', color = /^#[\da-f]{6}$/i.test(opts.color || '') ? opts.color : '#2c3b8f';
  const html = `<div style="background:#f4f5f7;padding:28px 12px;font-family:Helvetica,Arial,sans-serif"><div style="max-width:520px;margin:0 auto;background:#fff;border-radius:14px;overflow:hidden;color:#171b33">
<div style="height:6px;background:${color}"></div><div style="padding:28px">${opts.logo ? `<img src="${opts.logo}" alt="" style="max-height:44px;max-width:160px;margin-bottom:18px">` : `<div style="font-weight:800;font-size:18px;margin-bottom:18px">${esc(brand)}</div>`}
<h2 style="margin:0 0 12px;font-size:21px">${esc(title)}</h2><p style="line-height:1.6;color:#3f4a46;white-space:pre-line">${esc(text)}</p>
${btn ? `<p style="margin:26px 0 8px"><a href="${btn[1]}" style="background:${color};color:#fff;padding:13px 22px;border-radius:10px;text-decoration:none;font-weight:700;display:inline-block">${esc(btn[0])}</a></p>` : ''}</div></div>
<p style="text-align:center;font-size:11px;color:#7b8783;margin-top:14px">${opts.brand ? `Sent by ${esc(opts.brand)} using Billsmith.` : 'Billsmith — invoices that get paid.'}</p></div>`;
  // logos as data URLs are blocked by most mail apps, so only http(s) images go in the e-mail
  try { const r = await fetch(process.env.RESEND_API || 'https://api.resend.com/emails', { method: 'POST', headers: { Authorization: 'Bearer ' + RESEND, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: opts.brand ? `${opts.brand.replace(/[<>"]/g, '')} via Billsmith <${(MAIL_FROM.match(/<([^>]+)>/) || [, MAIL_FROM])[1]}>` : MAIL_FROM, to: [to], subject, html: html.replace(/<img src="data:[^"]*"[^>]*>/g, `<div style="font-weight:800;font-size:18px;margin-bottom:18px">${esc(brand)}</div>`),
        ...(opts.replyTo ? { reply_to: opts.replyTo } : {}), ...(opts.cc && opts.cc.length ? { cc: opts.cc } : {}), ...(opts.attach ? { attachments: [opts.attach] } : {}) }) });
    if (!r.ok) console.error('mail failed', r.status, (await r.text()).slice(0, 200)); return r.ok; } catch (e) { console.error('mail error', e.message); return false; } }

// ---------- storage ----------
const DB_FILE = path.join(DATA_DIR, 'db.json');
let db = { users: {}, sessions: {}, resets: {}, biz: {}, clients: {}, items: {}, docs: {}, recur: {}, expenses: {}, states: {} };
try { db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) }; } catch (_) {}
let saveT; const save = () => { clearTimeout(saveT); saveT = setTimeout(flush, 120); };
const flush = () => { fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db)); fs.renameSync(DB_FILE + '.tmp', DB_FILE); };
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { clearTimeout(saveT); flush(); } catch (_) {} process.exit(0); });
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex');
const checkPw = (pw, h) => { const [salt, x] = String(h || '').split(':'); if (!salt || !x) return false; return crypto.timingSafeEqual(Buffer.from(x, 'hex'), Buffer.from(crypto.scryptSync(pw, salt, 32).toString('hex'), 'hex')); };
const rid = (n = 9) => crypto.randomBytes(n).toString('base64url'), sid = () => crypto.randomBytes(6).toString('hex');
const clean = (s, n = 200) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const okEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e || '');
let TODAY = null; const today = () => TODAY || new Date().toISOString().slice(0, 10); // tests can move the clock
const month = () => today().slice(0, 7);

// ---------- http helpers ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json', '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json' };
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'SAMEORIGIN' };
function send(res, code, obj, extra = {}) { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...HEAD, ...extra }); res.end(JSON.stringify(obj)); }
function body(req, max = 1e6) { return new Promise((ok, no) => { const ch = []; let n = 0; req.on('data', c => { n += c.length; if (n > max) { no(Object.assign(new Error('That is too big.'), { code: 413 })); req.destroy(); } else ch.push(c); }); req.on('end', () => ok(Buffer.concat(ch))); req.on('error', no); }); }
const json = async (req, max) => { const b = await body(req, max); try { return b.length ? JSON.parse(b) : {}; } catch (_) { throw Object.assign(new Error('bad json'), { code: 400 }); } };
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(s => s.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const ipOf = req => String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0] || req.socket.remoteAddress || '').trim().replace(/^::ffff:/, '');
const base = req => PUBLIC_URL || ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host);
const hits = new Map(); const limited = (key, max, ms) => { const now = Date.now(), a = (hits.get(key) || []).filter(t => now - t < ms); a.push(now); hits.set(key, a); return a.length > max; };
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some(t => now - t < 36e5)) hits.delete(k); for (const [t, s] of Object.entries(db.sessions)) if (now - s.at > 60 * 864e5) delete db.sessions[t]; for (const [t, s] of Object.entries(db.states)) if (now - s.at > 9e5) delete db.states[t]; }, 6e5).unref();
function fileOut(res, buf, name, type, inline) { res.writeHead(200, { 'Content-Type': type, 'Content-Length': buf.length, 'Cache-Control': 'private, no-store', 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${String(name).replace(/[^\w .-]/g, '').slice(0, 80) || 'file'}"`, ...HEAD }); res.end(buf); }
const csv = rows => rows.map(r => r.map(v => { const s = String(v ?? ''); return /[",\n]/.test(s) || /^[=+\-@]/.test(s) ? '"' + (/^[=+\-@]/.test(s) && isNaN(s) ? "'" : '') + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n') + '\r\n';
const err = (code, msg, extra) => Object.assign(new Error(msg), { code, extra });

// ---------- users, businesses and plans ----------
function me(req) { const t = cookies(req).bs, s = t && db.sessions[t]; if (!s) return null; const u = db.users[s.email]; if (u) s.at = Date.now(); return u || null; }
function login(u) { const t = rid(24); db.sessions[t] = { email: u.email, at: Date.now() }; save(); return `bs=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 86400}${PUBLIC_URL.startsWith('https') ? '; Secure' : ''}`; }
function newBiz(u) { const b = { id: sid(), owner: u.email, created: Date.now(), name: '', address: '', email: u.email, phone: '', vatNo: '', companyNo: '', logo: null, color: '#2c3b8f', currency: 'GBP', vatRate: 20, vatOn: true,
    terms: 30, prefix: 'INV-', nextNo: 1, qPrefix: 'Q-', nextQ: 1, cPrefix: 'CN-', nextC: 1, bankName: '', sortCode: '', accountNo: '', iban: '', bic: '', footer: '', notes: 'Thank you for your business.', invTerms: '', autoRemind: true,
    remindDays: [3, 0, 7], lateFee: { on: false, type: 'pct', value: 5, after: 14 }, stripeKey: '', members: [], invites: [], used: null, ai: null, onboarded: false };
  db.biz[b.id] = b; return b; }
function makeUser(email, name, pass, extra = {}) { const u = db.users[email] = { email, name, pass: pass ? hashPw(pass) : null, created: Date.now(), plan: 'free', ...extra }; const b = newBiz(u); u.biz = b.id; u.active = b.id;
  // a team invite waiting for this e-mail
  for (const x of Object.values(db.biz)) if ((x.invites || []).includes(email)) { x.invites = x.invites.filter(e => e !== email); if (!x.members.includes(email)) x.members.push(email); u.active = x.id; }
  save(); return u; }
const planOf = u => (u && u.plan !== 'free' && PLANS[u.plan] && u.paidUntil > Date.now()) ? u.plan : 'free';
const rank = u => planOf(u) === 'free' ? 0 : PLANS[planOf(u)].rank;
const bizPlan = b => planOf(db.users[b.owner]);
const bizRank = b => rank(db.users[b.owner]);
// the business someone is working in right now: their own, or one they are a member of (while its owner is on Business)
function bizOf(u) { const a = db.biz[u.active]; if (a && (a.owner === u.email || (a.members.includes(u.email) && bizRank(a) >= 2))) return a; u.active = u.biz; return db.biz[u.biz]; }
const role = (u, b) => b.owner === u.email ? 'owner' : 'member';
const usedN = b => (b.used && b.used.m === month()) ? b.used.n : 0;
const aiN = b => (b.ai && b.ai.m === month()) ? b.ai.n : 0;
function pubUser(u) { const b = bizOf(u), teams = Object.values(db.biz).filter(x => x.owner !== u.email && x.members.includes(u.email) && bizRank(x) >= 2).map(x => ({ id: x.id, name: x.name || x.owner }));
  return { email: u.email, name: u.name, plan: planOf(u), paidUntil: u.paidUntil || 0, cancelling: !!u.cancelAt, google: !!u.google, hasPassword: !!u.pass, admin: ADMINS.includes(u.email), role: role(u, b), teams, ownBiz: u.biz,
    biz: pubBiz(b, role(u, b) === 'owner'), bizPlan: bizPlan(b), freeLeft: bizRank(b) ? null : Math.max(0, FREE_INVOICES - usedN(b)), aiLeft: Math.max(0, (bizRank(b) ? AI_PAID : AI_FREE) - aiN(b)) }; }
function pubBiz(b, owner) { const { stripeKey, used, ai, ...rest } = b; return { ...rest, stripe: stripeKey ? stripeKey.slice(0, 8) + '…' + stripeKey.slice(-4) : '', cardPay: !!stripeKey && bizRank(b) >= 1, members: owner ? b.members : undefined, invites: owner ? b.invites : undefined }; }
async function stripe(p, form, key = STRIPE, method) { const r = await fetch((process.env.STRIPE_API || 'https://api.stripe.com/v1/') + p, { method: method || (form ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + key, ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: form ? new URLSearchParams(form) : undefined });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw err(502, (j.error && j.error.message) || 'Stripe error'); return j; }
async function refreshPlan(u) { if (u.plan === 'free' || !u.subId || u.paidUntil > Date.now() || !STRIPE || (u.checkedAt && Date.now() - u.checkedAt < 36e5)) return; u.checkedAt = Date.now();
  try { const s = await stripe('subscriptions/' + u.subId); if (['active', 'trialing'].includes(s.status) && s.current_period_end * 1000 > Date.now()) u.paidUntil = s.current_period_end * 1000 + 864e5; else if (s.status) u.plan = 'free'; save(); } catch (_) {} }

// ---------- documents (invoices, quotes, credit notes) ----------
const KINDS = { invoice: 'Invoice', quote: 'Quote', credit: 'Credit note' };
const paidOf = d => (d.payments || []).reduce((a, p) => a + p.amount, 0);
const tot = d => C.totals(d.lines, d.discount);
function status(d) { if (d.status === 'draft' || d.status === 'void') return d.status;
  if (d.kind === 'quote') { if (['accepted', 'declined', 'invoiced'].includes(d.status)) return d.status; return d.due && d.due < today() ? 'expired' : (d.viewedAt ? 'viewed' : 'sent'); }
  if (d.kind === 'credit') return 'issued';
  const t = tot(d).total, p = paidOf(d); if (t > 0 && p >= t) return 'paid'; if (t <= 0) return 'paid';
  if (d.due && d.due < today()) return 'overdue'; if (p > 0) return 'partial'; return d.viewedAt ? 'viewed' : 'sent'; }
function event(d, text) { (d.events = d.events || []).push({ at: Date.now(), text }); d.updated = Date.now(); }
function view(d, full) { const t = tot(d), p = paidOf(d), c = db.clients[d.client];
  const v = { id: d.id, kind: d.kind, number: d.number, status: status(d), client: d.client, clientName: c ? c.name : (d.clientName || '—'), clientEmail: c ? c.email : '', date: d.date, due: d.due, currency: d.currency,
    total: t.total, paid: p, balance: d.kind === 'invoice' ? Math.max(0, t.total - p) : 0, sentAt: d.sentAt, viewedAt: d.viewedAt, updated: d.updated, created: d.created, code: d.code, recur: d.recur || null, from: d.from || null };
  if (!full) return v;
  return { ...v, lines: d.lines, discount: d.discount, notes: d.notes, terms: d.terms, ref: d.ref, supply: d.supply, totals: t, payments: d.payments || [], events: d.events || [], remind: d.remind !== false, reminded: d.reminded || [], accepted: d.accepted || null, declined: d.declined || null, invoice: d.invoice || null }; }
function cleanLines(list, b) { return (Array.isArray(list) ? list : []).slice(0, 200).map(l => ({ desc: clean(l.desc, 300), detail: clean(l.detail, 600), qty: Math.max(-1e6, Math.min(1e6, Math.round((+l.qty || 0) * 1000) / 1000)), unit: clean(l.unit, 12),
  price: Math.max(-1e10, Math.min(1e10, Math.round(+l.price || 0))), vat: b.vatOn ? Math.max(0, Math.min(100, +l.vat || 0)) : 0, item: clean(l.item, 20) || undefined })).filter(l => l.desc || l.price); }
function nextNumber(b, kind) { const k = kind === 'quote' ? ['qPrefix', 'nextQ'] : kind === 'credit' ? ['cPrefix', 'nextC'] : ['prefix', 'nextNo'];
  let n = b[k[1]] || 1, num; const taken = new Set(Object.values(db.docs).filter(d => d.biz === b.id && d.kind === kind).map(d => d.number));
  do { num = (b[k[0]] || '') + String(n).padStart(4, '0'); n++; } while (taken.has(num)); b[k[1]] = n; return num; }
function canCreate(b, kind) { if (kind !== 'invoice' || bizRank(b) >= 1) return true; return usedN(b) < FREE_INVOICES; }
function count(b, kind, d) { if (kind === 'invoice' && !bizRank(b)) { b.used = { m: month(), n: usedN(b) + 1 }; d.counted = month(); } }
function newDoc(b, kind, x, who) {
  if (!canCreate(b, kind)) throw err(402, `Free accounts can make ${FREE_INVOICES} invoices a month. Go Pro for unlimited invoices.`, { need: 'pro' });
  const d = { id: sid(), biz: b.id, kind, status: 'draft', number: '', client: null, date: today(), due: null, currency: b.currency, lines: [], discount: { type: 'pct', value: 0 }, notes: kind === 'invoice' ? b.notes : '', terms: kind === 'invoice' ? b.invTerms : '',
    ref: '', payments: [], events: [], created: Date.now(), updated: Date.now(), code: rid(12), remind: true };
  apply(d, b, x); d.number = clean(x.number, 30) && !Object.values(db.docs).some(o => o.biz === b.id && o.kind === kind && o.number === clean(x.number, 30)) ? clean(x.number, 30) : nextNumber(b, kind);
  if (!d.due && kind !== 'credit') d.due = C.addDays(d.date, kind === 'quote' ? 30 : (+b.terms || 0));
  count(b, kind, d); event(d, `${KINDS[kind]} created${who ? ' by ' + who : ''}`); db.docs[d.id] = d; save(); return d; }
function apply(d, b, x) {
  if (x.client !== undefined) { const c = db.clients[x.client]; d.client = c && c.biz === b.id ? c.id : null; if (c && x.currency === undefined && c.currency) d.currency = c.currency; }
  if (x.date !== undefined && C.okDate(x.date)) d.date = x.date; if (x.due !== undefined) d.due = C.okDate(x.due) ? x.due : null; if (x.supply !== undefined) d.supply = C.okDate(x.supply) ? x.supply : null;
  if (x.currency !== undefined && CURRENCIES.includes(x.currency)) d.currency = x.currency;
  if (x.lines !== undefined) d.lines = cleanLines(x.lines, b);
  if (x.discount !== undefined) d.discount = { type: x.discount && x.discount.type === 'amt' ? 'amt' : 'pct', value: Math.max(0, +(x.discount && x.discount.value) || 0) };
  for (const k of ['notes', 'terms']) if (x[k] !== undefined) d[k] = clean(x[k], 3000); if (x.ref !== undefined) d.ref = clean(x.ref, 60);
  if (x.remind !== undefined) d.remind = !!x.remind; }
const docLink = (req, d) => base(req) + (d.kind === 'quote' ? '/q/' : '/i/') + d.code;
async function pdfOf(req, d) { const b = db.biz[d.biz], st = status(d);
  return P.make(d, b, db.clients[d.client], tot(d), { footer: !bizRank(b), paid: st === 'paid' && d.kind === 'invoice', paidAmt: d.kind === 'invoice' ? paidOf(d) : 0, payUrl: (d.kind === 'quote' || (d.kind === 'invoice' && st !== 'paid')) && d.status !== 'draft' ? docLink(req, d) : '' }); }
const mailOpts = b => ({ brand: b.name || 'Billsmith', color: b.color, replyTo: okEmail(b.email) ? b.email : undefined });
async function sendDoc(req, d, b, to, message, cc, again) {
  const c = db.clients[d.client], t = tot(d), who = b.name || b.email, link = docLink(req, d), money = C.fmt(d.kind === 'invoice' ? Math.max(0, t.total - paidOf(d)) : t.total, d.currency);
  const pdf = await pdfOf(req, d), attach = { filename: `${KINDS[d.kind]} ${d.number}.pdf`, content: pdf.toString('base64') };
  const hi = c && c.contact ? `Hi ${c.contact.split(' ')[0]},` : (c ? `Hi ${c.name},` : 'Hello,');
  const lines = d.kind === 'quote' ? `${hi}\n\n${message || `Here is our quote ${d.number} for ${money}.`}\n\nYou can look through it and accept it online${d.due ? ' before ' + C.nice(d.due) : ''}.`
    : d.kind === 'credit' ? `${hi}\n\n${message || `Here is credit note ${d.number} for ${money}.`}`
    : `${hi}\n\n${message || `Here is invoice ${d.number} for ${money}${d.due ? ', due on ' + C.nice(d.due) : ''}.`}\n\nThe invoice is attached as a PDF. You can also view it and pay online.`;
  const ok = await mail(to, again ? `Copy of ${KINDS[d.kind].toLowerCase()} ${d.number} from ${who}` : `${KINDS[d.kind]} ${d.number} from ${who}${d.kind === 'invoice' ? ' — ' + money : ''}`, d.kind === 'quote' ? `Quote ${d.number}` : `${KINDS[d.kind]} ${d.number}`, lines,
    [d.kind === 'quote' ? 'View and accept the quote' : d.kind === 'invoice' ? (bizRank(b) && b.stripeKey ? 'View and pay the invoice' : 'View the invoice') : 'View the credit note', link], { ...mailOpts(b), cc, attach });
  return ok; }

// ---------- reminders and recurring invoices ----------
const REMIND_TEXT = { before: (d, m, b) => [`Reminder: invoice ${d.number} is due on ${C.nice(d.due)}`, 'A friendly reminder', `Just a reminder that invoice ${d.number} for ${m} is due on ${C.nice(d.due)}.\n\nIf you have already paid, thank you — please ignore this e-mail.`],
  due: (d, m) => [`Invoice ${d.number} is due today`, 'Your invoice is due today', `Invoice ${d.number} for ${m} is due today, ${C.nice(d.due)}.\n\nIf you have already paid, thank you — please ignore this e-mail.`],
  after: (d, m, b, n) => [`Overdue: invoice ${d.number} (${n} days)`, 'Your invoice is overdue', `Invoice ${d.number} for ${m} was due on ${C.nice(d.due)} and is now ${n} days overdue.\n\nPlease pay as soon as you can. If there is a problem, just reply to this e-mail.`] };
async function remind(req, d, b, stage, n) { const c = db.clients[d.client]; if (!c || !okEmail(c.email)) return false; const m = C.fmt(Math.max(0, tot(d).total - paidOf(d)), d.currency);
  const [subj, title, text] = REMIND_TEXT[stage](d, m, b, n);
  await mail(c.email, subj, title, text, [b.stripeKey && bizRank(b) ? 'View and pay the invoice' : 'View the invoice', docLink(req, d)], mailOpts(b)); event(d, `Reminder sent to ${c.email} (${stage === 'before' ? 'before the due date' : stage === 'due' ? 'on the due date' : n + ' days late'})`); return true; }
async function sweep(req) { const now = today(), out = { reminders: 0, recurring: 0, expired: 0 };
  // recurring invoices first, so a new one can be chased later
  for (const r of Object.values(db.recur)) { const b = db.biz[r.biz]; if (!b || !r.active || bizRank(b) < 1) continue;
    let guard = 0; while (r.next <= now && guard++ < 24) { if (r.end && r.next > r.end) { r.active = false; break; }
      try { const d = newDoc(b, 'invoice', { client: r.client, lines: r.lines, discount: r.discount, notes: r.notes, terms: r.terms, currency: r.currency, date: r.next, due: C.addDays(r.next, +r.dueDays || 0) }, 'the schedule');
        d.recur = r.id; d.status = 'sent'; d.sentOn = r.next; r.count = (r.count || 0) + 1; r.last = d.id; out.recurring++;
        const c = db.clients[d.client]; if (r.autoSend && c && okEmail(c.email)) { await sendDoc(req, d, b, c.email); d.sentAt = Date.now(); event(d, `Sent automatically to ${c.email}`); }
        else { d.status = 'draft'; mail(b.email, `New recurring invoice ${d.number} is ready`, 'A recurring invoice is ready', `Invoice ${d.number} for ${c ? c.name : 'your client'} has been made from your schedule. Open it to check and send it.`, ['Open the invoice', base(req) + '/app/invoices/' + d.id]); }
      } catch (e) { console.error('recurring failed', r.id, e.message); break; }
      r.next = C.next(r.next, r.every); if (r.end && r.next > r.end) r.active = false; if (r.times && r.count >= r.times) { r.active = false; break; } } save(); }
  for (const d of Object.values(db.docs)) { const b = db.biz[d.biz]; if (!b) continue; const st = status(d);
    if (d.kind === 'quote' && st === 'expired' && !d.expiredNote) { d.expiredNote = true; event(d, 'The quote passed its expiry date'); out.expired++; continue; }
    // a late payment fee, added once when an invoice is this many days late (Pro), like FreshBooks
    const LF = b.lateFee; if (d.kind === 'invoice' && st === 'overdue' && LF && LF.on && LF.value > 0 && !d.lateFee && bizRank(b) >= 1 && d.remind !== false && C.daysBetween(d.due, now) >= LF.after) {
      const owed = tot(d).total - paidOf(d), fee = LF.type === 'fixed' ? Math.round(LF.value) : Math.round(owed * LF.value / 100);
      if (fee > 0) { d.lines.push({ desc: `Late payment fee (${LF.type === 'fixed' ? C.fmt(fee, d.currency) : LF.value + '%'}, ${LF.after}+ days overdue)`, detail: '', qty: 1, unit: '', price: fee, vat: 0 }); d.lateFee = { amount: fee, at: Date.now() };
        event(d, `Late payment fee of ${C.fmt(fee, d.currency)} added`); out.lateFees = (out.lateFees || 0) + 1; save(); } }
    if (d.kind !== 'invoice' || !['sent', 'viewed', 'partial', 'overdue'].includes(st) || !d.due || !b.autoRemind || d.remind === false || bizRank(b) < 1) continue;
    const days = C.daysBetween(now, d.due), done = d.reminded = d.reminded || [], [before, , after] = (b.remindDays || [3, 0, 7]).map(Number), sent = d.sentOn || d.date;
    let stage = null, n = 0;
    if (days < 0 && -days >= after && !done.includes('after')) { stage = 'after'; n = -days; }
    else if (days <= 0 && -days < after && !done.includes('due') && !done.includes('after')) stage = 'due';
    else if (days > 0 && days <= before && !done.includes('before') && C.daysBetween(sent, now) >= 1) stage = 'before';
    if (stage && await remind(req, d, b, stage, n)) { done.push(stage); if (stage === 'after') done.push('due'); out.reminders++; save(); } }
  return out; }
setInterval(() => sweep({ headers: { host: 'localhost:' + PORT } }).catch(e => console.error('sweep', e.message)), +process.env.SWEEP_EVERY_MS || 36e5).unref();

// ---------- reports ----------
function report(b, from, to, basis) {
  const docs = Object.values(db.docs).filter(d => d.biz === b.id && d.status !== 'draft' && d.status !== 'void' && d.kind !== 'quote'), inR = x => x >= from && x <= to, byCur = {};
  const bucket = cur => byCur[cur] = byCur[cur] || { currency: cur, invoiced: 0, credited: 0, received: 0, outstanding: 0, overdue: 0, vat: {}, vatOut: 0, expenses: 0, vatIn: 0, clients: {}, months: {} };
  for (const d of docs) { const t = tot(d), k = bucket(d.currency), sign = d.kind === 'credit' ? -1 : 1, st = status(d);
    if (d.kind === 'invoice' && ['sent', 'viewed', 'partial', 'overdue'].includes(st)) { const bal = t.total - paidOf(d); k.outstanding += bal; if (st === 'overdue') k.overdue += bal; }
    if (basis !== 'cash' && inR(d.date)) { if (sign > 0) k.invoiced += t.total; else k.credited += t.total;
      for (const v of t.vat) { const r = k.vat[v.rate] = k.vat[v.rate] || { rate: v.rate, net: 0, vat: 0 }; r.net += sign * v.net; r.vat += sign * v.vat; } k.vatOut += sign * t.vatTotal;
      const cn = (db.clients[d.client] || {}).name || '—'; k.clients[cn] = (k.clients[cn] || 0) + sign * t.total; }
    for (const p of d.payments || []) if (inR(p.date)) { k.received += p.amount; k.months[p.date.slice(0, 7)] = (k.months[p.date.slice(0, 7)] || 0) + p.amount;
      if (basis === 'cash' && t.total > 0) { const share = p.amount / t.total; for (const v of t.vat) { const r = k.vat[v.rate] = k.vat[v.rate] || { rate: v.rate, net: 0, vat: 0 }; r.net += C.round(v.net * share); r.vat += C.round(v.vat * share); } k.vatOut += C.round(t.vatTotal * share);
        const cn = (db.clients[d.client] || {}).name || '—'; k.clients[cn] = (k.clients[cn] || 0) + p.amount; } } }
  for (const e of Object.values(db.expenses)) if (e.biz === b.id && inR(e.date)) { const k = bucket(e.currency || b.currency); k.expenses += e.amount; k.vatIn += e.vat || 0; }
  const out = Object.values(byCur).map(k => ({ ...k, vat: Object.values(k.vat).sort((a, b) => b.rate - a.rate), clients: Object.entries(k.clients).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, total]) => ({ name, total })),
    months: Object.entries(k.months).sort().map(([m, total]) => ({ month: m, total })), vatReturn: { box1: k.vatOut, box4: k.vatIn, box5: k.vatOut - k.vatIn, box6: Object.values(k.vat).reduce((a, r) => a + r.net, 0), box7: k.expenses - k.vatIn } }));
  out.sort((a, b2) => (a.currency === b.currency ? -1 : b2.currency === b.currency ? 1 : 0)); return out; }

// ---------- AI ----------
async function ai(messages, max = 1200) { if (!MM_KEY) throw err(503, 'AI is not switched on yet.');
  const r = await fetch(MM_BASE + '/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + MM_KEY }, signal: AbortSignal.timeout(90000), body: JSON.stringify({ model: MM_MODEL, messages, max_tokens: max, temperature: 0.2 }) });
  const j = await r.json().catch(() => ({})); const t = String(((j.choices || [])[0] || {}).message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').replace(/^[\s\S]*<\/think>/, '').trim();
  if (!r.ok || !t) { console.error('ai failed', r.status, JSON.stringify(j).slice(0, 200)); throw err(502, 'The AI is busy. Please try again in a minute.'); } return t; }

// ---------- static ----------
const SPA = /^\/(|login|register|forgot|reset|pricing|privacy|terms|features|welcome|app(\/[\w/-]*)?|i\/[\w-]+|q\/[\w-]+|c\/[\w-]+|join)$/;
function staticFile(req, res, p) {
  let f = SPA.test(p) ? 'index.html' : p.slice(1); f = path.normalize(path.join(PUB, f)); if (!f.startsWith(PUB) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return false;
  const ext = path.extname(f); res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600', ...HEAD });
  if (ext === '.html' && /^\/(i|q|c)\//.test(p)) { res.end(fs.readFileSync(f, 'utf8').replace('<meta name="robots" content="index,follow">', '<meta name="robots" content="noindex">')); return true; }
  fs.createReadStream(f).pipe(res); return true; }

// ---------- routes ----------
http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname.replace(/\/+$/, '') || '/', M = (m, r) => req.method === m && (typeof r === 'string' ? p === r : r.test(p)), u = me(req), ip = ipOf(req);
  try {
    if (M('GET', '/healthz')) return send(res, 200, { ok: true });
    if (M('GET', '/api/info')) return send(res, 200, { payments: !!STRIPE, mail: !!RESEND, ai: !!MM_KEY, google: !!(G_ID && G_SECRET), free: FREE_INVOICES, team: TEAM_MAX, currencies: C.CUR, plans: Object.fromEntries(Object.entries(PLANS).map(([k, v]) => [k, { name: v.name, price: v.price / 100 }])) });
    // ---------- accounts ----------
    if (M('POST', '/api/register')) { const b = await json(req); const email = clean(b.email, 120).toLowerCase(), name = clean(b.name, 80), pw = String(b.password || '');
      if (limited('reg:' + ip, 10, 36e5)) return send(res, 429, { error: 'Too many tries. Please wait a little.' });
      if (!okEmail(email)) return send(res, 400, { error: 'Please enter a valid e-mail address.' }); if (!name) return send(res, 400, { error: 'Please enter your name.' }); if (pw.length < 8) return send(res, 400, { error: 'Use at least 8 characters for your password.' });
      if (db.users[email]) return send(res, 409, { error: 'There is already an account with this e-mail. Log in instead.' });
      const nu = makeUser(email, name, pw); await mail(email, 'Welcome to Billsmith', `Welcome, ${name.split(' ')[0]}`, 'Your account is ready. Add your business details once, then make your first invoice in about a minute.\n\nYou get 5 free invoices every month.', ['Make my first invoice', base(req) + '/app']);
      return send(res, 200, { user: pubUser(nu) }, { 'Set-Cookie': login(nu) }); }
    if (M('POST', '/api/login')) { const b = await json(req); const email = clean(b.email, 120).toLowerCase(), x = db.users[email];
      if (limited('login:' + ip, 20, 9e5)) return send(res, 429, { error: 'Too many tries. Please wait 15 minutes.' });
      if (x && !x.pass && x.google) return send(res, 400, { error: 'This account uses Google. Press "Continue with Google".' });
      if (!x || !checkPw(String(b.password || ''), x.pass)) return send(res, 401, { error: 'That e-mail and password do not match.' }); return send(res, 200, { user: pubUser(x) }, { 'Set-Cookie': login(x) }); }
    if (M('POST', '/api/logout')) { const t = cookies(req).bs; if (t) { delete db.sessions[t]; save(); } return send(res, 200, { ok: true }, { 'Set-Cookie': 'bs=; Path=/; Max-Age=0' }); }
    if (M('GET', '/api/me')) { if (u) await refreshPlan(u); return send(res, 200, { user: u ? pubUser(u) : null }); }
    if (M('POST', '/api/forgot')) { const b = await json(req); const email = clean(b.email, 120).toLowerCase();
      if (limited('forgot:' + ip, 5, 36e5)) return send(res, 429, { error: 'Too many tries. Please wait a little.' }); if (!RESEND) return send(res, 400, { error: 'Password reset by e-mail is not switched on yet.' });
      if (db.users[email]) { const t = rid(24); db.resets[t] = { email, at: Date.now() }; save(); await mail(email, 'Reset your Billsmith password', 'Reset your password', 'Someone asked to reset the password for this account. If it was you, press the button. The link works for one hour.', ['Choose a new password', base(req) + '/reset?t=' + t]); }
      return send(res, 200, { ok: true }); }
    if (M('POST', '/api/reset')) { const b = await json(req), r = db.resets[String(b.token || '')]; if (!r || Date.now() - r.at > 36e5) return send(res, 400, { error: 'This link has expired. Ask for a new one.' });
      if (String(b.password || '').length < 8) return send(res, 400, { error: 'Use at least 8 characters for your password.' }); const x = db.users[r.email]; delete db.resets[b.token]; if (!x) return send(res, 400, { error: 'This link has expired. Ask for a new one.' });
      for (const [t, s] of Object.entries(db.sessions)) if (s.email === x.email) delete db.sessions[t]; x.pass = hashPw(String(b.password)); return send(res, 200, { user: pubUser(x) }, { 'Set-Cookie': login(x) }); }
    // Google sign-in
    if (M('GET', '/auth/google')) { if (!G_ID) { res.writeHead(302, { Location: '/login?e=google' }); return res.end(); } const st = rid(16); db.states[st] = { at: Date.now() };
      const q = new URLSearchParams({ client_id: G_ID, redirect_uri: base(req) + '/auth/google/callback', response_type: 'code', scope: 'openid email profile', state: st, prompt: 'select_account' });
      res.writeHead(302, { Location: (process.env.GOOGLE_AUTH || 'https://accounts.google.com/o/oauth2/v2/auth') + '?' + q }); return res.end(); }
    if (M('GET', '/auth/google/callback')) { const st = url.searchParams.get('state'), code = url.searchParams.get('code'); const back = (to, c) => { res.writeHead(302, { Location: to, ...(c ? { 'Set-Cookie': c } : {}) }); res.end(); };
      if (!st || !db.states[st] || !code) return back('/login?e=google'); delete db.states[st];
      try { const tr = await fetch(process.env.GOOGLE_TOKEN || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: G_ID, client_secret: G_SECRET, redirect_uri: base(req) + '/auth/google/callback', grant_type: 'authorization_code' }) });
        const tj = await tr.json(); if (!tr.ok || !tj.access_token) throw new Error('token');
        const ir = await fetch(process.env.GOOGLE_USERINFO || 'https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: 'Bearer ' + tj.access_token } }), info = await ir.json();
        const email = clean(info.email, 120).toLowerCase(); if (!okEmail(email) || info.email_verified === false) throw new Error('email');
        let x = db.users[email]; const fresh = !x; if (!x) x = makeUser(email, clean(info.name, 80) || email.split('@')[0], null, { google: true }); else { x.google = true; save(); }
        return back(fresh ? '/app?welcome=1' : '/app', login(x)); } catch (e) { console.error('google', e.message); return back('/login?e=google'); } }
    if (M('POST', '/api/account')) { if (!u) return send(res, 401, { error: 'Please log in.' }); const b = await json(req);
      if (b.name !== undefined) u.name = clean(b.name, 80) || u.name;
      if (b.password) { if (u.pass && !checkPw(String(b.current || ''), u.pass)) return send(res, 400, { error: 'Your current password is not right.' }); if (String(b.password).length < 8) return send(res, 400, { error: 'Use at least 8 characters for your new password.' }); u.pass = hashPw(String(b.password)); }
      if (b.active !== undefined) { const x = db.biz[b.active]; if (x && (x.owner === u.email || (x.members.includes(u.email) && bizRank(x) >= 2))) u.active = x.id; }
      save(); return send(res, 200, { user: pubUser(u) }); }
    if (M('POST', '/api/account/delete')) { if (!u) return send(res, 401, { error: 'Please log in.' }); const b = await json(req);
      if (u.pass ? !checkPw(String(b.password || ''), u.pass) : String(b.password || '') !== 'DELETE') return send(res, 400, { error: u.pass ? 'Your password is not right.' : 'Type DELETE to confirm.' });
      if (u.subId && STRIPE) try { await stripe('subscriptions/' + u.subId, null, STRIPE, 'DELETE'); } catch (_) {}
      const bid = u.biz; for (const t of ['docs', 'clients', 'items', 'recur', 'expenses']) for (const [k, v] of Object.entries(db[t])) if (v.biz === bid) delete db[t][k]; delete db.biz[bid];
      for (const x of Object.values(db.biz)) x.members = x.members.filter(e => e !== u.email);
      for (const [t, s] of Object.entries(db.sessions)) if (s.email === u.email) delete db.sessions[t]; delete db.users[u.email]; save(); return send(res, 200, { ok: true }, { 'Set-Cookie': 'bs=; Path=/; Max-Age=0' }); }

    // ---------- public pages: invoice, quote, client portal (no account) ----------
    let m = p.match(/^\/api\/pub\/(i|q)\/([\w-]{10,})(\/[\w.]+)?$/);
    if (m) { const d = Object.values(db.docs).find(x => x.code === m[2] && (m[1] === 'q' ? x.kind === 'quote' : x.kind !== 'quote')), sub = m[3] || '';
      if (!d || d.status === 'draft') return send(res, 404, { error: 'This link does not work. Ask the sender for a new one.' }); const b = db.biz[d.biz], c = db.clients[d.client] || {};
      if (!sub && req.method === 'GET') { const owner = u && (b.owner === u.email || b.members.includes(u.email));
        if (!owner && !d.viewedAt && d.status !== 'void') { d.viewedAt = Date.now(); event(d, `Opened by the client`); save(); if (d.kind !== 'credit') mail(b.email, `${c.name || 'Your client'} opened ${KINDS[d.kind].toLowerCase()} ${d.number}`, `${KINDS[d.kind]} ${d.number} was opened`, `${c.name || 'Your client'} has just opened ${KINDS[d.kind].toLowerCase()} ${d.number}.`, ['Open it', base(req) + '/app/' + (d.kind === 'quote' ? 'quotes/' : 'invoices/') + d.id]); }
        const bz = pubBiz(b); return send(res, 200, { doc: { ...view(d, true), events: undefined, reminded: undefined, remind: undefined, client: undefined }, client: { name: c.name, contact: c.contact, address: c.address, email: c.email, vatNo: c.vatNo },
          biz: { name: bz.name, address: bz.address, email: bz.email, phone: bz.phone, vatNo: bz.vatNo, companyNo: bz.companyNo, logo: bz.logo, color: bz.color, bankName: bz.bankName, sortCode: bz.sortCode, accountNo: bz.accountNo, iban: bz.iban, bic: bz.bic, footer: bz.footer, cardPay: bz.cardPay },
          portal: c.portal ? '/c/' + c.portal : null, owner: !!owner, badge: !bizRank(b) }); }
      if (sub === '/pdf' && req.method === 'GET') return fileOut(res, await pdfOf(req, d), `${KINDS[d.kind]} ${d.number}.pdf`, 'application/pdf', url.searchParams.has('view'));
      if (sub === '/pay' && req.method === 'POST') { if (d.kind !== 'invoice' || !b.stripeKey || bizRank(b) < 1) return send(res, 400, { error: 'Card payments are not switched on for this invoice. Please pay by bank transfer.' });
        const st = status(d); if (st === 'paid' || st === 'void') return send(res, 409, { error: st === 'paid' ? 'This invoice is already paid. Thank you!' : 'This invoice has been cancelled.' });
        if (limited('pay:' + ip, 20, 36e5)) return send(res, 429, { error: 'Please wait a little and try again.' });
        const bal = tot(d).total - paidOf(d), link = docLink(req, d);
        const s = await stripe('checkout/sessions', { mode: 'payment', 'line_items[0][price_data][currency]': d.currency.toLowerCase(), 'line_items[0][price_data][unit_amount]': bal, 'line_items[0][price_data][product_data][name]': `Invoice ${d.number} — ${b.name || 'payment'}`, 'line_items[0][quantity]': 1,
          success_url: link + '?paid={CHECKOUT_SESSION_ID}', cancel_url: link, 'metadata[invoice]': d.id, 'metadata[app]': 'billsmith', ...(okEmail(c.email) ? { customer_email: c.email } : {}), client_reference_id: d.id }, b.stripeKey);
        return send(res, 200, { url: s.url }); }
      if (sub === '/confirm' && req.method === 'POST') { const bb = await json(req), sesId = clean(bb.session, 200); if (!/^cs_[\w]+$/.test(sesId) || !b.stripeKey) return send(res, 400, { error: 'We could not check that payment.' });
        if ((d.payments || []).some(x => x.ref === sesId)) return send(res, 200, { ok: true, status: status(d) });
        const s = await stripe('checkout/sessions/' + encodeURIComponent(sesId), null, b.stripeKey); if (s.payment_status !== 'paid' || (s.metadata || {}).invoice !== d.id) return send(res, 400, { error: 'This payment has not gone through yet.' });
        if (!(d.payments || []).some(x => x.ref === sesId)) { d.payments.push({ id: sid(), amount: s.amount_total, date: today(), method: 'card', ref: sesId, note: 'Paid online by card', at: Date.now() }); event(d, `Paid ${C.fmt(s.amount_total, d.currency)} by card online`); save();
          mail(b.email, `Paid: invoice ${d.number} — ${C.fmt(s.amount_total, d.currency)}`, 'You have been paid', `${c.name || 'Your client'} paid ${C.fmt(s.amount_total, d.currency)} for invoice ${d.number} by card. The money goes to your Stripe account.`, ['Open the invoice', base(req) + '/app/invoices/' + d.id]);
          if (okEmail(c.email)) mail(c.email, `Receipt for invoice ${d.number}`, 'Thank you for your payment', `We have received ${C.fmt(s.amount_total, d.currency)} for invoice ${d.number}. Thank you!`, ['View the invoice', docLink(req, d)], mailOpts(b)); }
        return send(res, 200, { ok: true, status: status(d) }); }
      if (sub === '/accept' && req.method === 'POST') { if (d.kind !== 'quote') return send(res, 404, { error: 'Not found.' }); const bb = await json(req), name = clean(bb.name, 80);
        if (!['sent', 'viewed'].includes(status(d))) return send(res, 409, { error: status(d) === 'expired' ? 'This quote has expired. Please ask for a new one.' : 'This quote can no longer be accepted.' });
        if (!name) return send(res, 400, { error: 'Please type your full name to accept.' }); if (!bb.agree) return send(res, 400, { error: 'Please tick the box to agree to the quote.' });
        d.status = 'accepted'; d.accepted = { name, at: Date.now(), ip, sig: /^data:image\/png;base64,[\w+/=]+$/.test(bb.sig || '') && bb.sig.length < 2e5 ? bb.sig : null }; event(d, `Accepted by ${name}`); save();
        mail(b.email, `Quote ${d.number} accepted by ${name}`, 'Your quote was accepted', `${name}${c.name ? ' (' + c.name + ')' : ''} accepted quote ${d.number} for ${C.fmt(tot(d).total, d.currency)}.\n\nTurn it into an invoice with one click.`, ['Open the quote', base(req) + '/app/quotes/' + d.id]);
        return send(res, 200, { ok: true }); }
      if (sub === '/decline' && req.method === 'POST') { if (d.kind !== 'quote' || !['sent', 'viewed'].includes(status(d))) return send(res, 409, { error: 'This quote can no longer be declined.' }); const bb = await json(req);
        d.status = 'declined'; d.declined = { reason: clean(bb.reason, 500), at: Date.now() }; event(d, 'Declined' + (d.declined.reason ? ': ' + d.declined.reason : '')); save();
        mail(b.email, `Quote ${d.number} was declined`, 'Your quote was declined', `${c.name || 'Your client'} declined quote ${d.number}.${d.declined.reason ? '\n\nReason: ' + d.declined.reason : ''}`, ['Open the quote', base(req) + '/app/quotes/' + d.id]); return send(res, 200, { ok: true }); }
      return send(res, 404, { error: 'Not found.' }); }
    m = p.match(/^\/api\/pub\/c\/([\w-]{10,})$/);
    if (m && req.method === 'GET') { const c = Object.values(db.clients).find(x => x.portal === m[1]); if (!c) return send(res, 404, { error: 'This link does not work. Ask for a new one.' }); const b = db.biz[c.biz];
      const docs = Object.values(db.docs).filter(d => d.client === c.id && d.status !== 'draft' && d.status !== 'void').sort((a, b2) => b2.date.localeCompare(a.date) || b2.created - a.created).map(d => view(d));
      const bal = {}; for (const d of docs) if (d.kind === 'invoice') bal[d.currency] = (bal[d.currency] || 0) + d.balance; else if (d.kind === 'credit') bal[d.currency] = (bal[d.currency] || 0) - d.total;
      return send(res, 200, { client: { name: c.name }, biz: { name: b.name, logo: b.logo, color: b.color, email: b.email }, docs: docs.map(d => ({ ...d, link: (d.kind === 'quote' ? '/q/' : '/i/') + d.code, code: undefined })), balance: bal }); }

    // ---------- the app (logged in) ----------
    if (!p.startsWith('/api/')) { if (staticFile(req, res, p)) return; return send(res, 404, { error: 'Not found.' }); }
    if (!u) return send(res, 401, { error: 'Please log in.' });
    const B = bizOf(u), owner = role(u, B) === 'owner', who = u.name || u.email;
    const mine = (t, id) => { const x = db[t][id]; return x && x.biz === B.id ? x : null; };
    // business settings
    if (M('PUT', '/api/biz')) { const b = await json(req, 6e5);
      for (const k of ['name', 'email', 'phone', 'vatNo', 'companyNo', 'bankName', 'sortCode', 'accountNo', 'iban', 'bic', 'prefix', 'qPrefix', 'cPrefix']) if (b[k] !== undefined) B[k] = clean(b[k], k === 'name' ? 120 : 60);
      for (const k of ['address', 'footer', 'notes', 'invTerms']) if (b[k] !== undefined) B[k] = clean(b[k], 1500);
      if (b.email !== undefined && B.email && !okEmail(B.email)) return send(res, 400, { error: 'The business e-mail does not look right.' });
      if (b.color !== undefined && /^#[\da-f]{6}$/i.test(b.color)) B.color = b.color; if (b.currency !== undefined && CURRENCIES.includes(b.currency)) B.currency = b.currency;
      if (b.vatRate !== undefined) B.vatRate = Math.max(0, Math.min(100, +b.vatRate || 0)); if (b.vatOn !== undefined) B.vatOn = !!b.vatOn; if (b.terms !== undefined) B.terms = Math.max(0, Math.min(365, Math.round(+b.terms || 0)));
      for (const k of ['nextNo', 'nextQ', 'nextC']) if (b[k] !== undefined) B[k] = Math.max(1, Math.min(1e7, Math.round(+b[k] || 1)));
      if (b.lateFee !== undefined) { const L = b.lateFee || {}; B.lateFee = { on: !!L.on, type: L.type === 'fixed' ? 'fixed' : 'pct', value: Math.max(0, Math.min(L.type === 'fixed' ? 1e7 : 50, +L.value || 0)), after: Math.max(1, Math.min(180, Math.round(+L.after || 14))) }; }
      if (b.autoRemind !== undefined) B.autoRemind = !!b.autoRemind; if (Array.isArray(b.remindDays)) B.remindDays = [0, 1, 2].map(i => Math.max(0, Math.min(90, Math.round(+b.remindDays[i] || 0)))).map((v, i) => i === 2 ? Math.max(1, v) : v);
      if (b.logo !== undefined) { if (b.logo && !(/^data:image\/(png|jpeg);base64,[\w+/=]+$/.test(b.logo) && b.logo.length < 4.2e5)) return send(res, 400, { error: 'The logo must be a PNG or JPG under 300 KB.' }); B.logo = b.logo || null; }
      if (b.stripeKey !== undefined) { if (!owner) return send(res, 403, { error: 'Only the account owner can change payment settings.' }); const k = clean(b.stripeKey, 200);
        if (k && !/^(sk|rk)_(live|test)_[\w]{10,}$/.test(k)) return send(res, 400, { error: 'That does not look like a Stripe secret key. It starts with sk_live_ (or rk_live_ for a restricted key).' });
        if (k) { try { await stripe('balance', null, k); } catch (e) { return send(res, 400, { error: 'Stripe did not accept that key: ' + e.message }); } } B.stripeKey = k; }
      if (b.onboarded) B.onboarded = true; save(); return send(res, 200, { user: pubUser(u) }); }
    // team (Business plan)
    if (M('POST', '/api/team')) { if (!owner) return send(res, 403, { error: 'Only the owner can invite people.' }); if (bizRank(B) < 2) return send(res, 402, { error: 'Team members come with the Business plan.', need: 'business' });
      const b = await json(req), email = clean(b.email, 120).toLowerCase(); if (!okEmail(email)) return send(res, 400, { error: 'Please enter a valid e-mail address.' }); if (email === u.email) return send(res, 400, { error: 'That is you.' });
      if (B.members.length + B.invites.length >= TEAM_MAX) return send(res, 400, { error: `You can have up to ${TEAM_MAX} team members.` });
      if (db.users[email]) { if (!B.members.includes(email)) B.members.push(email); } else if (!B.invites.includes(email)) B.invites.push(email); save();
      await mail(email, `${who} invited you to ${B.name || 'their business'} on Billsmith`, 'You have been invited', `${who} added you to ${B.name || 'their business'} on Billsmith, so you can make and send invoices together.\n\n${db.users[email] ? 'Log in and pick the business from the menu.' : 'Create a free account with this e-mail address to join.'}`, [db.users[email] ? 'Log in' : 'Join now', base(req) + (db.users[email] ? '/login' : '/register?email=' + encodeURIComponent(email))]);
      return send(res, 200, { user: pubUser(u) }); }
    m = p.match(/^\/api\/team\/(.+)$/); if (m && req.method === 'DELETE') { if (!owner) return send(res, 403, { error: 'Only the owner can remove people.' }); const e = decodeURIComponent(m[1]).toLowerCase();
      B.members = B.members.filter(x => x !== e); B.invites = B.invites.filter(x => x !== e); const x = db.users[e]; if (x && x.active === B.id) x.active = x.biz; save(); return send(res, 200, { user: pubUser(u) }); }
    // dashboard
    if (M('GET', '/api/dashboard')) { const docs = Object.values(db.docs).filter(d => d.biz === B.id), cur = B.currency, t0 = today(), m0 = month();
      const age = { current: 0, d30: 0, d60: 0, older: 0 }; let outstanding = 0, overdue = 0, overdueN = 0, paidMonth = 0, invoicedMonth = 0, quotesOpen = 0, quotesOpenN = 0; const months = {};
      for (let i = 11; i >= 0; i--) months[C.addMonths(m0 + '-01', -i).slice(0, 7)] = 0;
      for (const d of docs) { if (d.currency !== cur) continue; const st = status(d), t = tot(d);
        if (d.kind === 'invoice' && ['sent', 'viewed', 'partial', 'overdue'].includes(st)) { outstanding += t.total - paidOf(d); if (st === 'overdue') { overdue += t.total - paidOf(d); overdueN++; } const late = d.due ? C.daysBetween(d.due, t0) : 0; age[late <= 0 ? 'current' : late <= 30 ? 'd30' : late <= 60 ? 'd60' : 'older'] += t.total - paidOf(d); }
        if (d.kind === 'invoice' && d.status !== 'draft' && d.status !== 'void' && d.date.slice(0, 7) === m0) invoicedMonth += t.total;
        if (d.kind === 'quote' && ['sent', 'viewed'].includes(st)) { quotesOpen += t.total; quotesOpenN++; }
        for (const pm of d.payments || []) { if (pm.date.slice(0, 7) === m0) paidMonth += pm.amount; if (months[pm.date.slice(0, 7)] !== undefined) months[pm.date.slice(0, 7)] += pm.amount; } }
      const recent = docs.flatMap(d => (d.events || []).slice(-4).map(e => ({ ...e, doc: d.id, kind: d.kind, number: d.number }))).sort((a, b) => b.at - a.at).slice(0, 12);
      const due = docs.filter(d => d.kind === 'invoice' && ['sent', 'viewed', 'partial', 'overdue'].includes(status(d))).sort((a, b) => (a.due || '').localeCompare(b.due || '')).slice(0, 6).map(d => view(d));
      return send(res, 200, { currency: cur, age, outstanding, overdue, overdueN, paidMonth, invoicedMonth, quotesOpen, quotesOpenN, months: Object.entries(months).map(([month, total]) => ({ month, total })), recent, due, counts: { invoices: docs.filter(d => d.kind === 'invoice').length, clients: Object.values(db.clients).filter(c => c.biz === B.id).length }, today: t0 }); }
    // clients
    if (M('GET', '/api/clients')) { const list = Object.values(db.clients).filter(c => c.biz === B.id).sort((a, b) => a.name.localeCompare(b.name)).map(c => { const ds = Object.values(db.docs).filter(d => d.client === c.id && d.kind === 'invoice' && d.status !== 'draft' && d.status !== 'void');
        return { ...c, owed: ds.reduce((a, d) => a + Math.max(0, tot(d).total - paidOf(d)), 0), billed: ds.reduce((a, d) => a + tot(d).total, 0), count: ds.length }; }); return send(res, 200, { clients: list }); }
    const cleanClient = (c, b) => { for (const k of ['name', 'contact', 'email', 'phone', 'vatNo']) if (b[k] !== undefined) c[k] = clean(b[k], k === 'name' ? 120 : 80); if (b.email !== undefined) c.email = c.email.toLowerCase();
      for (const k of ['address', 'notes']) if (b[k] !== undefined) c[k] = clean(b[k], 800); if (b.currency !== undefined) c.currency = CURRENCIES.includes(b.currency) ? b.currency : '';
      if (b.terms !== undefined) c.terms = b.terms === '' || b.terms == null ? null : Math.max(0, Math.min(365, Math.round(+b.terms))); };
    if (M('POST', '/api/clients')) { const b = await json(req); if (!clean(b.name)) return send(res, 400, { error: 'Please enter the client\'s name.' }); if (b.email && !okEmail(clean(b.email))) return send(res, 400, { error: 'That e-mail does not look right.' });
      const c = { id: sid(), biz: B.id, name: '', contact: '', email: '', phone: '', address: '', vatNo: '', notes: '', currency: '', terms: null, portal: rid(12), created: Date.now() }; cleanClient(c, b); db.clients[c.id] = c; save(); return send(res, 200, { client: c }); }
    if (M('POST', '/api/clients/import')) { const b = await json(req, 2e6), rows = String(b.csv || '').split(/\r?\n/).map(l => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map(s => s.trim()); }).filter(r => r.some(Boolean));
      if (!rows.length) return send(res, 400, { error: 'The file is empty.' }); const h = rows[0].map(s => s.toLowerCase()), col = n => h.findIndex(x => n.some(k => x.includes(k)));
      const ci = { name: col(['company', 'name', 'client']), email: col(['email', 'e-mail']), phone: col(['phone', 'tel']), address: col(['address']), vatNo: col(['vat']), contact: col(['contact', 'person']) };
      if (ci.name < 0) return send(res, 400, { error: 'The first row should name the columns, with at least a "Name" column.' }); let added = 0, skipped = 0;
      for (const r of rows.slice(1, 2001)) { const name = clean(r[ci.name], 120); if (!name || Object.values(db.clients).some(c => c.biz === B.id && c.name.toLowerCase() === name.toLowerCase())) { skipped++; continue; }
        const c = { id: sid(), biz: B.id, name: '', contact: '', email: '', phone: '', address: '', vatNo: '', notes: '', currency: '', terms: null, portal: rid(12), created: Date.now() };
        cleanClient(c, { name, email: ci.email >= 0 && okEmail(r[ci.email]) ? r[ci.email] : '', phone: ci.phone >= 0 ? r[ci.phone] : '', address: ci.address >= 0 ? r[ci.address] : '', vatNo: ci.vatNo >= 0 ? r[ci.vatNo] : '', contact: ci.contact >= 0 && ci.contact !== ci.name ? r[ci.contact] : '' }); db.clients[c.id] = c; added++; }
      save(); return send(res, 200, { added, skipped }); }
    m = p.match(/^\/api\/clients\/(\w+)$/);
    if (m) { const c = mine('clients', m[1]); if (!c) return send(res, 404, { error: 'Client not found.' });
      if (req.method === 'GET') { const docs = Object.values(db.docs).filter(d => d.client === c.id).sort((a, b) => b.created - a.created).map(d => view(d)); return send(res, 200, { client: c, docs }); }
      if (req.method === 'PUT') { const b = await json(req); if (b.name !== undefined && !clean(b.name)) return send(res, 400, { error: 'Please enter the client\'s name.' }); if (b.email && !okEmail(clean(b.email))) return send(res, 400, { error: 'That e-mail does not look right.' });
        if (b.newPortal) c.portal = rid(12); cleanClient(c, b); save(); return send(res, 200, { client: c }); }
      if (req.method === 'DELETE') { if (Object.values(db.docs).some(d => d.client === c.id && d.status !== 'draft')) return send(res, 409, { error: 'This client has sent invoices or quotes, so it cannot be deleted. You can keep it for your records.' });
        for (const [k, d] of Object.entries(db.docs)) if (d.client === c.id) delete db.docs[k]; delete db.clients[c.id]; save(); return send(res, 200, { ok: true }); } }
    // products and services
    if (M('GET', '/api/items')) return send(res, 200, { items: Object.values(db.items).filter(i => i.biz === B.id).sort((a, b) => a.name.localeCompare(b.name)) });
    const cleanItem = (i, b) => { if (b.name !== undefined) i.name = clean(b.name, 200); if (b.detail !== undefined) i.detail = clean(b.detail, 600); if (b.unit !== undefined) i.unit = clean(b.unit, 12);
      if (b.price !== undefined) i.price = Math.max(-1e10, Math.min(1e10, Math.round(+b.price || 0))); if (b.vat !== undefined) i.vat = Math.max(0, Math.min(100, +b.vat || 0)); };
    if (M('POST', '/api/items')) { const b = await json(req); if (!clean(b.name)) return send(res, 400, { error: 'Please name the product or service.' }); const i = { id: sid(), biz: B.id, name: '', detail: '', unit: '', price: 0, vat: B.vatOn ? B.vatRate : 0, created: Date.now() }; cleanItem(i, b); db.items[i.id] = i; save(); return send(res, 200, { item: i }); }
    m = p.match(/^\/api\/items\/(\w+)$/); if (m) { const i = mine('items', m[1]); if (!i) return send(res, 404, { error: 'Not found.' });
      if (req.method === 'PUT') { const b = await json(req); cleanItem(i, b); if (!i.name) return send(res, 400, { error: 'Please name the product or service.' }); save(); return send(res, 200, { item: i }); }
      if (req.method === 'DELETE') { delete db.items[i.id]; save(); return send(res, 200, { ok: true }); } }
    // invoices, quotes, credit notes
    if (M('GET', '/api/docs')) { const kind = url.searchParams.get('kind') || 'invoice', q = clean(url.searchParams.get('q'), 80).toLowerCase(), st = url.searchParams.get('status') || '';
      let list = Object.values(db.docs).filter(d => d.biz === B.id && (kind === 'all' || d.kind === kind)).map(d => view(d));
      if (st) list = list.filter(d => st === 'unpaid' ? ['sent', 'viewed', 'partial', 'overdue'].includes(d.status) : d.status === st);
      if (q) list = list.filter(d => (d.number + ' ' + d.clientName).toLowerCase().includes(q));
      list.sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created); return send(res, 200, { docs: list }); }
    if (M('POST', '/api/docs')) { const b = await json(req, 1e6), kind = KINDS[b.kind] ? b.kind : 'invoice';
      if (b.client === 'new' && b.newClient && clean(b.newClient.name)) { const c = { id: sid(), biz: B.id, name: '', contact: '', email: '', phone: '', address: '', vatNo: '', notes: '', currency: '', terms: null, portal: rid(12), created: Date.now() }; cleanClient(c, b.newClient);
        if (c.email && !okEmail(c.email)) return send(res, 400, { error: 'The client\'s e-mail does not look right.' }); db.clients[c.id] = c; b.client = c.id; }
      const c = db.clients[b.client]; if (c && c.biz === B.id && c.terms != null && !b.due && kind === 'invoice') b.due = C.addDays(C.okDate(b.date) ? b.date : today(), c.terms);
      const d = newDoc(B, kind, b, who); if (kind === 'credit' && b.against) { const o = mine('docs', b.against); if (o && o.kind === 'invoice') { d.from = o.id; d.client = o.client; d.currency = o.currency; d.ref = o.number; if (!b.lines) d.lines = o.lines.map(l => ({ ...l })); } }
      save(); return send(res, 200, { doc: view(d, true), user: pubUser(u) }); }
    if (M('POST', '/api/ai/lines')) { const b = await json(req), text = clean(b.text, 2000); if (text.length < 5) return send(res, 400, { error: 'Describe the work, e.g. "3 hours of design at £45, plus a £120 logo".' });
      if (aiN(B) >= (bizRank(B) ? AI_PAID : AI_FREE)) return send(res, 402, { error: bizRank(B) ? 'You have used this month\'s AI.' : `Free accounts get ${AI_FREE} AI uses a month. Go Pro for more.`, need: 'pro' });
      if (limited('ai:' + u.email, 15, 36e5)) return send(res, 429, { error: 'Please wait a little before asking again.' });
      const t = await ai([{ role: 'system', content: 'You turn a short description of work or goods into invoice lines. Reply only with JSON. Never invent prices that are not given: use 0 when unknown.' },
        { role: 'user', content: `Make invoice lines from: "${text}"\nDefault VAT rate: ${B.vatOn ? B.vatRate : 0}%. Currency: ${B.currency}.\nReturn JSON {"lines":[{"desc":"short description","qty":number,"unit":"hr/day/item or empty","price":unit price as a number in major units (e.g. 45.5),"vat":percent}]}` }]);
      const mm = t.match(/\{[\s\S]*\}/); let j; try { j = JSON.parse(mm[0]); } catch (_) { return send(res, 502, { error: 'The AI gave an unexpected answer. Please try again.' }); }
      B.ai = { m: month(), n: aiN(B) + 1 }; save();
      return send(res, 200, { lines: cleanLines((j.lines || []).slice(0, 30).map(l => ({ desc: l.desc, qty: +l.qty || 1, unit: l.unit, price: C.toMinor(l.price), vat: l.vat ?? B.vatRate })), B), aiLeft: Math.max(0, (bizRank(B) ? AI_PAID : AI_FREE) - aiN(B)) }); }
    m = p.match(/^\/api\/docs\/(\w+)(\/[\w.]+)?$/);
    if (m) { const d = mine('docs', m[1]), sub = m[2] || ''; if (!d) return send(res, 404, { error: 'Not found.' });
      if (!sub && req.method === 'GET') return send(res, 200, { doc: view(d, true), link: d.status !== 'draft' ? docLink(req, d) : null, portal: db.clients[d.client] ? base(req) + '/c/' + db.clients[d.client].portal : null });
      if (!sub && req.method === 'PUT') { const b = await json(req, 1e6); const st = status(d);
        if (d.kind === 'invoice' && (paidOf(d) > 0 || st === 'void') && (b.lines || b.discount)) return send(res, 409, { error: st === 'void' ? 'This invoice is cancelled.' : 'This invoice has payments, so its lines can no longer change. Make a credit note instead.' });
        if (d.kind === 'quote' && ['accepted', 'invoiced'].includes(st) && (b.lines || b.discount)) return send(res, 409, { error: 'This quote was accepted, so it can no longer change.' });
        if (b.number !== undefined) { const n = clean(b.number, 30); if (!n) return send(res, 400, { error: 'The number cannot be empty.' }); if (Object.values(db.docs).some(o => o !== d && o.biz === B.id && o.kind === d.kind && o.number === n)) return send(res, 409, { error: `There is already ${d.kind === 'invoice' ? 'an invoice' : 'a ' + KINDS[d.kind].toLowerCase()} numbered ${n}.` }); d.number = n; }
        apply(d, B, b); if (d.status !== 'draft') event(d, `Edited by ${who}`); d.updated = Date.now(); save(); return send(res, 200, { doc: view(d, true) }); }
      if (!sub && req.method === 'DELETE') { if (d.status !== 'draft') return send(res, 409, { error: 'Only drafts can be deleted. Cancel (void) it instead, so your numbering stays complete.' });
        if (d.kind === 'invoice' && !bizRank(B) && d.counted === month() && usedN(B) > 0) B.used.n--; delete db.docs[d.id]; save(); return send(res, 200, { ok: true }); }
      if (sub === '/pdf' && req.method === 'GET') return fileOut(res, await pdfOf(req, d), `${KINDS[d.kind]} ${d.number}.pdf`, 'application/pdf', url.searchParams.has('view'));
      if (sub === '/send' && req.method === 'POST') { const b = await json(req), c = db.clients[d.client], to = clean(b.to || (c && c.email), 120).toLowerCase(), cc = (Array.isArray(b.cc) ? b.cc : String(b.cc || '').split(',')).map(x => clean(x, 120).toLowerCase()).filter(okEmail).slice(0, 5);
        if (status(d) === 'void') return send(res, 409, { error: 'This has been cancelled.' }); if (!d.client) return send(res, 400, { error: 'Choose a client first.' }); if (!d.lines.length) return send(res, 400, { error: 'Add at least one line.' });
        if (!b.markOnly && !okEmail(to)) return send(res, 400, { error: 'Add an e-mail address for this client, or use "Mark as sent" and share the link yourself.' });
        if (limited('send:' + B.id, 60, 36e5)) return send(res, 429, { error: 'You have sent a lot in the last hour. Please wait a little.' });
        const first = d.status === 'draft'; if (first) { d.status = 'sent'; d.sentOn = today(); } d.sentAt = d.sentAt || Date.now();
        if (b.markOnly) { event(d, `Marked as sent by ${who}`); save(); return send(res, 200, { doc: view(d, true), link: docLink(req, d), mailed: false }); }
        if (c && !c.email && b.saveEmail) c.email = to;
        const ok = await sendDoc(req, d, B, to, clean(b.message, 2000), cc, !first); event(d, `${first ? 'Sent' : 'Sent again'} to ${to}${cc.length ? ' (cc ' + cc.join(', ') + ')' : ''} by ${who}${ok || !RESEND ? '' : ' — the e-mail could not be delivered'}`); save();
        return send(res, 200, { doc: view(d, true), link: docLink(req, d), mailed: ok }); }
      if (sub === '/remind' && req.method === 'POST') { if (d.kind !== 'invoice' || !['sent', 'viewed', 'partial', 'overdue'].includes(status(d))) return send(res, 409, { error: 'Only unpaid invoices can be chased.' });
        const c = db.clients[d.client]; if (!c || !okEmail(c.email)) return send(res, 400, { error: 'This client has no e-mail address.' }); if (limited('remind:' + d.id, 3, 864e5)) return send(res, 429, { error: 'You have already sent 3 reminders today.' });
        const days = d.due ? C.daysBetween(today(), d.due) : 1; await remind(req, d, B, days > 0 ? 'before' : days === 0 ? 'due' : 'after', -days); save(); return send(res, 200, { doc: view(d, true) }); }
      if (sub === '/payments' && req.method === 'POST') { if (d.kind !== 'invoice') return send(res, 400, { error: 'Payments go on invoices.' }); if (d.status === 'void') return send(res, 409, { error: 'This invoice is cancelled.' });
        const b = await json(req), amount = Math.round(+b.amount || 0), date = C.okDate(b.date) ? b.date : today(); if (amount <= 0) return send(res, 400, { error: 'Enter the amount you received.' });
        const bal = tot(d).total - paidOf(d); if (amount > bal + 1) return send(res, 400, { error: `That is more than the ${C.fmt(bal, d.currency)} still owed.` });
        if (d.status === 'draft') { d.status = 'sent'; d.sentAt = Date.now(); d.sentOn = today(); }
        d.payments.push({ id: sid(), amount, date, method: ['bank', 'card', 'cash', 'cheque', 'paypal', 'other'].includes(b.method) ? b.method : 'bank', note: clean(b.note, 200), at: Date.now(), by: who });
        event(d, `Payment of ${C.fmt(amount, d.currency)} recorded by ${who}`); const c = db.clients[d.client];
        if (b.receipt && c && okEmail(c.email)) { await mail(c.email, `Receipt for invoice ${d.number}`, 'Thank you for your payment', `We have received ${C.fmt(amount, d.currency)} for invoice ${d.number}.${status(d) === 'paid' ? ' The invoice is now paid in full.' : ' Still to pay: ' + C.fmt(tot(d).total - paidOf(d), d.currency) + '.'}\n\nThank you!`, ['View the invoice', docLink(req, d)], mailOpts(B)); event(d, `Receipt e-mailed to ${c.email}`); }
        save(); return send(res, 200, { doc: view(d, true) }); }
      let pm = sub.match(/^\/payments\.(\w+)$/); if (pm && req.method === 'DELETE') { const n = d.payments.length; d.payments = d.payments.filter(x => x.id !== pm[1]); if (n === d.payments.length) return send(res, 404, { error: 'Payment not found.' }); event(d, `A payment was removed by ${who}`); save(); return send(res, 200, { doc: view(d, true) }); }
      if (sub === '/void' && req.method === 'POST') { if (d.status === 'draft') return send(res, 409, { error: 'Delete the draft instead.' }); if (paidOf(d) > 0) return send(res, 409, { error: 'Remove the payments first, or make a credit note.' }); d.status = 'void'; event(d, `Cancelled by ${who}`); save(); return send(res, 200, { doc: view(d, true) }); }
      if (sub === '/unvoid' && req.method === 'POST') { if (d.status !== 'void') return send(res, 409, { error: 'This is not cancelled.' }); d.status = 'sent'; event(d, `Restored by ${who}`); save(); return send(res, 200, { doc: view(d, true) }); }
      if (sub === '/duplicate' && req.method === 'POST') { const n = newDoc(B, d.kind, { client: d.client, lines: d.lines, discount: d.discount, notes: d.notes, terms: d.terms, currency: d.currency }, who); save(); return send(res, 200, { doc: view(n, true), user: pubUser(u) }); }
      if (sub === '/convert' && req.method === 'POST') { if (d.kind !== 'quote') return send(res, 400, { error: 'Only quotes can be turned into invoices.' }); if (d.invoice && db.docs[d.invoice]) return send(res, 409, { error: 'This quote has already been invoiced.', id: d.invoice });
        const b = await json(req), part = Math.max(0, Math.min(100, +b.deposit || 0));
        const lines = part && part < 100 ? [{ desc: `Deposit (${part}%) for quote ${d.number}`, qty: 1, price: (() => { const t = C.totals(d.lines, d.discount); return C.round((t.subtotal - t.discount) * part / 100); })(), vat: (d.lines[0] || {}).vat || 0 }] : d.lines;
        const n = newDoc(B, 'invoice', { client: d.client, lines, discount: part && part < 100 ? { type: 'pct', value: 0 } : d.discount, notes: d.notes, terms: d.terms, currency: d.currency, ref: d.ref || d.number }, who);
        d.invoice = n.id; d.status = 'invoiced'; event(d, `Turned into invoice ${n.number} by ${who}`); event(n, `Made from quote ${d.number}`); save(); return send(res, 200, { doc: view(n, true), user: pubUser(u) }); }
      if (sub === '/recur' && req.method === 'POST') { if (d.kind !== 'invoice') return send(res, 400, { error: 'Only invoices can repeat.' }); if (bizRank(B) < 1) return send(res, 402, { error: 'Recurring invoices come with Pro.', need: 'pro' }); const b = await json(req);
        const every = ['week', 'fortnight', 'month', 'quarter', 'year'].includes(b.every) ? b.every : 'month', start = C.okDate(b.start) ? b.start : C.next(d.date, every);
        if (start <= today() && !b.allowPast) return send(res, 400, { error: 'Choose a start date after today.' });
        const r = { id: sid(), biz: B.id, client: d.client, lines: d.lines.map(l => ({ ...l })), discount: d.discount, notes: d.notes, terms: d.terms, currency: d.currency, every, next: start, end: C.okDate(b.end) ? b.end : null, times: Math.max(0, Math.round(+b.times || 0)) || null,
          dueDays: d.due ? Math.max(0, C.daysBetween(d.date, d.due)) : B.terms, autoSend: b.autoSend !== false, active: true, count: 0, created: Date.now(), from: d.id };
        db.recur[r.id] = r; d.recur = r.id; event(d, `Set to repeat every ${every} from ${C.nice(start)}`); save(); return send(res, 200, { recur: r }); } }
    // recurring schedules
    if (M('GET', '/api/recurring')) return send(res, 200, { recurring: Object.values(db.recur).filter(r => r.biz === B.id).sort((a, b) => a.next.localeCompare(b.next)).map(r => ({ ...r, clientName: (db.clients[r.client] || {}).name || '—', total: C.totals(r.lines, r.discount).total })) });
    m = p.match(/^\/api\/recurring\/(\w+)$/); if (m) { const r = mine('recur', m[1]); if (!r) return send(res, 404, { error: 'Not found.' });
      if (req.method === 'PUT') { const b = await json(req, 1e6); if (b.every && ['week', 'fortnight', 'month', 'quarter', 'year'].includes(b.every)) r.every = b.every; if (b.next !== undefined && C.okDate(b.next)) r.next = b.next;
        if (b.end !== undefined) r.end = C.okDate(b.end) ? b.end : null; if (b.active !== undefined) r.active = !!b.active && bizRank(B) >= 1; if (b.autoSend !== undefined) r.autoSend = !!b.autoSend; if (b.lines) r.lines = cleanLines(b.lines, B);
        if (b.dueDays !== undefined) r.dueDays = Math.max(0, Math.min(365, Math.round(+b.dueDays || 0))); save(); return send(res, 200, { recur: r }); }
      if (req.method === 'DELETE') { delete db.recur[r.id]; for (const d of Object.values(db.docs)) if (d.recur === r.id) d.recur = null; save(); return send(res, 200, { ok: true }); } }
    // expenses
    if (M('GET', '/api/expenses')) return send(res, 200, { expenses: Object.values(db.expenses).filter(e => e.biz === B.id).sort((a, b) => b.date.localeCompare(a.date)) });
    const cleanExp = (e, b) => { if (b.date !== undefined && C.okDate(b.date)) e.date = b.date; for (const k of ['supplier', 'category', 'note']) if (b[k] !== undefined) e[k] = clean(b[k], 120);
      if (b.amount !== undefined) e.amount = Math.max(0, Math.round(+b.amount || 0)); if (b.vat !== undefined) e.vat = Math.max(0, Math.min(e.amount, Math.round(+b.vat || 0))); if (b.currency !== undefined && CURRENCIES.includes(b.currency)) e.currency = b.currency;
      if (b.receipt !== undefined) e.receipt = b.receipt && /^data:image\/(png|jpeg|webp);base64,[\w+/=]+$/.test(b.receipt) && b.receipt.length < 1.4e6 ? b.receipt : null; };
    if (M('POST', '/api/expenses')) { const b = await json(req, 1.6e6), e = { id: sid(), biz: B.id, date: today(), supplier: '', category: 'Other', note: '', amount: 0, vat: 0, currency: B.currency, receipt: null, created: Date.now(), by: who }; cleanExp(e, b);
      if (!e.amount) return send(res, 400, { error: 'Enter how much you spent.' }); db.expenses[e.id] = e; save(); return send(res, 200, { expense: e }); }
    m = p.match(/^\/api\/expenses\/(\w+)$/); if (m) { const e = mine('expenses', m[1]); if (!e) return send(res, 404, { error: 'Not found.' });
      if (req.method === 'PUT') { cleanExp(e, await json(req, 1.6e6)); save(); return send(res, 200, { expense: e }); } if (req.method === 'DELETE') { delete db.expenses[e.id]; save(); return send(res, 200, { ok: true }); } }
    // reports and exports
    if (M('GET', '/api/reports')) { const from = C.okDate(url.searchParams.get('from')) ? url.searchParams.get('from') : today().slice(0, 4) + '-01-01', to = C.okDate(url.searchParams.get('to')) ? url.searchParams.get('to') : today();
      return send(res, 200, { from, to, basis: url.searchParams.get('basis') === 'cash' ? 'cash' : 'accrual', report: report(B, from, to, url.searchParams.get('basis')) }); }
    m = p.match(/^\/api\/export\/(invoices|payments|clients|expenses|quotes)\.csv$/);
    if (m && req.method === 'GET') { const k = m[1], from = url.searchParams.get('from') || '0000', to = url.searchParams.get('to') || '9999', inR = x => x >= from && x <= to; let rows;
      if (k === 'invoices' || k === 'quotes') { rows = [['Number', 'Type', 'Status', 'Client', 'Date', 'Due', 'Currency', 'Net', 'VAT', 'Total', 'Paid', 'Balance', 'Reference']];
        for (const d of Object.values(db.docs).filter(d => d.biz === B.id && (k === 'quotes' ? d.kind === 'quote' : d.kind !== 'quote') && inR(d.date)).sort((a, b) => a.date.localeCompare(b.date))) { const t = tot(d), pd = paidOf(d);
          rows.push([d.number, KINDS[d.kind], status(d), (db.clients[d.client] || {}).name || '', d.date, d.due || '', d.currency, ((t.subtotal - t.discount) / 100).toFixed(2), (t.vatTotal / 100).toFixed(2), (t.total / 100).toFixed(2), (pd / 100).toFixed(2), (d.kind === 'invoice' ? Math.max(0, t.total - pd) / 100 : 0).toFixed(2), d.ref || '']); } }
      if (k === 'payments') { rows = [['Date', 'Invoice', 'Client', 'Method', 'Currency', 'Amount', 'Note']]; for (const d of Object.values(db.docs).filter(d => d.biz === B.id)) for (const x of d.payments || []) if (inR(x.date)) rows.push([x.date, d.number, (db.clients[d.client] || {}).name || '', x.method, d.currency, (x.amount / 100).toFixed(2), x.note || '']);
        rows = [rows[0], ...rows.slice(1).sort((a, b) => a[0].localeCompare(b[0]))]; }
      if (k === 'clients') { rows = [['Name', 'Contact', 'Email', 'Phone', 'Address', 'VAT number', 'Notes']]; for (const c of Object.values(db.clients).filter(c => c.biz === B.id)) rows.push([c.name, c.contact, c.email, c.phone, c.address, c.vatNo, c.notes]); }
      if (k === 'expenses') { rows = [['Date', 'Supplier', 'Category', 'Currency', 'Amount', 'VAT', 'Note']]; for (const e of Object.values(db.expenses).filter(e => e.biz === B.id && inR(e.date)).sort((a, b) => a.date.localeCompare(b.date))) rows.push([e.date, e.supplier, e.category, e.currency, (e.amount / 100).toFixed(2), (e.vat / 100).toFixed(2), e.note]); }
      return fileOut(res, Buffer.from('\ufeff' + csv(rows)), `billsmith-${k}.csv`, 'text/csv; charset=utf-8'); }
    // Billsmith plans
    if (M('POST', '/api/billing/checkout')) { if (!owner) return send(res, 403, { error: 'Only the owner can change the plan.' }); if (!STRIPE) return send(res, 503, { error: 'Payments are not switched on yet.' }); const b = await json(req), plan = PLANS[b.plan]; if (!plan) return send(res, 400, { error: 'Choose a plan.' });
      if (planOf(u) === b.plan) return send(res, 409, { error: `You are already on ${plan.name}.` });
      const s = await stripe('checkout/sessions', { mode: 'subscription', 'line_items[0][price_data][currency]': 'gbp', 'line_items[0][price_data][unit_amount]': plan.price, 'line_items[0][price_data][recurring][interval]': 'month', 'line_items[0][price_data][product_data][name]': `Billsmith ${plan.name}`, 'line_items[0][quantity]': 1,
        success_url: base(req) + '/app/billing?session={CHECKOUT_SESSION_ID}', cancel_url: base(req) + '/app/billing', customer_email: u.email, 'metadata[user]': u.email, 'metadata[plan]': b.plan, 'subscription_data[metadata][user]': u.email });
      return send(res, 200, { url: s.url }); }
    if (M('POST', '/api/billing/confirm')) { const b = await json(req); if (!/^cs_\w+$/.test(b.session || '')) return send(res, 400, { error: 'Bad session.' }); const s = await stripe('checkout/sessions/' + encodeURIComponent(b.session));
      if ((s.metadata || {}).user !== u.email || !PLANS[(s.metadata || {}).plan]) return send(res, 400, { error: 'This payment is not for your account.' }); if (s.status !== 'complete' && s.payment_status !== 'paid') return send(res, 400, { error: 'The payment has not gone through yet.' });
      const old = u.subId; u.plan = s.metadata.plan; u.subId = s.subscription || u.subId; u.paidUntil = Date.now() + 32 * 864e5; delete u.cancelAt;
      if (old && old !== u.subId && STRIPE) try { await stripe('subscriptions/' + old, null, STRIPE, 'DELETE'); } catch (_) {} save(); return send(res, 200, { user: pubUser(u) }); }
    if (M('POST', '/api/billing/cancel')) { if (!owner || !u.subId) return send(res, 400, { error: 'There is no plan to cancel.' }); const s = await stripe('subscriptions/' + u.subId, { cancel_at_period_end: 'true' });
      u.cancelAt = Date.now(); if (s.current_period_end) u.paidUntil = s.current_period_end * 1000; save(); return send(res, 200, { user: pubUser(u) }); }
    if (M('POST', '/api/billing/resume')) { if (!owner || !u.subId || !u.cancelAt) return send(res, 400, { error: 'Nothing to resume.' }); await stripe('subscriptions/' + u.subId, { cancel_at_period_end: 'false' }); delete u.cancelAt; save(); return send(res, 200, { user: pubUser(u) }); }
    // admin
    if (M('GET', '/api/admin')) { if (!ADMINS.includes(u.email)) return send(res, 403, { error: 'Not allowed.' }); const us = Object.values(db.users);
      return send(res, 200, { users: us.length, pro: us.filter(x => planOf(x) === 'pro').length, business: us.filter(x => planOf(x) === 'business').length, invoices: Object.values(db.docs).filter(d => d.kind === 'invoice').length, quotes: Object.values(db.docs).filter(d => d.kind === 'quote').length,
        recent: us.sort((a, b) => b.created - a.created).slice(0, 20).map(x => ({ email: x.email, name: x.name, plan: planOf(x), created: x.created })) }); }
    // test helpers
    if (TEST && M('POST', '/api/test/sweep')) { const b = await json(req); TODAY = C.okDate(b.today) ? b.today : null; const out = await sweep(req); return send(res, 200, out); }
    if (TEST && M('POST', '/api/test/clock')) { const b = await json(req); TODAY = C.okDate(b.today) ? b.today : null; return send(res, 200, { today: today() }); }
    if (TEST && M('GET', '/api/test/outbox')) return send(res, 200, { outbox });
    if (TEST && M('POST', '/api/test/plan')) { const b = await json(req); u.plan = b.plan || 'free'; u.paidUntil = b.plan === 'free' ? 0 : Date.now() + 30 * 864e5; save(); return send(res, 200, { user: pubUser(u) }); }
    return send(res, 404, { error: 'Not found.' });
  } catch (e) { if (e.code === 413) return send(res, 413, { error: 'That is too big.' }); if (typeof e.code === 'number' && e.code >= 400) return send(res, e.code, { error: e.message, ...(e.extra || {}) }); console.error(req.method, req.url, e); return send(res, 500, { error: 'Something went wrong. Please try again.' }); }
}).listen(PORT, () => console.log('Billsmith on :' + PORT));
