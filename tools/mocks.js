// Fake Resend, Stripe, MiniMax and Google for tests: node tools/mocks.js PORT
const http = require('http'), port = +process.argv[2] || 4801; const mails = [], sessions = {}, keys = [];
http.createServer((req, res) => { let b = ''; req.on('data', c => b += c); req.on('end', () => { const j = (o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); }, u = req.url.split('?')[0], key = (req.headers.authorization || '').slice(7);
  if (u === '/emails') { const x = JSON.parse(b); mails.push({ to: x.to[0], cc: x.cc, from: x.from, subject: x.subject, att: (x.attachments || []).map(a => a.filename), reply: x.reply_to, html: x.html }); return j({ id: 'm' + mails.length }); }
  if (u === '/mails') return j(mails);
  if (u === '/keys') return j(keys);
  if (u === '/chat/completions') return j({ choices: [{ message: { content: '<think>ok</think>{"lines":[{"desc":"Logo design","qty":1,"unit":"","price":120,"vat":20},{"desc":"Design work","qty":3,"unit":"hr","price":45.5,"vat":20}]}' } }] });
  if (u === '/v1/balance') return key.includes('bad') ? j({ error: { message: 'Invalid API Key provided' } }, 401) : j({ available: [] });
  if (u === '/v1/checkout/sessions' && req.method === 'POST') { const f = new URLSearchParams(b), id = 'cs_test' + Object.keys(sessions).length; keys.push(key);
    sessions[id] = { id, key, mode: f.get('mode'), amount_total: +f.get('line_items[0][price_data][unit_amount]'), currency: f.get('line_items[0][price_data][currency]'), metadata: { invoice: f.get('metadata[invoice]'), user: f.get('metadata[user]'), plan: f.get('metadata[plan]') }, payment_status: 'paid', status: 'complete', subscription: f.get('mode') === 'subscription' ? 'sub_' + id : null, success: f.get('success_url') };
    return j({ id, url: 'https://checkout.stripe.test/' + id }); }
  if (u.startsWith('/v1/checkout/sessions/')) { const s = sessions[decodeURIComponent(u.split('/').pop())]; if (!s || s.key !== key) return j({ error: { message: 'No such session' } }, 404); return j(s); }
  if (u.startsWith('/v1/subscriptions/')) return j({ id: u.split('/').pop(), status: req.method === 'DELETE' ? 'canceled' : 'active', current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 });
  if (u === '/g/auth') { res.writeHead(200); return res.end('google'); }
  if (u === '/g/token') { const f = new URLSearchParams(b); return f.get('code') === 'good' ? j({ access_token: 'at1' }) : j({ error: 'invalid_grant' }, 400); }
  if (u === '/g/userinfo') return j({ email: 'Gina@Gmail.com', email_verified: true, name: 'Gina Google' });
  res.writeHead(404); res.end('{}'); }); }).listen(port, () => console.log('mocks on', port));
