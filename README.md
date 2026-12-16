# Callback Clock

_First product of **customer-intelligence-branch** (AI-driven customer intelligence: predictive lead scoring, behavior tracking, churn prevention)._

**Find the leads your team forgot to call back.** A self-serve web tool for contractors and small sales teams: drop in a CRM lead export (HubSpot, Jobber, Housecall Pro, ServiceTitan, any spreadsheet) and see which open leads went cold, ranked by who to call first.

- **Free:** summary numbers, flagged job value, and the top 3 leads to call.
- **Paid (one-time, default $29):** the full ranked list with the reason for each lead, plus a downloadable call list. Sold through Stripe Checkout.
- **Private by design:** the CSV is parsed and analyzed in the visitor's browser. It is never uploaded. The Content-Security-Policy (`connect-src 'self'`) stops the page from sending data to any third party, and the only server calls (`/api/config`, `/api/checkout`, `/api/unlock`) carry no lead data.

No calls, no scheduling and no manual delivery: it sells and delivers on its own.

## How it's built

| Path | What it does |
| --- | --- |
| `public/analyze.js` | CSV parsing, column auto-detection, date parsing, lead ranking, safe CSV export. Pure functions, shared by browser and tests. |
| `public/app.js`, `index.html`, `styles.css` | The page. All untrusted text is rendered with `textContent`. |
| `api/config.js` | `GET`: whether payments are on, price label, seller name, support email. |
| `api/checkout.js` | `POST`: creates a Stripe Checkout Session for `STRIPE_PRICE_ID` and returns its URL. |
| `api/unlock.js` | `POST {sessionId}`: unlocks only for a `complete`, `paid`, unrefunded, undisputed session for that exact price. |
| `scripts/dev.mjs` | Local server that mirrors Vercel (static `public/` + `api/` handlers + security headers). |

No dependencies and no build step. Node 20+.

```bash
npm test                 # unit tests: parsing, detection, ranking, CSV safety, Stripe verification
PORT=3000 npm run dev    # http://127.0.0.1:3000
```

## Launch checklist

1. **Stripe (live mode):** create a product "Callback Clock – Full Report" with a one-time price (e.g. $29). Copy its `price_…` ID. Create a **restricted key** with only *Checkout Sessions: Write* plus read access to *Charges* and *PaymentIntents* (used to detect refunds), and copy it (`rk_live_…`).
2. **Vercel:** import this repository (framework preset: *Other*, no build command, output from `public/`). Set environment variables:
   - `STRIPE_SECRET_KEY`: the restricted key (mark as sensitive)
   - `STRIPE_PRICE_ID`: the `price_…` ID
   - `PUBLIC_ORIGIN`: the production URL, e.g. `https://callbackclock.com`
   - `SUPPORT_EMAIL`: where buyers can reach you (shown in the footer)
   - optional `PRICE_LABEL` (default `$29`), `SELLER_NAME` (default `Garcar Enterprise LLC`)
3. Without `STRIPE_SECRET_KEY` and `STRIPE_PRICE_ID` the free tool still works and the button reads "Full report coming soon".
4. After deploy: run a real purchase with your own card, confirm the full list unlocks, then refund it in Stripe and confirm the unlock is revoked on reload. Do **not** use test card numbers against the live key.

## Known limits

- Unlocking is enforced in the browser (the analysis is local by design), so a technical user could bypass it with devtools. That's acceptable for a low-price self-serve tool and is the cost of never uploading anyone's data.
- Slash dates are read as US format (M/D/Y).
- A lead with "no contact logged" may still have been called if nobody logged it; the page says so.
