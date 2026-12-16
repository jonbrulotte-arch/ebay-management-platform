# eBay Management Platform: Vision & Plan

> Working name: **Ledgerline** (placeholder, rename freely)
> Status: Draft v0.3, December 2026. Salsify is the content source, AI features are out of scope, and the plan is tailored to the seller profile below.

## 1. Vision

A personal command center for running the eBay store. It will **onboard Salsify products to eBay automatically**, **keep listings healthy**, **show what's actually making money** and **automate the busywork**, including recurring reports such as payouts.

### Seller profile (what we're designing for)

|                              |                                                                                               |
| ---------------------------- | --------------------------------------------------------------------------------------------- |
| Active eBay listings         | ~2,300                                                                                        |
| Orders per month             | ~560                                                                                          |
| eBay accounts / marketplaces | 1 (eBay US)                                                                                   |
| Item type                    | Catalog/brand products, mostly **multi-quantity**; some parent/child variations (e.g. gloves) |
| How listings are made today  | **Seller Hub** (so they are Trading-API-compatible listings)                                  |
| Content source               | **Salsify** (about 10,700 products in the org)                                                |
| Inventory                    | An **independent inventory feed** updates quantity after a product is onboarded               |
| Users                        | Personal tool (single user, single tenant)                                                    |

### Guiding principles

1. **Salsify owns content.** Title, description, bullets, images and category come from Salsify. The platform never hand-edits content on eBay.
2. **Don't fight the inventory feed.** The platform sets the _initial_ price and quantity at onboarding from Salsify. After that it never writes quantity, because the existing inventory feed owns it.
3. **Stay Seller Hub-compatible.** Listings created by the platform must remain editable in Seller Hub and reachable by the existing inventory feed (see §3, _Listing API decision_).
4. **Close the loop in Salsify.** Every onboarding writes `eBay Item Title`, `eBay ID` and `eBay Status` back to Salsify.
5. **Profit, not revenue.** Analytics reconcile to eBay payouts.
6. **Automation with guardrails.** Every automated write is previewable, logged and idempotent.
7. **No AI.** Everything is deterministic and rule-based, so it can be explained and audited.
8. **Right-sized.** This is a single-user, single-tenant system at modest volume, so we use simple infrastructure and few moving parts.

---

## 2. What's in Salsify today (findings)

These come from a live read of the Salsify org. The category breakdown uses a sample of the first 100 of the 3,833 products whose `eBay Status` is `Active`, so treat the proportions as indicative only.

**Content fields (confirmed).** All three are **localized** objects keyed by locale. We use `en-US`, and `fr-CA` and `es-MX` also exist.

| Field                 | Shape                                       | eBay use                                  |
| --------------------- | ------------------------------------------- | ----------------------------------------- |
| `Item Name`           | `{ "en-US": "Tire Inner Liner Scraper" }`   | Basis for the title (see templates below) |
| `Product Description` | `{ "en-US": "…" }`                          | Description body                          |
| `Feature Bullets`     | `{ "en-US": ["IDEAL FOR REPAIRS - …", …] }` | Bulleted list in the description          |

**Existing eBay-related fields we can reuse:**

| Field                                                                         | Notes                                                                                                                                           |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `eBay ID`                                                                     | **The item ID property.** You called it "eBay Item ID"; the actual property name is `eBay ID`. Present on about 98% of sampled active products. |
| `eBay Item Title`                                                             | Current eBay title. It's also a write-back target. Existing titles follow `Steelman {descriptor} {Part Number}`.                                |
| `eBay Status`                                                                 | Write-back target (`Active`).                                                                                                                   |
| `eBay Category Number` / `eBay Category Name`                                 | Present on about 65% of the sample. Use it directly as the eBay leaf category.                                                                  |
| `eBay Price`                                                                  | Initial listing price. `eBay: Price Ready` (Yes/No) looks like a pricing-approval gate.                                                         |
| `eBay Ship Method` / `eBay: Ship Method`                                      | e.g. `USPS First Class - GSP`. Map it to an eBay shipping business policy.                                                                      |
| `eBay Valid Title?`                                                           | An existing title-validity check (≤80 chars?), which we'll replicate.                                                                           |
| `eBay Launch Date`, `eBay URL`, `eBay Analyze Listing`, `eBay Revise Listing` | Candidates for extra write-back fields.                                                                                                         |
| `Old eBay Item Title`                                                         | Historical. Ignore it.                                                                                                                          |

