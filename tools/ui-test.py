# Browser test of every Billsmith screen (desktop + phone): bash tools/run.sh tools/ui-test.py
import json, time, urllib.request, urllib.parse, re
from playwright.sync_api import sync_playwright
U = 'http://localhost:3930'; MK = 'http://localhost:4801'; F = []
def ok(c, m):
    print(('PASS ' if c else 'FAIL ') + m)
    if not c: F.append(m)
def get(p): return json.load(urllib.request.urlopen(MK + p))
def post(pg, p, b): return pg.evaluate("([p,b])=>fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json())", [p, b])
errs = []
def page(b, w, h, mobile=False):
    ctx = b.new_context(viewport={'width': w, 'height': h}, is_mobile=mobile, has_touch=mobile, accept_downloads=True); pg = ctx.new_page()
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'fonts' not in m.text and 'Failed to load resource' not in m.text else None)
    pg.route('**/*', lambda r: r.abort() if any(x in r.request.url for x in ['fonts.g', 'checkout.stripe.test', 'wa.me', 'google.com']) else r.continue_())
    return pg
def noscroll(pg, w, name): ok(pg.evaluate('document.documentElement.scrollWidth') <= w + 1, f'{name} {w}px: no sideways scroll')
def wait_toast(pg, text):
    pg.wait_for_function("t=>document.querySelector('#toast').textContent.includes(t)", arg=text, timeout=8000)
