# Billsmith

Invoices, quotes and payments for UK freelancers and small businesses. Live at https://billsmith.shipvolta.com

## What it does
- Invoices: VAT on each line, discounts, logo and brand colour, PDF, numbering, credit notes, cancel/restore, duplicate
- Sending: e-mail with the PDF attached (replies go to the business), or a link to share on WhatsApp; you can see when the client opens it
- Payments: card through the business's own Stripe key (Pro), bank-transfer details, part payments, receipts
- Automatic reminders (Pro): before the due date, on the day, and after it (the days can be changed; can be switched off per invoice); you can also send one by hand
- Quotes: the client accepts online with their name and an optional signature, or declines; turn a quote into a full invoice or a deposit invoice
- Recurring invoices (Pro): weekly to yearly, with an end date or a set number; sent automatically or made as drafts
- Clients (CSV import/export, a client portal), products and services, expenses with receipt photos
- Reports: VAT boxes 1/4/5/6/7, invoice or cash basis, top clients, CSV exports
- AI: describe the job in a sentence and get invoice lines (MiniMax)
- Plans: Free (5 invoices a month), Pro £8, Business £19 (adds up to 5 team members); Continue with Google; admin page

## Settings (environment variables)
PUBLIC_URL, DATA_DIR=/data (on a persistent disk), RESEND_API_KEY, MAIL_FROM, STRIPE_SECRET_KEY, MINIMAX_API_KEY, MINIMAX_MODEL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, ADMIN_EMAILS

## Tests
`bash tools/run.sh` runs the API test (172 checks). `bash tools/run.sh tools/ui-test.py` runs the browser test (desktop and phone). Both use mock services.