**Other useful fields:** `Brand`, `Part Number` (used as the SKU / MPN), `UPC`, `Main Image`, `Product Images`, `Detail Images` and `Action Images` (digital asset IDs), `Marketplace Image URLs`, `Available Inventory`, `Inventory Status` / `Inventory Status (ERP)`, `Item Weight/Length/Width/Height`, `Shipping Weight/Dimensions`, `Color`, `Material`, `Warranty`, `Country of Origin`, `What's in the Box`, `Needs Prop 65 Warning?` / `Prop 65 Text`, `Specification Data`.

**Category property.** You mentioned "JS Category"; the actual property is **`JSP Category`**. It's a pipe-delimited path and is multi-valued on many products, for example `Automotive Tools|Tire Shop|Tire Repair`. Top-level mix in the sample:

| JSP Category (top level)    | Share of sample |
| --------------------------- | --------------- |
| Automotive Tools            | 57%             |
| Power Tool Accessories      | 28%             |
| Diagnostic                  | 8%              |
| Hand Tools                  | 7%              |
| Shop Equipment and Supplies | 1%              |

Most common leaves were Oil Filter Wrenches, Reciprocating Saw Accessories, Tire Repair, Tweezers and Grippers, Drill Bits, and Noise and Vibration. A full breakdown will be produced in Phase 0 from a complete export.

**Data-quality flags to resolve:**

- Salsify shows **3,833** products with `eBay Status = Active`, but eBay has about **2,301** active listings. `eBay Status` is stale for roughly 1,500 products, and some marked Active are `Discontinued`. A one-time **reconciliation** (Phase 0) fixes this and becomes a recurring check.
- About 35% of sampled active products have no `eBay Category Number`. For new products we'll need a `JSP Category` → eBay category mapping table as a fallback. (Built: the eBay category tree is imported via the Taxonomy API, refreshed weekly, and the mapping is chosen with a search picker that suggests the categories live listings already use.)
- **Onboarding smart list** `s-15b8c080-3591-4f8e-9102-476f7d5bd73d`: the product filter API rejected a direct list filter. We'll resolve its members through the Salsify Lists API, or by replicating its criteria as a filter, in Phase 0.

---

## 3. Feature Map

### A. eBay Payouts Report (scheduled email) — _early deliverable_

| Feature        | Description                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data source    | eBay **Sell Finances API**: `getPayouts` (payout ID, date, amount, status, bank) and `getTransactions` filtered by `payoutId` (sales, refunds, fees, shipping labels, ad fees, disputes, adjustments).                                                                                                                                                                                |
| Report file    | CSV by default, or XLSX with two sheets. **Payout summary** has one row per payout: date, ID, status, amount, transaction count, instrument. **Payout detail** has one row per transaction: order ID, item ID, SKU/Part Number, buyer, gross, each fee type, net, and the payout ID. Column layout is configurable, and can match Seller Hub's Payouts report if you need continuity. |
| Schedule       | Cron-style (e.g. every Monday 7:00 AM ET for the prior week, daily for the prior day, or monthly on the 1st), with a configurable reporting window.                                                                                                                                                                                                                                   |
| Delivery       | Emailed as an attachment to one or more designated addresses through a transactional email provider (Postmark, Amazon SES or Resend), with a summary in the body: total paid out, payout count, fees and refunds.                                                                                                                                                                     |
| Reliability    | Idempotent runs (no double-sends), automatic retries, a failure alert email, run history with download links, and a "send now / resend" button.                                                                                                                                                                                                                                       |
| Reconciliation | Each report checks that the sum of transaction nets equals the payout amount and flags any mismatch in the email.                                                                                                                                                                                                                                                                     |

### B. Listing Onboarding (Salsify → eBay pipeline)