with sync_playwright() as pw:
    b = pw.chromium.launch(executable_path='/usr/bin/google-chrome')
    pg = page(b, 1280, 900)
    # ---- home, pricing, features, legal ----
    pg.goto(U + '/'); pg.wait_for_selector('.hero h1'); ok('chasing' in pg.inner_text('h1') and pg.locator('#job').count() == 1, 'home: hero and live demo'); pg.locator('#try').scroll_into_view_if_needed(); time.sleep(3.5)
    ok(pg.locator('#sheet tbody tr').count() >= 5 and '£1,920.00' in pg.inner_text('#sheet'), 'demo types an example and builds the invoice: ' + pg.inner_text('#sheet')[-60:].replace('\n',' '))
    pg.fill('#job', '3 hours of design at £45, a £120 logo and 500 flyers at 8p each'); ok('£354.00' in pg.inner_text('#sheet'), 'demo parses hours, a fixed price and pence: ' + pg.inner_text('#sheet').replace('\n',' ')[-80:]); pg.screenshot(path='/tmp/bs-home.png', full_page=True); noscroll(pg, 1280, 'home')
    for p, t in [('/pricing', '£19'), ('/features', 'Recurring invoices'), ('/privacy', 'UK GDPR'), ('/terms', 'Plans and payment')]:
        pg.goto(U + p); pg.wait_for_selector('main h1'); ok(t in pg.inner_text('main'), 'page ' + p)
    # ---- register (Google button shows) ----
    pg.goto(U + '/register'); pg.wait_for_selector('#f'); ok(pg.locator('a.gbtn').count() == 1, 'Continue with Google button')
    pg.fill('[name=name]', 'Priya Shah'); pg.fill('[name=email]', 'priya@studio.uk'); pg.fill('[name=password]', 'short'); pg.click('#f button')
    pg.fill('[name=password]', 'priyapass1'); pg.click('#f button'); pg.wait_for_selector('.onb'); ok('Your business' in pg.inner_text('.onb'), 'after sign-up: onboarding step 1')
    # ---- onboarding ----
    pg.fill('[name=name]', 'Shah Studio'); pg.fill('[name=address]', '4 Canal St\nManchester M1 3HE'); pg.fill('[name=phone]', '0161 000 0000'); pg.select_option('[name=terms]', '14'); pg.click('#of .gold')
    pg.wait_for_selector('[name=vatNo]'); ok(pg.is_visible('[name=vatNo]'), 'step 2: VAT fields'); pg.uncheck('[name=vatOn]'); ok(not pg.is_visible('[name=vatNo]'), 'VAT fields hide when not registered'); pg.check('[name=vatOn]')
    pg.fill('[name=vatNo]', 'GB111222333'); pg.fill('[name=sortCode]', '20-00-00'); pg.fill('[name=accountNo]', '55779911'); pg.click('#of .gold')
    pg.wait_for_selector('.swatches'); png = '/tmp/bs-logo.png'
    from PIL import Image, ImageDraw; im = Image.new('RGB', (240, 80), '#ffffff'); d = ImageDraw.Draw(im); d.rectangle([10, 10, 70, 70], fill='#6d28d9'); d.text((84, 30), 'SHAH STUDIO', fill='#111111'); im.save(png)
    pg.set_input_files('#logo', png); pg.wait_for_selector('#lp img'); ok(True, 'logo preview'); pg.click('.swatches button:nth-child(2)'); pg.screenshot(path='/tmp/bs-onb3.png')
    pg.click('#of .gold'); pg.wait_for_selector('.ed'); ok('New invoice' in pg.inner_text('.head'), 'onboarding finishes on a new invoice')
    # ---- first invoice with a new client, AI lines, discount ----
    pg.select_option('#cli', 'new'); pg.fill('#nc_name', 'Lumen Bakery'); pg.fill('#nc_email', 'jo@lumen.uk'); pg.fill('#nc_contact', 'Jo Park')
    pg.fill('#lines tr:nth-child(1) .ds', 'Brand identity'); pg.fill('#lines tr:nth-child(1) .pr', '1200')
    ok('£1,440.00' in pg.inner_text('#tt'), 'live total with 20% VAT')
    pg.click('#aib'); pg.fill('#ait', 'a logo for 120 and 3 hours of design at 45.50'); pg.click('#aigo'); pg.wait_for_function("document.querySelectorAll('#lines tr').length===3")
    ok(pg.locator('#lines tr').count() == 3, 'AI added two lines'); pg.fill('#dv', '10'); t = pg.inner_text('#tt'); ok('Discount' in t, 'discount shows', )
    # expected: (1200+120+136.5)=1456.5, -10% = 1310.85, VAT 262.17 -> 1573.02
    ok('£1,573.02' in t, 'totals match the server maths: ' + t.replace('\n', ' '))
    pg.click('#add'); ok(pg.locator('#lines tr').count() == 4, 'add a line'); pg.click('#lines tr:nth-child(4) .x'); ok(pg.locator('#lines tr').count() == 3, 'remove a line')
    ok(pg.input_value('#due') != '' and '14 days' in pg.inner_text('#duehint'), 'due date from payment terms')
    pg.screenshot(path='/tmp/bs-editor.png', full_page=True); noscroll(pg, 1280, 'editor')
    pg.click('#savesend'); pg.wait_for_selector('#sf'); ok(pg.input_value('#sf [name=to]') == 'jo@lumen.uk', 'send box filled with client e-mail')
    pg.fill('#sf [name=message]', 'Hi Jo, thanks for a great project.'); pg.click('#sf .gold'); wait_toast(pg, 'Sent to jo@lumen.uk')
    pg.wait_for_function("document.querySelector('.head .pill') && document.querySelector('.head .pill').textContent==='sent'"); ok('INV-0001' in pg.inner_text('.head') and 'sent' in pg.inner_text('.head .pill').lower(), 'invoice sent and shown')
    m = [x for x in get('/mails') if x['to'] == 'jo@lumen.uk'][-1]; ok('INV-0001' in m['subject'] and m['att'] == ['Invoice INV-0001.pdf'] and 'Hi Jo, thanks' in m['html'], 'client got the e-mail with the PDF')
    ok(pg.locator('.paper img').count() == 1, 'logo on the invoice'); link = pg.input_value('#lk'); ok('/i/' in link, 'client link shown')
    pg.screenshot(path='/tmp/bs-view.png', full_page=True)
    with pg.expect_download() as dl: pg.click('a:has-text("PDF")')
    ok(dl.value.suggested_filename == 'Invoice INV-0001.pdf', 'PDF download')
    # ---- the client opens it ----
    cp = page(b, 1280, 900); cp.goto(link); cp.wait_for_selector('.paybar'); t = cp.inner_text('.pubwrap')
    ok('£1,573.02' in t and 'Sort code' in t and '20-00-00' in t and 'Made with' in t, 'client page: amount, bank details, Billsmith badge on Free'); ok(cp.locator('#pay').count() == 0, 'no card button without Pro + Stripe')
    cp.screenshot(path='/tmp/bs-client.png', full_page=True)
    pg.reload(); pg.wait_for_selector('.paper'); ok('viewed' in pg.inner_text('.head .pill').lower() and 'Opened by the client' in pg.inner_text('.tl'), 'owner sees it was opened')
    # ---- record part payment, then remove ----
    pg.click('#pay'); pg.fill('#pf [name=amount]', '500'); pg.click('#pf .gold'); wait_toast(pg, 'Payment saved'); pg.wait_for_selector('[data-delpay]')
    ok('partial' in pg.inner_text('.head .pill').lower() and '£1,073.02' in pg.inner_text('.dv'), 'part payment: balance left')
    ok(any('Receipt' in x['subject'] for x in get('/mails') if x['to'] == 'jo@lumen.uk'), 'receipt e-mailed')
    pg.click('[data-delpay]'); pg.click('#yes'); pg.wait_for_function("!document.querySelector('[data-delpay]')"); ok('viewed' in pg.inner_text('.head .pill').lower(), 'payment removed')
    pg.click('#remind'); wait_toast(pg, 'Reminder sent'); ok('Reminder sent' in pg.inner_text('.tl'), 'manual reminder')
    # ---- WhatsApp link, duplicate, credit note ----
    wa = pg.get_attribute('a:has-text("WhatsApp")', 'href'); ok(wa.startswith('https://wa.me/?text=') and 'INV-0001' in urllib.parse.unquote(wa), 'WhatsApp share link')
    pg.click('#dup'); pg.wait_for_selector('.ed'); ok('Edit INV-0002' in pg.inner_text('.head'), 'duplicate opens the copy'); pg.click('#save'); pg.wait_for_selector('.paper'); ok('draft' in pg.inner_text('.head .pill').lower(), 'copy is a draft')
    pg.click('#del'); pg.click('#yes'); pg.wait_for_selector('#list'); pg.wait_for_selector('#list .tbl'); ok(pg.locator('#list tbody tr').count() == 1, 'draft deleted, back to list')
    pg.click('#list tbody tr'); pg.wait_for_selector('#cn'); pg.click('#cn'); pg.wait_for_selector('.ed'); ok(pg.input_value('#ref') == 'INV-0001' and pg.locator('#lines tr').count() == 3, 'credit note prefilled from invoice')
    pg.fill('#lines tr:nth-child(1) .pr', '100'); pg.click('#lines tr:nth-child(3) .x'); pg.click('#lines tr:nth-child(2) .x'); pg.click('#save'); pg.wait_for_selector('.paper'); ok('CN-0001' in pg.inner_text('.head') and 'Credit note' in pg.inner_text('.paper'), 'credit note made')
    # ---- quote: create, send, client accepts with signature, convert to deposit invoice ----
    pg.goto(U + '/app/quotes/new'); pg.wait_for_selector('#cli'); pg.select_option('#cli', label='Lumen Bakery'); pg.fill('#lines tr:nth-child(1) .ds', 'Website build'); pg.fill('#lines tr:nth-child(1) .pr', '3000')
    pg.click('#savesend'); pg.wait_for_selector('#sf'); pg.click('#sf .gold'); wait_toast(pg, 'Sent'); pg.wait_for_selector('.paper'); qlink = pg.input_value('#lk'); ok('/q/' in qlink and 'Q-0001' in pg.inner_text('.head'), 'quote sent')
    cp.goto(qlink); cp.wait_for_selector('#acc'); cp.click('#acc'); cp.wait_for_selector('#af'); ok(cp.input_value('#af [name=name]') == 'Jo Park', 'accept box knows the contact')
    box = cp.locator('#sig').bounding_box(); cp.mouse.move(box['x'] + 20, box['y'] + 40); cp.mouse.down(); cp.mouse.move(box['x'] + 120, box['y'] + 80, steps=8); cp.mouse.up()
    cp.click('#af .gold'); ok('tick the box' in cp.inner_text('#ae') or cp.locator('#af').count() == 1, 'accept needs the tick box')
    cp.check('#af [name=agree]'); cp.click('#af .gold'); cp.wait_for_selector('text=Quote accepted'); ok('ACCEPTED' in cp.inner_text('.paper') and cp.locator('.paper img[alt=Signature]').count() == 1, 'client accepted with signature'); cp.screenshot(path='/tmp/bs-quote-accepted.png', full_page=True)
    pg.reload(); pg.wait_for_selector('#conv0'); ok('Accepted by' in pg.inner_text('.banner'), 'owner sees acceptance'); pg.click('#conv0'); pg.check('#cf [value=dep]'); pg.fill('#cf [name=pct]', '30'); pg.click('#cf .gold'); pg.wait_for_function("document.querySelector('.head h1') && document.querySelector('.head h1').textContent.includes('INV-0003')")
    ok('INV-0003' in pg.inner_text('.head') and 'Deposit (30%)' in pg.inner_text('.paper') and '£1,080.00' in pg.inner_text('.paper'), 'quote → 30% deposit invoice (900 + VAT) ' + pg.inner_text('.paper')[-300:].replace('\n',' '))
    # ---- clients: list, import, page, portal ----
    pg.goto(U + '/app/clients'); pg.wait_for_selector('#cb'); ok('Lumen Bakery' in pg.inner_text('#cb'), 'clients list')
    open('/tmp/bs-clients.csv', 'w').write('Name,Email,Phone\nRiver Cafe,hi@river.uk,0207\nLumen Bakery,x@y.uk,\n')
    pg.click('#imp'); pg.set_input_files('#cf', '/tmp/bs-clients.csv'); pg.click('#go'); wait_toast(pg, '1 added'); pg.wait_for_selector('#cb'); ok('River Cafe' in pg.inner_text('#cb'), 'CSV import')
    pg.fill('#q', 'river'); ok(pg.locator('#cb tr:not(.hide)').count() == 1, 'client search')
    pg.click('#cb tr:not(.hide)'); pg.wait_for_selector('#cf'); pg.fill('#cf [name=contact]', 'Ana'); pg.click('#cf .row button:last-child'); wait_toast(pg, 'Saved')
    pg.click('#dc'); pg.click('#yes'); pg.wait_for_selector('#cb'); ok('River Cafe' not in pg.inner_text('#cb'), 'client deleted')
    pg.click('#cb tr'); pg.wait_for_selector('.linkbox'); portal = pg.input_value('.linkbox input'); cp.goto(portal); cp.wait_for_selector('.tbl'); ok('INV-0001' in cp.inner_text('.tbl') and 'You owe' in cp.inner_text('.paybar'), 'client portal')
    # ---- products ----
    pg.goto(U + '/app/items'); pg.wait_for_selector('#ni'); pg.click('#ni'); pg.fill('#itf [name=name]', 'Day rate'); pg.fill('#itf [name=price]', '350'); pg.fill('#itf [name=unit]', 'day'); pg.click('#isv'); wait_toast(pg, 'Saved'); pg.wait_for_selector('tr[data-id]')
    ok('£350.00' in pg.inner_text('.tbl'), 'product saved')
    pg.goto(U + '/app/invoices/new'); pg.wait_for_selector('#cli'); pg.select_option('#cli', label='Lumen Bakery'); pg.fill('#lines tr:nth-child(1) .ds', 'Day rate'); ok(pg.input_value('#lines tr:nth-child(1) .pr') == '350.00', 'saved product fills its price')
    pg.fill('#lines tr:nth-child(1) .q', '2'); pg.click('#save'); pg.wait_for_selector('.paper'); ok('£840.00' in pg.inner_text('.paper'), 'invoice from product'); draft_url = pg.url
    # free limit banner: INV-0001, 0003, 0004 used -> 2 left
    pg.goto(U + '/app'); pg.wait_for_selector('.kpis'); ok('free invoice' in pg.inner_text('.banner'), 'free allowance banner')
    ok(pg.locator('.ageing span').count() >= 1 and 'Not due yet' in pg.inner_text('.agekey'), 'money owed by age')
    ok('£' in pg.inner_text('.kpis') and pg.locator('.chart rect').count() == 12, 'dashboard KPIs and 12-month chart'); pg.screenshot(path='/tmp/bs-dash.png', full_page=True); noscroll(pg, 1280, 'dashboard')
    # ---- recurring needs Pro: upsell ----
    pg.goto(draft_url); pg.wait_for_selector('#mark'); pg.click('#mark'); wait_toast(pg, 'Marked as sent'); pg.wait_for_selector('#rc'); pg.click('#rc'); pg.wait_for_selector('.modal'); ok('Upgrade to Pro' in pg.inner_text('.modal'), 'recurring shows Pro upsell'); pg.click('.modal [data-close]')
    # ---- upgrade to Pro through Stripe checkout (mock) ----
    pg.goto(U + '/app/billing'); pg.wait_for_selector('[data-plan=pro]'); r = post(pg, '/api/billing/checkout', {'plan': 'pro'}); sess = r['url'].split('/')[-1]
    pg.goto(U + '/app/billing?session=' + sess); wait_toast(pg, 'You are on Pro'); pg.wait_for_selector('#cancel'); ok('your plan' in pg.inner_text('.price.best').lower(), 'Pro active on billing page')
    # Stripe key and card payment
    pg.goto(U + '/app/settings'); pg.wait_for_selector('#pay'); pg.fill('#pay [name=stripeKey]', 'sk_test_bad0000000000'); pg.click('#pay .row button:last-child'); pg.wait_for_function("document.querySelector('#pe').textContent.length>0"); ok('Stripe did not accept' in pg.inner_text('#pe'), 'bad Stripe key refused')
    pg.fill('#pay [name=stripeKey]', 'sk_test_priya000000000000'); pg.click('#pay .row button:last-child'); wait_toast(pg, 'Card payments connected'); pg.wait_for_selector('#unpay'); ok('sk_test_…0000' in pg.inner_text('#pay') and 'On' in pg.inner_text('#pay'), 'Stripe connected (masked)')
    cp.goto(link); cp.wait_for_selector('#pay'); ok('Made with' not in cp.inner_text('.pubwrap'), 'client sees Pay by card, no badge on Pro')
    r = cp.evaluate("c=>fetch('/api/pub/i/'+c+'/pay',{method:'POST'}).then(r=>r.json())", link.split('/')[-1]); cs = r['url'].split('/')[-1]
    cp.goto(link + '?paid=' + cs); wait_toast(cp, 'payment went through'); cp.wait_for_selector('text=Paid in full'); ok(cp.locator('.pstamp').count() == 1, 'card payment: invoice paid, stamp shown'); cp.screenshot(path='/tmp/bs-paid.png', full_page=True)
    # recurring now works
    pg.goto(draft_url); pg.wait_for_selector('#rc'); pg.click('#rc'); pg.wait_for_selector('#rf'); pg.click('#rf .gold'); wait_toast(pg, 'repeat'); pg.goto(U + '/app/recurring'); pg.wait_for_selector('[data-tog]'); ok('Every month' in pg.inner_text('.tbl'), 'recurring schedule listed')
    pg.click('[data-tog]'); pg.wait_for_selector('[data-tog][data-on="0"]'); ok('resume' in pg.inner_text('.tbl').lower(), 'pause schedule'); pg.click('[data-tog]'); pg.wait_for_selector('[data-tog][data-on="1"]')
    # settings: reminders, numbering
    pg.goto(U + '/app/settings'); pg.wait_for_selector('#bf'); pg.fill('[name=r0]', '5'); pg.fill('[name=prefix]', 'SS-'); pg.click('#bsave'); wait_toast(pg, 'Settings saved')
    me = pg.evaluate("fetch('/api/me').then(r=>r.json())")['user']['biz']; ok(me['remindDays'] == [5, 0, 7] and me['prefix'] == 'SS-', 'settings saved: reminders and prefix')
    # ---- expenses ----
    pg.goto(U + '/app/expenses'); pg.wait_for_selector('#ne'); pg.click('#ne'); pg.fill('#ef [name=supplier]', 'Adobe'); pg.fill('#ef [name=amount]', '60'); pg.click('#v20'); ok(pg.input_value('#ef [name=vat]') == '10.00', '20% VAT helper'); pg.set_input_files('#rf', png); pg.wait_for_function("document.querySelector('#rs').textContent.includes('ready')")
    pg.click('#esv'); wait_toast(pg, 'Saved'); pg.wait_for_selector('tr[data-id]'); ok('Adobe' in pg.inner_text('.tbl') and 'receipt' in pg.inner_text('.tbl'), 'expense with receipt')
    # ---- reports ----
    pg.goto(U + '/app/reports'); pg.wait_for_selector('.vatgrid'); t = pg.inner_text('.main'); ok('Box 1' in t and 'Box 5' in t and '£10.00' in t, 'reports: VAT boxes with reclaimable VAT')
    pg.click('#pre button:nth-child(4)'); pg.wait_for_selector('.vatgrid'); pg.select_option('#bs', 'cash'); pg.wait_for_function("location.search.includes('cash')"); pg.wait_for_selector('.vatgrid'); ok('Received' in pg.inner_text('.kpis'), 'cash basis')
    with pg.expect_download() as dl: pg.click('a:has-text("Payments")')
    ok(dl.value.suggested_filename == 'billsmith-payments.csv', 'CSV download'); pg.screenshot(path='/tmp/bs-reports.png', full_page=True)
    # ---- team needs Business ----
    pg.goto(U + '/app/settings'); pg.wait_for_selector('#tf'); pg.fill('#tf [name=email]', 'mo@studio.uk'); pg.click('#tf button'); pg.wait_for_selector('.modal'); ok('Business plan' in pg.inner_text('.modal'), 'team shows Business upsell'); pg.click('.modal [data-close]')
    # ---- account: change name, log out, log in, forgot ----
    pg.fill('#af [name=name]', 'Priya S'); pg.click('#af .row button:last-child'); wait_toast(pg, 'Saved')
    pg.click('#wb'); pg.click('#lo'); pg.wait_for_selector('.hero'); pg.goto(U + '/login'); pg.fill('[name=email]', 'priya@studio.uk'); pg.fill('[name=password]', 'wrongpass'); pg.click('#f button'); pg.wait_for_function("document.querySelector('#er').textContent.length>0"); ok('do not match' in pg.inner_text('#er'), 'wrong password message')
    pg.fill('[name=password]', 'priyapass1'); pg.click('#f button'); pg.wait_for_selector('.kpis'); ok('You are owed' in pg.inner_text('.statement'), 'log in again: overview statement')
    # ---- invoices list filters + search ----
    pg.goto(U + '/app/invoices'); pg.wait_for_selector('#list .tbl'); n_all = pg.locator('#list tbody tr').count(); pg.click('#tabs [data-s=paid]'); pg.wait_for_function("document.querySelectorAll('#list tbody tr').length===1"); ok(True, 'filter: paid'); pg.click('#tabs [data-s=""]')
    pg.fill('#q', 'INV-0003'); pg.wait_for_function("document.querySelectorAll('#list tbody tr').length===1"); ok(n_all >= 3, 'search invoices')
    # ---- phone ----
    ph = page(b, 390, 844, True); ph.goto(U + '/login'); ph.fill('[name=email]', 'priya@studio.uk'); ph.fill('[name=password]', 'priyapass1'); ph.click('#f button'); ph.wait_for_selector('.kpis')
    ok(ph.is_visible('.tabbar') and not ph.is_visible('.appbar nav'), 'phone: bottom tab bar'); noscroll(ph, 390, 'phone dashboard'); ph.screenshot(path='/tmp/bs-phone-dash.png', full_page=True)
    ph.click('.tabbar a.plus'); ph.wait_for_selector('#lines'); noscroll(ph, 390, 'phone editor'); ph.select_option('#cli', label='Lumen Bakery'); ph.fill('#lines tr:nth-child(1) .ds', 'Phone job'); ph.fill('#lines tr:nth-child(1) .pr', '99'); ph.screenshot(path='/tmp/bs-phone-editor.png', full_page=True)
    ph.click('#save'); ph.wait_for_selector('.paper'); noscroll(ph, 390, 'phone invoice view'); ph.screenshot(path='/tmp/bs-phone-view.png', full_page=True); ok('SS-0' in ph.inner_text('.head'), 'phone: invoice made with new prefix')
    for p in ['/app/invoices', '/app/clients', '/app/more', '/app/reports', '/app/settings', '/app/billing', '/app/expenses', '/app/recurring', '/app/items']:
        ph.goto(U + p); ph.wait_for_selector('.main h1'); noscroll(ph, 390, 'phone ' + p)
    pc = page(b, 390, 844, True); pc.goto(link); pc.wait_for_selector('.paybar'); noscroll(pc, 390, 'phone client invoice'); pc.screenshot(path='/tmp/bs-phone-client.png', full_page=True)
    pc.goto(U + '/'); pc.wait_for_selector('.hero'); noscroll(pc, 390, 'phone home'); pc.screenshot(path='/tmp/bs-phone-home.png', full_page=True)
    ok(not errs, 'no page errors: ' + '; '.join(errs[:3]))
    b.close()


import sys; P = 0
print(f"\nfailed: {len(F)}"); [print(' -', x) for x in F]; sys.exit(1 if F else 0)
