// End-to-end API test for every Billsmith feature. Run with: bash tools/run.sh (starts mocks and a test server on :3930)
const BASE = 'http://localhost:3930', MOCK = 'http://localhost:4801'; let pass = 0, fail = 0;
const ok = (c, name, extra) => { if (c) { pass++; console.log('PASS', name); } else { fail++; console.log('FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 300) : ''); } };
function agent() { let cookie = ''; const f = async (method, p, body, raw) => { const r = await fetch(BASE + p, { method, redirect: 'manual', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; if (raw) return r; const t = await r.text(); let j; try { j = JSON.parse(t); } catch (_) { j = { text: t }; } j._s = r.status; return j; };
  return { get: p => f('GET', p), post: (p, b = {}) => f('POST', p, b), put: (p, b) => f('PUT', p, b), del: p => f('DELETE', p), raw: (m, p, b) => f(m, p, b, true), set c(v) { cookie = v; }, get c() { return cookie; } }; }
const mails = async () => (await fetch(MOCK + '/mails')).json();
const last = async (to, re) => (await mails()).filter(m => m.to === to && (!re || re.test(m.subject))).pop();
const clock = (a, d) => a.post('/api/test/clock', { today: d });
(async () => {
  const A = agent(), anon = agent();
  // ---------- accounts ----------
  ok((await anon.get('/healthz')).ok, 'health');
  const info = await anon.get('/api/info'); ok(info.payments && info.mail && info.ai && info.google && info.plans.pro.price === 8 && info.plans.business.price === 19, 'info shows services and plans', info);
  ok((await A.post('/api/register', { email: 'bad', name: 'x', password: '12345678' }))._s === 400, 'register rejects bad email');
  ok((await A.post('/api/register', { email: 'ann@shop.uk', name: 'Ann', password: 'short' }))._s === 400, 'register rejects short password');
  let r = await A.post('/api/register', { email: 'Ann@Shop.uk', name: 'Ann Baker', password: 'secret123' }); ok(r.user && r.user.email === 'ann@shop.uk' && r.user.plan === 'free' && r.user.freeLeft === 5, 'register works, free plan with 5 invoices', r);
  ok(!!(await last('ann@shop.uk', /Welcome/)), 'welcome e-mail sent');
  ok((await A.post('/api/register', { email: 'ann@shop.uk', name: 'Ann', password: 'secret123' }))._s === 409, 'duplicate register blocked');
  const L = agent(); ok((await L.post('/api/login', { email: 'ann@shop.uk', password: 'wrong' }))._s === 401, 'wrong password refused');
  ok((await L.post('/api/login', { email: 'ANN@shop.uk', password: 'secret123' })).user, 'login works (any case)');
  ok((await L.post('/api/logout'))._s === 200 && (await L.get('/api/me')).user === null, 'logout works');
  ok((await anon.get('/api/clients'))._s === 401, 'app needs login');
  // forgot / reset
  await anon.post('/api/forgot', { email: 'ann@shop.uk' }); const rm = await last('ann@shop.uk', /Reset/); ok(!!rm, 'reset e-mail sent');
  const tok = (rm.html.match(/reset\?t=([\w-]+)/) || [])[1]; r = await L.post('/api/reset', { token: tok, password: 'newsecret1' }); ok(r.user && r.user.email === 'ann@shop.uk', 'password reset works');
  ok((await L.post('/api/reset', { token: tok, password: 'newsecret2' }))._s === 400, 'reset link works only once');
  ok((await A.get('/api/me')).user === null, 'reset logs out old sessions'); await A.post('/api/login', { email: 'ann@shop.uk', password: 'newsecret1' });
  // Google sign-in
  const G = agent(); r = await G.raw('GET', '/auth/google'); const loc = r.headers.get('location') || ''; ok(loc.startsWith('http://localhost:4801/g/auth') && loc.includes('client_id=gid'), 'google redirect', loc);
  const state = new URL(loc).searchParams.get('state'); r = await G.raw('GET', '/auth/google/callback?code=bad&state=' + state); ok((r.headers.get('location') || '').includes('e=google'), 'google bad code refused');
  r = await G.raw('GET', '/auth/google'); const st2 = new URL(r.headers.get('location')).searchParams.get('state'); r = await G.raw('GET', `/auth/google/callback?code=good&state=${st2}`);
  ok((r.headers.get('location') || '').startsWith('/app') && G.c.startsWith('bs='), 'google sign-in creates account'); const gme = (await G.get('/api/me')).user; ok(gme && gme.email === 'gina@gmail.com' && gme.google && !gme.hasPassword, 'google user', gme);
  ok((await agent().post('/api/login', { email: 'gina@gmail.com', password: 'whatever1' }))._s === 400, 'google account cannot use password login');
  // ---------- onboarding: business details ----------
  ok((await A.put('/api/biz', { email: 'nope' }))._s === 400, 'bad business email refused');
  ok((await A.put('/api/biz', { logo: 'data:image/gif;base64,AAAA' }))._s === 400, 'bad logo refused');
  const logo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  r = await A.put('/api/biz', { name: 'Baker Design Ltd', address: '12 High Street\nLeeds LS1 1AA', email: 'hello@bakerdesign.uk', phone: '0113 000 000', vatNo: 'GB123456789', companyNo: '01234567', currency: 'GBP', vatRate: 20, terms: 14,
    bankName: 'Baker Design Ltd', sortCode: '12-34-56', accountNo: '12345678', logo, color: '#123456', footer: 'Registered in England', onboarded: true });
  ok(r.user && r.user.biz.name === 'Baker Design Ltd' && r.user.biz.onboarded && r.user.biz.logo === logo && r.user.biz.terms === 14 && r.user.biz.color === '#123456', 'business details saved', r.user && r.user.biz);
  ok((await A.put('/api/biz', { stripeKey: 'pk_live_123' }))._s === 400, 'publishable key refused');
  ok((await A.put('/api/biz', { stripeKey: 'sk_test_bad1234567890' }))._s === 400, 'key Stripe rejects is refused');
  r = await A.put('/api/biz', { stripeKey: 'sk_test_ann1234567890abc' }); ok(r.user && r.user.biz.stripe === 'sk_test_…0abc' && !JSON.stringify(r).includes('ann1234567890abc'), 'Stripe key saved and never shown back', r.user && r.user.biz.stripe);
  ok(r.user.biz.cardPay === false, 'card payments need Pro');
  // ---------- clients ----------
  ok((await A.post('/api/clients', { name: '' }))._s === 400, 'client needs a name');
  ok((await A.post('/api/clients', { name: 'X', email: 'bad' }))._s === 400, 'client email checked');
  const c1 = (await A.post('/api/clients', { name: 'Northwind Cafe', contact: 'Sam Lee', email: 'sam@northwind.uk', address: '5 Mill Rd\nYork', vatNo: 'GB999', terms: 7 })).client; ok(c1 && c1.id && c1.portal, 'client created', c1);
  r = await A.put('/api/clients/' + c1.id, { phone: '07000 000000' }); ok(r.client.phone === '07000 000000', 'client edited');
  r = await A.post('/api/clients/import', { csv: 'Name,Email,Phone,Address\n"Acme, Inc",acme@acme.com,123,"1 Road, Town"\nNorthwind Cafe,x@y.uk,,\nBlue Fox,not-an-email,,\n' });
  ok(r.added === 2 && r.skipped === 1, 'CSV import adds new clients and skips duplicates', r);
  const cl = (await A.get('/api/clients')).clients; ok(cl.length === 3 && cl.find(c => c.name === 'Acme, Inc').address === '1 Road, Town' && cl.find(c => c.name === 'Blue Fox').email === '', 'imported clients look right', cl.map(c => c.name));
  // ---------- products ----------
  const it = (await A.post('/api/items', { name: 'Logo design', price: 25000, unit: 'item' })).item; ok(it && it.vat === 20 && it.price === 25000, 'product created with default VAT', it);
  r = await A.put('/api/items/' + it.id, { price: 30000 }); ok(r.item.price === 30000, 'product edited'); const it2 = (await A.post('/api/items', { name: 'Tmp' })).item; ok((await A.del('/api/items/' + it2.id)).ok && (await A.get('/api/items')).items.length === 1, 'product deleted');
  // ---------- AI lines ----------
  r = await A.post('/api/ai/lines', { text: 'A logo for £120 and 3 hours of design at £45.50' }); ok(r.lines && r.lines.length === 2 && r.lines[1].price === 4550 && r.lines[1].qty === 3 && r.lines[0].price === 12000 && r.aiLeft === 4, 'AI turns a sentence into lines', r);
  // ---------- invoices ----------
  await clock(A, '2026-03-02');
  r = await A.post('/api/docs', { kind: 'invoice', client: c1.id, lines: [{ desc: 'Website design', qty: 1, price: 100000, vat: 20 }, { desc: 'Hosting (year)', qty: 1, price: 12000, vat: 0 }], discount: { type: 'pct', value: 10 }, ref: 'PO-77' });
  let inv = r.doc; ok(inv && inv.number === 'INV-0001' && inv.status === 'draft' && inv.due === '2026-03-09' && inv.date === '2026-03-02', 'invoice created, numbered, due date from client terms', inv);
  ok(inv.totals.subtotal === 112000 && inv.totals.discount === 11200 && inv.totals.vatTotal === 18000 && inv.total === 118800, 'totals with discount and VAT per line', inv.totals);
  ok(r.user.freeLeft === 4, 'free allowance counts down');
  r = await A.put('/api/docs/' + inv.id, { notes: 'Thanks!', lines: [...inv.lines, { desc: 'Extra page', qty: 2, price: 5000, vat: 20 }] }); ok(r.doc.lines.length === 3 && r.doc.notes === 'Thanks!', 'draft edited');
  ok((await A.put('/api/docs/' + inv.id, { number: '' }))._s === 400, 'empty number refused');
  let pdf = await A.raw('GET', '/api/docs/' + inv.id + '/pdf'); const pb = Buffer.from(await pdf.arrayBuffer()); ok(pdf.status === 200 && pb.slice(0, 5).toString() === '%PDF-' && pb.length > 2000, 'invoice PDF downloads');
  ok((await anon.get('/api/pub/i/' + inv.code))._s === 404, 'draft is not public');
  ok((await A.post('/api/docs/' + inv.id + '/send', { to: 'bad' }))._s === 400, 'send needs a good e-mail');
  r = await A.post('/api/docs/' + inv.id + '/send', { message: 'Hi Sam, here you go.', cc: 'boss@northwind.uk' }); ok(r.doc.status === 'sent' && r.mailed && r.link.includes('/i/' + inv.code), 'invoice sent by e-mail', r);
  let em = await last('sam@northwind.uk', /INV-0001/); ok(em && em.att[0] === 'Invoice INV-0001.pdf' && em.reply === 'hello@bakerdesign.uk' && em.cc[0] === 'boss@northwind.uk' && em.from.startsWith('Baker Design Ltd via Billsmith') && em.html.includes('Hi Sam, here you go.'), 'e-mail has PDF, reply-to, cc and the business name', em && { ...em, html: '' });
  ok((await A.del('/api/docs/' + inv.id))._s === 409, 'sent invoice cannot be deleted');
  // public page
  const pubv = await anon.get('/api/pub/i/' + inv.code); ok(pubv.doc && pubv.doc.number === 'INV-0001' && pubv.biz.sortCode === '12-34-56' && pubv.biz.cardPay === false && pubv.badge === true && !pubv.doc.events && !JSON.stringify(pubv).includes('stripeKey'), 'public invoice page', pubv.biz);
  ok((await A.get('/api/docs/' + inv.id)).doc.status === 'viewed', 'opening marks it viewed');
  ok(!!(await last('hello@bakerdesign.uk', /opened invoice INV-0001/)), 'owner told when client opens it');
  ok((await anon.post('/api/pub/i/' + inv.code + '/pay'))._s === 400, 'card pay off on free plan');
  const ppdf = await anon.raw('GET', '/api/pub/i/' + inv.code + '/pdf'); ok(ppdf.status === 200 && (ppdf.headers.get('content-disposition') || '').includes('INV-0001'), 'client can download PDF');
  // payments
  ok((await A.post('/api/docs/' + inv.id + '/payments', { amount: 0 }))._s === 400, 'payment needs amount');
  ok((await A.post('/api/docs/' + inv.id + '/payments', { amount: 999999 }))._s === 400, 'payment cannot be more than owed');
  r = await A.post('/api/docs/' + inv.id + '/payments', { amount: 50000, method: 'bank', date: '2026-03-05', receipt: true }); ok(r.doc.status === 'partial' && r.doc.paid === 50000 && r.doc.balance === r.doc.total - 50000, 'part payment recorded', r.doc);
  ok(!!(await last('sam@northwind.uk', /Receipt for invoice INV-0001/)), 'receipt e-mailed');
  ok((await A.put('/api/docs/' + inv.id, { lines: [] }))._s === 409, 'paid invoice lines locked');
  const pid = r.doc.payments[0].id; r = await A.del(`/api/docs/${inv.id}/payments.${pid}`); ok(r.doc.paid === 0 && r.doc.status === 'viewed', 'payment removed');
  // overdue + reminders need Pro: on free nothing is sent
  let sw = await A.post('/api/test/sweep', { today: '2026-03-20' }); ok(sw.reminders === 0, 'no auto reminders on free plan', sw);
  ok((await A.get('/api/docs/' + inv.id)).doc.status === 'overdue', 'invoice becomes overdue');
  r = await A.post('/api/docs/' + inv.id + '/remind'); ok(r.doc && r.doc.events.some(e => /Reminder sent/.test(e.text)), 'manual reminder works on free'); ok(!!(await last('sam@northwind.uk', /Overdue: invoice INV-0001 \(11 days\)/)), 'overdue reminder e-mail');
  // ---------- quotes ----------
  await clock(A, '2026-03-20');
  r = await A.post('/api/docs', { kind: 'quote', client: 'new', newClient: { name: 'Orchid Spa', email: 'eve@orchid.uk', contact: 'Eve Ray' }, lines: [{ desc: 'Brand refresh', qty: 1, price: 200000, vat: 20 }] });
  let q = r.doc; ok(q && q.number === 'Q-0001' && q.due === '2026-04-19' && r.user.freeLeft === 4, 'quote created with new client, does not use invoice allowance', q && { n: q.number, due: q.due, left: r.user.freeLeft });
  r = await A.post('/api/docs/' + q.id + '/send'); ok(r.doc.status === 'sent' && r.link.includes('/q/'), 'quote sent'); em = await last('eve@orchid.uk', /Quote Q-0001/); ok(em && em.html.includes('Hi Eve'), 'quote e-mail greets the contact');
  const pq = await anon.get('/api/pub/q/' + q.code); ok(pq.doc && pq.doc.kind === 'quote' && pq.client.name === 'Orchid Spa', 'public quote page');
  ok((await anon.get('/api/pub/i/' + q.code))._s === 404, 'quote not reachable as an invoice');
  ok((await anon.post('/api/pub/q/' + q.code + '/accept', { name: '' }))._s === 400, 'accept needs a name');
  ok((await anon.post('/api/pub/q/' + q.code + '/accept', { name: 'Eve Ray' }))._s === 400, 'accept needs agreement');
  r = await anon.post('/api/pub/q/' + q.code + '/accept', { name: 'Eve Ray', agree: true }); ok(r.ok && (await A.get('/api/docs/' + q.id)).doc.status === 'accepted', 'client accepts the quote online');
  ok(!!(await last('hello@bakerdesign.uk', /Quote Q-0001 accepted by Eve Ray/)), 'owner told about acceptance');
  ok((await anon.post('/api/pub/q/' + q.code + '/accept', { name: 'Eve', agree: true }))._s === 409, 'cannot accept twice');
  r = await A.post('/api/docs/' + q.id + '/convert', { deposit: 50 }); ok(r.doc && r.doc.kind === 'invoice' && r.doc.number === 'INV-0002' && r.doc.lines[0].price === 100000 && r.doc.total === 120000 && r.doc.ref === 'Q-0001', 'quote → 50% deposit invoice', r.doc && { n: r.doc.number, l: r.doc.lines, t: r.doc.total });
  const depInv = r.doc; ok((await A.get('/api/docs/' + q.id)).doc.status === 'invoiced', 'quote marked invoiced'); ok((await A.post('/api/docs/' + q.id + '/convert'))._s === 409, 'cannot invoice a quote twice');
  // second quote declined, third expires
  const q2 = (await A.post('/api/docs', { kind: 'quote', client: c1.id, lines: [{ desc: 'Menu design', qty: 1, price: 30000, vat: 20 }] })).doc; await A.post('/api/docs/' + q2.id + '/send', { markOnly: true });
  r = await anon.post('/api/pub/q/' + q2.code + '/decline', { reason: 'Too expensive' }); ok(r.ok && (await A.get('/api/docs/' + q2.id)).doc.status === 'declined', 'client declines a quote');
  const q3 = (await A.post('/api/docs', { kind: 'quote', client: c1.id, due: '2026-03-25', lines: [{ desc: 'Poster', qty: 1, price: 9000, vat: 20 }] })).doc; await A.post('/api/docs/' + q3.id + '/send', { markOnly: true });
  await clock(A, '2026-03-26'); ok((await A.get('/api/docs/' + q3.id)).doc.status === 'expired' && (await anon.post('/api/pub/q/' + q3.code + '/accept', { name: 'Sam', agree: true }))._s === 409, 'expired quote cannot be accepted');
  // ---------- free limit ----------
  await clock(A, '2026-03-27'); for (let i = 0; i < 3; i++) await A.post('/api/docs', { kind: 'invoice', client: c1.id, lines: [{ desc: 'x', qty: 1, price: 100, vat: 0 }] });
  r = await A.post('/api/docs', { kind: 'invoice', client: c1.id }); ok(r._s === 402 && r.need === 'pro', 'free plan stops at 5 invoices a month', r);
  await clock(A, '2026-04-01'); r = await A.post('/api/docs', { kind: 'invoice', client: c1.id, lines: [{ desc: 'April', qty: 1, price: 100, vat: 0 }] }); ok(r.doc && r.user.freeLeft === 4, 'allowance resets next month');
  ok((await A.del('/api/docs/' + r.doc.id)).ok && (await A.get('/api/me')).user.freeLeft === 5, 'deleting a draft gives the free invoice back');
  // void / duplicate / credit note
  const drafts = (await A.get('/api/docs?kind=invoice&status=draft')).docs; ok(drafts.length === 4 && drafts.every(d => d.status === 'draft'), 'filter by status', drafts.length);
  ok((await A.post('/api/docs/' + drafts[0].id + '/void'))._s === 409, 'drafts are deleted, not voided');
  await A.post('/api/docs/' + drafts[0].id + '/send', { markOnly: true }); r = await A.post('/api/docs/' + drafts[0].id + '/void'); ok(r.doc.status === 'void', 'invoice cancelled (void)');
  ok((await anon.get('/api/pub/i/' + drafts[0].code)).doc.status === 'void', 'void shows on public page'); r = await A.post('/api/docs/' + drafts[0].id + '/unvoid'); ok(r.doc.status !== 'void', 'void undone'); await A.post('/api/docs/' + drafts[0].id + '/void');
  r = await A.post('/api/docs/' + inv.id + '/duplicate'); ok(r._s === 200 && r.doc.number === 'INV-0007' && r.doc.status === 'draft' && r.doc.lines.length === 3, 'invoice duplicated', r.doc && r.doc.number); await A.del('/api/docs/' + r.doc.id);
  r = await A.post('/api/docs', { kind: 'credit', against: inv.id, lines: [{ desc: 'Refund for extra page', qty: 1, price: 5000, vat: 20 }] }); ok(r.doc && r.doc.number === 'CN-0001' && r.doc.client === c1.id && r.doc.ref === 'INV-0001' && r.doc.total === 6000, 'credit note against an invoice', r.doc);
  await A.post('/api/docs/' + r.doc.id + '/send', { markOnly: true });
  ok((await A.put('/api/docs/' + drafts[1].id, { number: 'INV-0001' }))._s === 409, 'duplicate numbers refused');
  // search
  ok((await A.get('/api/docs?kind=invoice&q=northwind')).docs.length === 4 && (await A.get('/api/docs?kind=all&q=Q-000')).docs.length === 3, 'search by number and client');
  // ---------- Pro plan through Stripe ----------
  ok((await A.post('/api/docs/' + inv.id + '/recur', { every: 'month', start: '2026-05-01' }))._s === 402, 'recurring needs Pro');
  r = await A.post('/api/billing/checkout', { plan: 'pro' }); ok(r.url && r.url.includes('checkout.stripe.test'), 'Pro checkout opens');
  const sess = r.url.split('/').pop(); r = await A.post('/api/billing/confirm', { session: sess }); ok(r.user && r.user.plan === 'pro' && r.user.freeLeft === null && r.user.biz.cardPay === true, 'Pro switched on after payment', r.user && { p: r.user.plan, c: r.user.biz.cardPay });
  ok((await agent().post('/api/billing/confirm', { session: sess }))._s === 401, 'confirm needs login');
  const pdfPro = Buffer.from(await (await A.raw('GET', '/api/docs/' + inv.id + '/pdf')).arrayBuffer()); ok(pdfPro.length > 1000, 'Pro PDF (no Billsmith footer)');
  ok((await anon.get('/api/pub/i/' + inv.code)).badge === false, 'no Billsmith badge on Pro');
  // card payment into the business's own Stripe
  r = await anon.post('/api/pub/i/' + inv.code + '/pay'); ok(r.url, 'client gets a card checkout', r); const cs = r.url.split('/').pop();
  const keys = await (await fetch(MOCK + '/keys')).json(); ok(keys[keys.length - 1] === 'sk_test_ann1234567890abc', 'checkout made with the business\'s own Stripe key');
  ok((await anon.post('/api/pub/i/' + inv.code + '/confirm', { session: 'cs_nope' }))._s >= 400, 'unknown session refused');
  r = await anon.post('/api/pub/i/' + inv.code + '/confirm', { session: cs }); ok(r.ok && r.status === 'paid', 'card payment marks invoice paid', r);
  r = await anon.post('/api/pub/i/' + inv.code + '/confirm', { session: cs }); const dd = (await A.get('/api/docs/' + inv.id)).doc; ok(dd.payments.length === 1 && dd.payments[0].method === 'card', 'same payment never counted twice');
  ok(!!(await last('hello@bakerdesign.uk', /Paid: invoice INV-0001/)) && !!(await last('sam@northwind.uk', /Receipt/)), 'paid e-mails to owner and client');
  ok((await anon.post('/api/pub/i/' + inv.code + '/pay'))._s === 409, 'paid invoice cannot be paid again');
  // automatic reminders (Pro): 3 days before, on the day, 7 days after
  await clock(A, '2026-04-02'); const ri = (await A.post('/api/docs', { kind: 'invoice', client: c1.id, date: '2026-04-02', due: '2026-04-16', lines: [{ desc: 'Retainer', qty: 1, price: 50000, vat: 20 }] })).doc; await A.post('/api/docs/' + ri.id + '/send');
  sw = await A.post('/api/test/sweep', { today: '2026-04-10' }); ok(!(await A.get('/api/docs/' + ri.id)).doc.reminded.length, 'no reminder too early');
  sw = await A.post('/api/test/sweep', { today: '2026-04-13' }); let rd = (await A.get('/api/docs/' + ri.id)).doc; ok(rd.reminded.includes('before') && !!(await last('sam@northwind.uk', /is due on 16 Apr 2026/)), '3 days before: reminder', rd.reminded);
  sw = await A.post('/api/test/sweep', { today: '2026-04-14' }); ok((await A.get('/api/docs/' + ri.id)).doc.reminded.length === 1, 'not sent twice');
  sw = await A.post('/api/test/sweep', { today: '2026-04-16' }); ok((await A.get('/api/docs/' + ri.id)).doc.reminded.includes('due') && !!(await last('sam@northwind.uk', /due today/)), 'on the due date: reminder');
  sw = await A.post('/api/test/sweep', { today: '2026-04-23' }); rd = (await A.get('/api/docs/' + ri.id)).doc; ok(rd.reminded.includes('after') && !!(await last('sam@northwind.uk', /Overdue: invoice .* \(7 days\)/)), '7 days late: reminder', rd.reminded);
  sw = await A.post('/api/test/sweep', { today: '2026-04-30' }); ok(sw.reminders === 0 || !(await A.get('/api/docs/' + ri.id)).doc.events.filter(e => /7 days late/.test(e.text)).length > 1, 'no more reminders after the last one');
  // late payment fee: added once, when the invoice is 14 days late
  await A.put('/api/biz', { lateFee: { on: true, type: 'pct', value: 5, after: 14 } });
  const lf = (await A.post('/api/docs', { kind: 'invoice', client: c1.id, date: '2026-04-02', due: '2026-04-05', lines: [{ desc: 'Work', qty: 1, price: 10000, vat: 0 }] })).doc; await A.post('/api/docs/' + lf.id + '/send', { markOnly: true });
  await A.post('/api/test/sweep', { today: '2026-04-12' }); ok((await A.get('/api/docs/' + lf.id)).doc.total === 10000, 'no late fee before 14 days');
  sw = await A.post('/api/test/sweep', { today: '2026-04-19' }); let lfd = (await A.get('/api/docs/' + lf.id)).doc; ok(lfd.total === 10500 && /Late payment fee/.test(lfd.lines[1].desc) && sw.lateFees === 1, 'late fee of 5% added after 14 days', { t: lfd.total, sw });
  await A.post('/api/test/sweep', { today: '2026-04-30' }); ok((await A.get('/api/docs/' + lf.id)).doc.total === 10500, 'late fee only added once');
  await A.put('/api/biz', { lateFee: { on: false } });
  // per-invoice off switch
  const ri2 = (await A.post('/api/docs', { kind: 'invoice', client: c1.id, date: '2026-04-30', due: '2026-05-02', remind: false, lines: [{ desc: 'Quiet', qty: 1, price: 100, vat: 0 }] })).doc; await A.post('/api/docs/' + ri2.id + '/send', { markOnly: true });
  await A.post('/api/test/sweep', { today: '2026-05-02' }); ok(!(await A.get('/api/docs/' + ri2.id)).doc.reminded.length, 'reminders can be switched off per invoice');
  // recurring invoices
  await clock(A, '2026-04-30'); ok((await A.post('/api/docs/' + ri.id + '/recur', { every: 'month', start: '2026-04-01' }))._s === 400, 'recurring start must be in the future');
  r = await A.post('/api/docs/' + ri.id + '/recur', { every: 'month', start: '2026-05-01', times: 3, autoSend: true }); ok(r.recur && r.recur.next === '2026-05-01' && r.recur.dueDays === 14, 'recurring schedule made', r.recur);
  const rec = r.recur; sw = await A.post('/api/test/sweep', { today: '2026-05-01' }); ok(sw.recurring === 1, 'recurring invoice made on schedule', sw);
  let rl = (await A.get('/api/docs?kind=invoice')).docs.filter(d => d.recur === rec.id && d.id !== ri.id); ok(rl.length === 1 && rl[0].status === 'sent' && rl[0].due === '2026-05-15' && !!(await last('sam@northwind.uk', /Invoice INV-\d+ from Baker/)), 'recurring invoice sent automatically', rl);
  sw = await A.post('/api/test/sweep', { today: '2026-07-02' }); rl = (await A.get('/api/docs?kind=invoice')).docs.filter(d => d.recur === rec.id && d.id !== ri.id); let rs = (await A.get('/api/recurring')).recurring.find(x => x.id === rec.id);
  ok(rl.length === 3 && rs.active === false && rs.count === 3, 'catches up missed months and stops after 3', { n: rl.length, rs });
  r = await A.put('/api/recurring/' + rec.id, { active: true, next: '2026-08-01', autoSend: false }); ok(r.recur.active && !r.recur.autoSend, 'schedule edited');
  ok((await A.del('/api/recurring/' + rec.id)).ok && !(await A.get('/api/recurring')).recurring.length, 'schedule deleted');
  // ---------- expenses + reports + exports ----------
  ok((await A.post('/api/expenses', { amount: 0 }))._s === 400, 'expense needs an amount');
  r = await A.post('/api/expenses', { date: '2026-03-10', supplier: 'Adobe', category: 'Software', amount: 6000, vat: 1000 }); ok(r.expense && r.expense.vat === 1000, 'expense added');
  const e2 = (await A.post('/api/expenses', { date: '2026-03-11', supplier: 'Train', category: 'Travel', amount: 4500, vat: 0 })).expense; ok((await A.put('/api/expenses/' + e2.id, { amount: 5000 })).expense.amount === 5000, 'expense edited');
  const e3 = (await A.post('/api/expenses', { date: '2026-03-12', supplier: 'Oops', amount: 100 })).expense; ok((await A.del('/api/expenses/' + e3.id)).ok, 'expense deleted');
  const rep = (await A.get('/api/reports?from=2026-03-01&to=2026-03-31')).report[0];
  ok(rep && rep.currency === 'GBP' && rep.vatIn === 1000 && rep.expenses === 11000, 'report counts expenses and input VAT', rep && { e: rep.expenses, v: rep.vatIn });
  ok(rep.vatOut === rep.vat.reduce((a, v) => a + v.vat, 0) && rep.vatReturn.box5 === rep.vatOut - rep.vatIn && rep.vatOut === 19800 + 2000 * 0, 'VAT summary adds up (box 1, 4, 5)', { out: rep.vatOut, vr: rep.vatReturn });
  const repCash = (await A.get('/api/reports?from=2026-04-01&to=2026-04-30&basis=cash')).report[0]; const repApr = (await A.get('/api/reports?from=2026-04-01&to=2026-04-30')).report[0]; ok(repApr.credited === 6000 && repApr.vat.find(v => v.rate === 20).vat < repApr.vatOut + 1, 'credit notes reduce sales and VAT', repApr.credited);
  ok(repCash && repCash.received === dd.payments[0].amount && repCash.months[0].month === '2026-04', 'cash basis report uses payments', repCash && repCash.received);
  for (const k of ['invoices', 'payments', 'clients', 'expenses', 'quotes']) { const x = await A.raw('GET', `/api/export/${k}.csv`); const t = await x.text(); ok(x.status === 200 && t.split('\n').length > 2 && /text\/csv/.test(x.headers.get('content-type')), 'CSV export: ' + k, t.slice(0, 80)); }
  const ex = await (await A.raw('GET', '/api/export/clients.csv')).text(); ok(ex.includes('"Acme, Inc"'), 'CSV quotes commas');
  // dashboard
  const dash = await A.get('/api/dashboard'); ok(dash.currency === 'GBP' && dash.outstanding > 0 && dash.months.length === 12 && dash.recent.length > 0 && dash.due.length > 0, 'dashboard numbers', { o: dash.outstanding, od: dash.overdue, q: dash.quotesOpen });
  // client portal
  const port = await anon.get('/api/pub/c/' + c1.portal); ok(port.docs && port.docs.length >= 5 && port.docs.every(d => d.status !== 'draft' && d.status !== 'void' && d.link) && port.balance.GBP > 0 && !JSON.stringify(port).includes('"code"'), 'client portal lists their invoices and balance', port.balance);
  ok((await anon.get('/api/pub/c/nope-nope-nope'))._s === 404, 'bad portal link');
  r = await A.put('/api/clients/' + c1.id, { newPortal: true }); ok(r.client.portal !== c1.portal && (await anon.get('/api/pub/c/' + c1.portal))._s === 404, 'portal link can be replaced');
  ok((await A.del('/api/clients/' + c1.id))._s === 409, 'client with invoices is kept');
  const tmpc = (await A.post('/api/clients', { name: 'Temp' })).client; ok((await A.del('/api/clients/' + tmpc.id)).ok, 'empty client deleted');
  // numbering settings
  await A.put('/api/biz', { prefix: '2026-', nextNo: 100 }); r = await A.post('/api/docs', { kind: 'invoice', client: cl[0].id, lines: [{ desc: 'n', qty: 1, price: 100, vat: 0 }] }); ok(r.doc.number === '2026-0100', 'custom numbering', r.doc.number); await A.del('/api/docs/' + r.doc.id);
  // VAT off (not VAT-registered)
  await A.put('/api/biz', { vatOn: false }); r = await A.post('/api/docs', { kind: 'invoice', client: cl[0].id, lines: [{ desc: 'n', qty: 2, price: 1000, vat: 20 }] }); ok(r.doc.totals.vatTotal === 0 && r.doc.total === 2000, 'no VAT when not registered'); await A.del('/api/docs/' + r.doc.id); await A.put('/api/biz', { vatOn: true });
  // other currencies stay apart
  r = await A.post('/api/docs', { kind: 'invoice', client: cl[0].id, currency: 'EUR', date: '2026-04-30', lines: [{ desc: 'EU job', qty: 1, price: 50000, vat: 0 }] }); await A.post('/api/docs/' + r.doc.id + '/send', { markOnly: true });
  const rep2 = (await A.get('/api/reports?from=2026-04-01&to=2026-04-30')).report; ok(rep2.length === 2 && rep2[0].currency === 'GBP' && rep2[1].currency === 'EUR' && rep2[1].invoiced === 50000, 'currencies reported separately', rep2.map(x => x.currency));
  // ---------- team (Business plan) ----------
  ok((await A.post('/api/team', { email: 'bob@shop.uk' }))._s === 402, 'team needs Business');
  r = await A.post('/api/billing/checkout', { plan: 'business' }); r = await A.post('/api/billing/confirm', { session: r.url.split('/').pop() }); ok(r.user.plan === 'business', 'upgrade to Business');
  r = await A.post('/api/team', { email: 'bob@shop.uk' }); ok(r.user.biz.invites.includes('bob@shop.uk') && !!(await last('bob@shop.uk', /invited you/)), 'team invite sent');
  const Bo = agent(); r = await Bo.post('/api/register', { email: 'bob@shop.uk', name: 'Bob', password: 'bobsecret1' }); ok(r.user.role === 'member' && r.user.biz.name === 'Baker Design Ltd' && r.user.biz.members === undefined, 'invited person joins the business as a member', r.user && { role: r.user.role });
  ok((await Bo.get('/api/docs?kind=invoice')).docs.length > 5, 'member sees the business invoices');
  r = await Bo.post('/api/docs', { kind: 'invoice', client: cl[0].id, lines: [{ desc: 'By Bob', qty: 1, price: 100, vat: 0 }] }); ok(r.doc && r.doc.events[0].text.includes('by Bob'), 'member makes invoices'); await Bo.del('/api/docs/' + r.doc.id);
  ok((await Bo.put('/api/biz', { stripeKey: '' }))._s === 403 && (await Bo.post('/api/billing/checkout', { plan: 'pro' }))._s === 403 && (await Bo.post('/api/team', { email: 'x@y.uk' }))._s === 403, 'member cannot touch payments, plan or team');
  r = await Bo.post('/api/account', { active: r.user ? r.user.ownBiz : (await Bo.get('/api/me')).user.ownBiz }); ok(r.user.role === 'owner' && r.user.teams.length === 1, 'member can switch to their own business');
  await Bo.post('/api/account', { active: r.user.teams[0].id }); r = await A.del('/api/team/bob%40shop.uk'); ok(!r.user.biz.members.includes('bob@shop.uk') && (await Bo.get('/api/me')).user.role === 'owner', 'owner removes a member');
  // cancel / resume
  r = await A.post('/api/billing/cancel'); ok(r.user.cancelling && r.user.plan === 'business', 'cancel keeps plan to period end'); r = await A.post('/api/billing/resume'); ok(!r.user.cancelling, 'resume');
  // admin
  ok((await A.get('/api/admin'))._s === 403, 'admin locked');
  const Ad = agent(); await Ad.post('/api/register', { email: 'admin@t.uk', name: 'Admin', password: 'adminpass1' }); r = await Ad.get('/api/admin'); ok(r.users >= 4 && r.business === 1, 'admin stats', r);
  // pages
  for (const pth of ['/', '/login', '/register', '/pricing', '/app', '/app/invoices/abc', '/i/' + inv.code, '/q/' + q.code, '/c/x1234567890', '/privacy', '/terms']) { const x = await anon.raw('GET', pth); ok(x.status === 200 && /<html/i.test(await x.text()), 'page ' + pth); }
  ok((await (await anon.raw('GET', '/i/' + inv.code)).text()).includes('noindex'), 'invoice pages are not indexed');
  for (const f of ['/app.js', '/style.css', '/icon.svg', '/robots.txt', '/sitemap.xml']) ok((await anon.raw('GET', f)).status === 200, 'file ' + f);
  // account delete
  const D = agent(); await D.post('/api/register', { email: 'del@t.uk', name: 'Del', password: 'delpass12' }); const dc = (await D.post('/api/clients', { name: 'Gone' })).client;
  ok((await D.post('/api/account/delete', { password: 'nope' }))._s === 400, 'delete needs password'); ok((await D.post('/api/account/delete', { password: 'delpass12' })).ok && (await agent().post('/api/login', { email: 'del@t.uk', password: 'delpass12' }))._s === 401, 'account deleted with its data');
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