| Step          | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Pick up    | Poll the **onboarding smart list** on a schedule (e.g. every 15 minutes) and pull any product not yet onboarded (no `eBay ID`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 2. Map        | **Title:** use the template `{Brand} {Item Name[en-US]} {Part Number}`. If an `eBay Item Title` is pre-filled in Salsify, use that instead. Enforce the 80-character limit with a truncation rule. **Description:** an HTML template built from `Product Description`, `Feature Bullets`, `What's in the Box`, `Warranty` and the Prop 65 text. **Category:** `eBay Category Number`, falling back to the `JSP Category` → eBay mapping table. **Item specifics:** Brand, MPN (`Part Number`), UPC, Color, Material, Country of Origin and dimensions, validated against Taxonomy API required aspects. **Images:** `Main Image` first, then `Product Images` / `Detail Images` / `Action Images`, up to 24, from Salsify asset URLs. **Shipping policy:** from `eBay Ship Method`. **Price:** `eBay Price`, required to have `eBay: Price Ready = Yes`. **Quantity:** initial value from Salsify (`Available Inventory`, to be confirmed). |
| 3. Validate   | Check for missing required aspects, title length, image count, a price present and approved, and a policy assigned. Failures go to an **exceptions queue** with the exact missing Salsify field named.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4. Publish    | Use Trading API `VerifyAddFixedPriceItem`, then `AddFixedPriceItem` (see the decision below). SKU = `Part Number`. Parent/child products (e.g. gloves) become a single multi-variation listing, with variant aspects such as size taken from the child products.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 5. Write back | Post `eBay Item Title`, `eBay ID` and `eBay Status = Active` to the Salsify product, optionally also `eBay URL` and `eBay Launch Date`. Verify the write before marking the job done.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 6. Hand off   | Once the listing is live, quantity is owned by the existing **inventory feed**. The platform records the hand-off and never writes quantity again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Dashboard     | A status board (Queued → Mapped → Valid → Published → Written back → Error) with per-item logs, retry, and skip-or-hold.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Dry run       | Validate a product end-to-end without publishing, for testing new categories.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

**Listing API decision: use the Trading API, not the Inventory API.**
Listings created through the Sell Inventory API can't be fully edited in Seller Hub. They are keyed by SKU and offer, not by item ID, and existing feed tools usually can't update them. You work in Seller Hub and depend on an item-ID-based inventory feed, so new listings will be created with the Trading API (`AddFixedPriceItem`), the same listing type Seller Hub makes. This keeps one consistent listing type across all 2,300 or so listings.

### C. Listing Management

| Feature                       | Description                                                                                                                                                                                                                        |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Listing grid                  | All eBay listings joined with their Salsify record (via `eBay ID`). Filter by JSP Category, status, price, sales, views and Salsify data gaps.                                                                                     |
| Salsify ↔ eBay reconciliation | A recurring check for: listings on eBay not marked Active in Salsify, Salsify Active with no live listing, discontinued products still listed, and title drift between eBay and `eBay Item Title`. One-click fixes update Salsify. |
| Content refresh               | Push updated Salsify content (description, bullets, images, specifics) to existing listings with Trading API `ReviseFixedPriceItem`, with a diff preview. Never touches quantity.                                                  |
| Bulk edits                    | Price changes (with preview, audit log and floors), policy swaps, and end/relist.                                                                                                                                                  |
| Listing health                | Scores missing specifics, image count, title quality and compliance flags (Sell Compliance API).                                                                                                                                   |
| Stale listings                | No sales or views in N days, using the Traffic Report.                                                                                                                                                                             |

### D. Orders & Analytics

| Area                  | Description                                                                                                                                                                                                                                  |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Order overview        | Read-only order list and shipping status (Sell Fulfillment API).                                                                                                                                                                             |
| True P&L              | Revenue, fees, ad fees, shipping labels, refunds and net per order, SKU, JSP Category and month, reconciled to payouts. COGS can come from Salsify if a cost field exists (to be confirmed); the distributor/MOAB price fields are not COGS. |
| Sales performance     | Units, revenue, average order value (AOV) and sell-through by SKU and JSP Category, plus top and bottom movers.                                                                                                                              |
| Traffic funnel        | Impressions → click-through rate (CTR) → views → conversion per listing.                                                                                                                                                                     |
| Promoted Listings ROI | Ad spend versus attributed sales by category and SKU.                                                                                                                                                                                        |
| Seller standards      | Defect rate, late shipment rate and tracking upload rate, with trends.                                                                                                                                                                       |
| Scheduled reports     | Reuse the payouts-report engine: any report can be emailed on a schedule (e.g. weekly sales by category).                                                                                                                                    |

### E. Command Center

- **Today dashboard**: onboarding exceptions, reconciliation issues, failed report runs, yesterday's sales and net, and seller standards status.
- **Alerts**: email when onboarding fails, the Salsify write-back fails, a report fails, or a standards threshold is at risk.
- **Audit log** of every write to eBay and Salsify.

### F. Later / optional

- Rules engine (for example, "if no sale in 120 days, notify me" or "end listings whose Salsify `Inventory Status` = Discontinued").
- Offers to watchers and markdown sales (Sell Negotiation and Sell Marketing APIs).
- Writing performance metrics back to Salsify (units sold, last sale date).
- Accounting export (QuickBooks/Xero).
- Reusing the Salsify mapping engine for other channels, if ever wanted.

---

## 4. API Surface

| Need                         | API                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| eBay auth                    | OAuth 2.0 authorization-code grant; refresh token valid about 18 months, with a re-auth reminder                                                       |
| Create listings              | **Trading API**: `VerifyAddFixedPriceItem`, `AddFixedPriceItem` (including variations)                                                                 |
| Revise / end listings        | **Trading API**: `ReviseFixedPriceItem`, `EndFixedPriceItem`, `GetItem`, `GetMyeBaySelling` / `GetSellerList`                                          |
| Images                       | Trading API `UploadSiteHostedPictures` (eBay Picture Services) from Salsify asset URLs                                                                 |
| Categories & specifics       | **Taxonomy API**: `getItemAspectsForCategory`, `getCategorySuggestions` (helps build the JSP mapping table)                                            |
| Business policies            | **Sell Account API**: shipping, return and payment policies                                                                                            |
| Payouts & transactions       | **Sell Finances API**: `getPayouts`, `getPayout`, `getTransactions`, `getTransactionSummary`                                                           |
| Orders                       | **Sell Fulfillment API**                                                                                                                               |
| Traffic & standards          | **Sell Analytics API**                                                                                                                                 |
| Promoted Listings            | **Sell Marketing API**                                                                                                                                 |
| Compliance                   | **Sell Compliance API**                                                                                                                                |
| Required for production keys | Marketplace Account Deletion notification endpoint                                                                                                     |
| Salsify                      | Products API (read and update properties), Lists API (onboarding smart list), digital assets (image URLs), export runs (bulk loads for reconciliation) |
| Email                        | Postmark, Amazon SES or Resend (SMTP or API)                                                                                                           |

**Volume check:** about 560 orders per month, about 2,300 listings and onboarding in tens per day sit well within default eBay call limits, so no Application Growth Check is needed initially.

---

## 5. Architecture (right-sized)

```
┌──────────────────────────────────────────────┐
│ Web app (Next.js + TypeScript)               │
│ dashboard · onboarding board · listings ·    │
│ reports & schedules · settings               │
└──────────────────────┬───────────────────────┘
                       │
┌──────────────────────▼───────────────────────┐
│ Worker (Node/TypeScript, pg-boss job queue)  │
│ • Salsify smart-list poller → onboarding jobs│
│ • eBay publish + Salsify write-back          │
│ • eBay sync (listings, orders, finances)     │
│ • Scheduled reports (payouts, …) → email     │
│ • Salsify ↔ eBay reconciliation              │
└──────┬───────────────────────────┬───────────┘
       │                           │
┌──────▼──────┐     ┌──────────────▼──────────────┐
│ PostgreSQL  │     │ eBay APIs · Salsify API ·   │
│ (data +     │     │ email provider              │
│  job queue) │     └─────────────────────────────┘
└─────────────┘
```

- **One database, no Redis.** `pg-boss` runs job queues and cron schedules inside Postgres, which is plenty at this volume.
- **Monorepo:** `apps/web`, `apps/worker`, `packages/ebay` (Trading XML + REST clients), `packages/salsify`, `packages/db` (Drizzle), `packages/core` (mapping, validation, reports).
- **Hosting:** a single small container host (Fly.io, Railway or Render) plus managed Postgres (Neon or Supabase). Estimated under $30 per month plus the email provider.
- **Security:** single-user login (passkey or email magic link). eBay and Salsify tokens are encrypted at rest and never logged.
- **Traceability:** each onboarding stores the exact Salsify product version and the eBay request and response.

### Data model (first cut)

`salsify_product` (ID, version, raw JSON, last seen) · `category_mapping` (JSP Category → eBay category) · `shipping_policy_mapping` (eBay Ship Method → policy ID) · `onboarding_job` (state, errors, attempts, Salsify version, eBay item ID) · `listing` (item ID, SKU, status, price, title) · `order` / `order_line` · `payout` · `finance_transaction` · `report_definition` (type, format, columns, window) · `report_schedule` (cron, timezone, recipients) · `report_run` (status, file, sent at, reconciliation result) · `audit_event`

---

## 6. Roadmap

### Phase 0: Foundations & Discovery (weeks 1–2)

- Repo scaffold, CI, database, worker, deploy pipeline.
- eBay developer production keyset, OAuth connect, token storage, and the account-deletion endpoint.
- Salsify client: read products, resolve the onboarding smart list, test-write to a sandbox field.
- **Full Salsify export** → complete `JSP Category` breakdown, field-coverage report, and **Salsify ↔ eBay reconciliation** (the 3,833 vs. 2,301 gap).
- **Exit criteria:** both accounts connected; a reconciliation report listing every mismatch.
- **Status (Dec 2026):** code complete and tested with mocked eBay/Salsify responses. Remaining steps need real credentials: set up the eBay production keyset and account-deletion endpoint, choose hosting and deploy, connect eBay, add the Salsify API token, confirm how to read the smart list through the API, and run `pnpm discovery` on live data. See `docs/SETUP.md`.

### Phase 1: Payouts Report (weeks 2–3) — _first shipped value_

- Finances API sync for payouts and transactions.
- CSV/XLSX generator, email delivery, schedule configuration, run history, resend, and failure alerts.
- **Exit criteria:** the report arrives at the designated address on schedule and the payout totals match Seller Hub.
- **Status (Dec 2026):** built and verified against a real Seller Hub export (payout 7911541132, 713 rows): 709 rows identical, every amount, fee, tax, date, item and address equal. Known cosmetic differences: the order of rows within a day (eBay's order isn't derivable from the API) and the capitalization/format of the buyer name on 4 international-order rows. Emailed through Microsoft Graph every Tuesday at 9:00 AM ET (recipients on the Settings page), tracks which payouts were sent, supports manual resend. Remaining: Microsoft 365 app registration and recipients (`docs/DEPLOY.md` §9). **Payout log:** each completed payout's CSV is kept for download on the Payouts page (12 weeks by default, set on Settings).

### Platform foundation (Dec 2026)

Built on the starter design system (`docs/design-system.md`):

- **Multi-user sign-in:** email and password, invitations and password resets by email (or a copyable link when mail isn't configured), lockout after 5 failed attempts, server-side sessions that end immediately when an account is disabled.
- **Role-based access control:** permissions defined in code and checked on the server by every page, action and API route; roles (built-in Admin / Manager / Viewer plus custom ones) are editable in Admin → Roles; nobody can grant a permission they don't hold; the last Admin is protected.
- **Audit log** of sign-ins, user and role changes, payout sends and downloads, backups and restores.
- **Backup and restore:** nightly encrypted `pg_dump` with 14/8/12 daily/weekly/monthly retention, monthly test restore into a scratch database, one-click restore that first saves the current data, and a command-line fallback. Next step: copy backups off the server (e.g. to cloud storage).

### Phase 2: Salsify → eBay Onboarding (weeks 3–7) — _core_

- Mapping: title/description templates, `eBay Category Number` plus a JSP fallback table, item specifics, images, shipping policy and price gate.
- Validator, exceptions queue, dry run.
- Trading API publish (single and variation listings).
- Salsify write-back (`eBay Item Title`, `eBay ID`, `eBay Status`) with verification.
- Onboarding status board and alerts.
- **Rollout:** dry-run 20 products → publish 5 → publish 50 → turn on auto-publish.
- **Status (Dec 2026):** built and tested against Postgres with mocked eBay and Salsify.
  - Onboarding board, listing page with preview and dry run, and onboarding settings.
  - The worker reads the smart list every 15 minutes (`=list:'<id>'` filter).
  - Each product is its own listing by default. Products can be grouped into one variation listing, including across Salsify parents (some live listings already span two parents, e.g. FROGSA-05 and FROGSA-70).
  - eBay's `UUID` makes a retried publish safe.
  - Approve-then-auto: auto-publish is a setting and is off by default.
  - Remaining:
    - Business policies, ZIP code and the JSP Category → eBay category map in settings.
    - The store's own description HTML, still to be converted into the template.
    - The rollout above, on the live account.
- **Exit criteria:** smart-list products go live and are written back with no manual steps; 95% or more pass validation on the first try.

### Phase 3: Visibility & Listing Health (weeks 8–11)

- Listing sync and the listing grid joined to Salsify.
- Recurring reconciliation with one-click fixes.
- Content refresh (Salsify → existing listings) with a diff preview.
- Sales performance by SKU and JSP Category; seller standards.
- **Time audit:** because the biggest weekly time sink is unknown, the dashboard logs which manual tasks you do. Two weeks of usage plus a short checklist will point Phase 4 at the right target.

### Phase 4: Analytics & Automation (weeks 12–16)

- True P&L (once a COGS source is confirmed), traffic funnel, Promoted Listings ROI.
- More scheduled reports using the payouts engine.
- Rules engine v1 (notify-only, then optional actions) and bulk price edits.

---

## 7. Success Metrics

| Metric                | Target                                                                                    |
| --------------------- | ----------------------------------------------------------------------------------------- |
| Payouts report        | 100% on-time delivery; totals match payouts exactly                                       |
| Onboarding automation | ≥ 95% of smart-list products publish and write back with no manual touch                  |
| Onboarding latency    | Product on the smart list → live on eBay in < 30 min                                      |
| Salsify accuracy      | `eBay Status` / `eBay ID` in Salsify match eBay for 100% of listings after reconciliation |
| Inventory feed safety | 0 quantity writes by the platform after hand-off                                          |

## 8. Risks & Mitigations

| Risk                                         | Mitigation                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Overwriting the inventory feed's quantity    | Quantity is written only at creation; enforced in code and covered by tests                                                     |
| Inventory feed can't see new listings        | Trading API listings (same as Seller Hub); confirm the feed's matching key (item ID vs. SKU) in Phase 0                         |
| Duplicate listings (a retry after a timeout) | Check eBay by SKU (`GetSellerList` / `GetItem` by SKU) before each publish; idempotent jobs; write-back only after confirmation |
| Write-back fails after publish               | Job stays in "Published, not written back" and retries with an alert; the listing is never re-published                         |
| Missing category or specifics data           | Exceptions queue names the exact Salsify field; JSP → eBay mapping table                                                        |
| Localized fields missing `en-US`             | Validation error, never an empty title or description                                                                           |
| Salsify property renamed                     | Startup schema check against the expected property names, with an alert on mismatch                                             |
| eBay refresh token expiry (~18 months)       | Expiry tracked and a reminder emailed 30 days ahead                                                                             |
| Payout email contains financial data         | Send only to allow-listed addresses, over TLS, through a provider with DKIM/SPF; optional password-protected XLSX               |

## 9. Open Questions

**Payouts report**

1. Recipient address(es)?
2. Frequency and window (daily for the prior day, weekly for the prior week, monthly for the prior month)? Which day, time and timezone?
3. Format (CSV or XLSX)? Should the columns match Seller Hub's Payouts report exactly, or is a summary-plus-transaction-detail layout fine?
4. Do you have an email-sending service already (company SMTP, SES), or should I set up a new one?

**Onboarding** 5. Initial quantity: should it come from `Available Inventory`, `JSP Website Property: Qty` or another field? 6. Title: use the existing `Steelman {descriptor} {Part Number}` pattern, or must the platform generate the title and write it back (which is how `eBay Item Title` write-back reads)? 7. Should `eBay: Price Ready = Yes` be required before publishing? 8. Business policies: which return and payment policies apply, and how does `eBay Ship Method` map to your shipping policies? 9. Variations (gloves): which Salsify field holds the variant dimension (size?), and how is the parent linked to its children? 10. How does the inventory feed match listings: by eBay item ID or by SKU (`Part Number`)?

**Analytics** 11. Is there a cost/COGS field in Salsify or the ERP for profit reporting?
