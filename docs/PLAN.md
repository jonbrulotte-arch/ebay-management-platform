# eBay Management Platform: Vision & Plan

> Working name: **Ledgerline** (placeholder, rename freely)
> Status: Draft v0.2, December 2026 (Salsify as content source; AI features out of scope)

## 1. Vision

A single command center for running an eBay business: one place to **publish Salsify product content to eBay automatically**, **keep them healthy**, **see what's actually making money**, and **automate the busywork**.

The big bet is that most seller tools stop at listing and repricing. We go further and answer the questions sellers actually care about:

- *What did I really make on that sale, after fees, shipping, ads, returns and cost of goods?*
- *Which listings are dead weight, and what should I do with them?*
- *What should I source next, and what should I charge for it?*
- *What needs my attention today?*

### Guiding principles

1. **Profit, not revenue.** Every number reconciles to eBay payouts and includes true cost.
2. **Salsify owns content; eBay owns marketplace state.** Titles, descriptions, attributes and images come from Salsify. Price, quantity and listing status are managed here and pushed to eBay. Content is never hand-edited on eBay, where it would drift.
3. **Automation with guardrails.** Every automated action is previewable, logged and reversible, and has limits (for example, "never reprice below cost + 15%").
4. **eBay is the source of truth.** We sync from eBay rather than fighting it. Two-way edits are idempotent and the system handles conflicts.
5. **No AI in scope.** Every output is deterministic and rule-based, so it can be explained and audited.
6. **Built for one seller first, many later.** The architecture is multi-tenant from day one, but we ship for a single power user.

---

## 2. Feature Map

### A. Listing Onboarding (Salsify → eBay pipeline)
| Feature | Description |
|---|---|
| Salsify connection | Connect with a Salsify API token (org-scoped). Read products, properties, digital assets and lists. |
| Product sync | Initial full load through Salsify export runs, then incremental sync of changed products (polling by updated time, or Salsify webhooks/channel publishes where available). |
| Listing eligibility | Choose which Salsify products go to eBay: by a Salsify list, a property flag (for example, `eBay Ready = Yes`) or a workflow status. |
| Category mapping | Rules map a Salsify property (product type or category) to an eBay leaf category. Unmapped products go to a mapping queue. |
| Attribute mapping | Salsify properties map to eBay item specifics (aspects), with value transforms (unit conversion, enumeration lookups, concatenation). Required and recommended aspects come from the Taxonomy API, so gaps are flagged. |
| Title & description templates | Deterministic templates such as `{Brand} {Product Name} {Size} {Color}`, with an 80-character check. HTML description templates are filled from Salsify fields. |
| Images | Salsify digital asset URLs are uploaded through the eBay Media API. Asset order and the main image follow Salsify. |
| Identifiers & catalog | GTIN/UPC/MPN/brand come from Salsify. Optional exact-match EPID lookup by GTIN through the Catalog API. |
| Variations | Salsify parent/child products map to eBay inventory item groups (multi-variation listings), with variant aspects such as size and color. |
| Validation & preview | A pre-publish validator covers missing required aspects, bad values, image count, title length and policy assignment. The preview shows the listing as it will appear on eBay. |
| Publish queue | A status board (Synced → Mapped → Valid → Ready → Published → Error). Publishing works one by one or in bulk, with scheduling and staggering. |
| Change propagation | When content changes in Salsify, the affected live eBay listings update automatically. A diff view shows what changed and when. |
| Business policies & pricing | Shipping, return and payment policies are assigned per category or rule. Price and quantity come from Salsify, a price list or inventory feed, or are set here (to be decided). |
### B. Listing Management
| Feature | Description |
|---|---|
| Unified listing grid | Fast, filterable spreadsheet-style grid of all active, unsold and ended listings with inline edits. |
| Bulk editor | Find and replace in titles, mass price changes (%, $ or formula), bulk policy swaps, and bulk end or relist. |
| Listing health score | Scores each listing on missing specifics (often a Salsify data gap), image count, title keyword strength, price against market, and compliance flags. |
| Stale inventory engine | Flags listings with no views or sales in N days and suggests an action: markdown, relist, promote, send offers or bundle. |
| Repricing rules | Rule-based repricing with floors and ceilings (for example, "drop 5% every 14 days, floor at cost + 20%"). |
| Offers to watchers | Automated, rule-driven Send Offer campaigns through the Negotiation API. |
| Relist / sell-similar automation | Automatically relist unsold items, optionally refreshing the price or re-pulling content from Salsify. |
| Inventory & SKU tracking | Cost of goods, source, acquisition date, storage bin location and quantity, including multi-quantity items. |
| Compliance watch | Surfaces policy violations and listing-quality recommendations from eBay's Compliance and Recommendation APIs. |

### C. Orders & Fulfillment
| Feature | Description |
|---|---|
| Order inbox | Awaiting shipment, shipped, delivered and problem orders, each with an SLA countdown against handling time. |
| Pick lists & packing slips | Sorted by bin location. |
| Shipping labels | eBay labels or a third-party carrier integration, plus batch printing. |
| Returns & cases | Return requests and INAD/INR cases in one queue, with response templates. |
| Buyer messages | Unified inbox with reply templates (merge fields from the order and Salsify product data) and an "awaiting reply" SLA. |
| Feedback automation | Leave positive feedback automatically on payment or delivery, and alert on negative or neutral feedback. |

### D. Analytics (the differentiator)
| Area | Metrics |
|---|---|
| **True P&L** | Revenue, final value fees, ad fees, shipping cost, refunds, COGS and net profit, per order, SKU, category and month. Reconciled to eBay payouts. |
| **Sales performance** | Gross merchandise value (GMV), units, average order value (AOV), sell-through rate, days-to-sell distribution and sales velocity by category. |
| **Traffic funnel** | Impressions → click-through rate → views → conversion, per listing (from the eBay Traffic Report). |
| **Promoted Listings ROI** | Ad spend versus attributed sales, return on ad spend (ROAS), incremental-lift estimate, and break-even ad rate per item. |
| **Inventory analytics** | Aging buckets (0–30, 31–90, 91–180, 180+ days), capital tied up in stock, dead-stock value and turnover. |
| **Sourcing analytics** | ROI by source (thrift store, auction, wholesale), best categories per dollar spent, and buy-cost guidance. |
| **Seller standards** | Defect rate, late shipment rate, cases closed without resolution, tracking upload rate and trend against thresholds. |
| **Buyer insights** | Repeat buyers, geography heatmap, return rate by category. |
| **Market intelligence** | Price trends for your categories, competitor listing counts, and seasonality curves. |
| **Taxes & exports** | 1099-K reconciliation, sales-tax collected by eBay, and accountant-ready CSV/QuickBooks export. |
| **Goals & forecasting** | Monthly targets, run-rate projections and a cash-flow forecast from pending payouts. |

### E. Command Center & Automation
- **Today dashboard**: Salsify sync errors and unmapped products, orders to ship, messages to answer, offers to review, stale listings, standards at risk, and yesterday's profit.
- **Rules engine**: "When X, do Y" automations (for example, "when a listing hits 60 days with fewer than 20 views, reduce price 10% and send offers to watchers"), with dry-run mode and an audit log.
- **Report builder**: saved custom reports (choose dimensions, metrics and filters), scheduled email delivery and CSV export.
- **Content quality report**: which Salsify products are blocked from eBay and which properties are missing, to share with the content team.
- **Alerts**: email, push, SMS or Slack for things like a sale, a case opened, a standards drop or a price undercut.

### F. Dream-big extensions (later phases)
- **Multi-account**: manage several eBay stores and marketplaces (US, UK, DE and others) with currency normalization.
- **Cross-listing**: reuse the same Salsify mapping engine for other channels (Amazon, Walmart, Shopify), with inventory sync across channels.
- **Team mode**: roles for listers, shippers and accountants, with per-user productivity metrics.
- **Write-back to Salsify**: push eBay item IDs, listing URLs, status and sales metrics back into Salsify properties, so the content team sees performance.
- **Public API & webhooks** for power users.
- **SaaS offering**: billing, onboarding and a multi-tenant admin area, if this grows beyond personal use.

---

## 3. eBay API Surface

| Need | eBay API |
|---|---|
| Auth | OAuth 2.0 authorization-code grant (user tokens with refresh tokens valid about 18 months) |
| Create / update listings | **Sell Inventory API** (inventory items, offers, inventory locations, publish) |
| Legacy listings / gaps | **Trading API** (GetMyeBaySelling, ReviseItem, member messages); needed for listings not created through the Inventory API |
| Business policies | **Sell Account API** (fulfillment, return and payment policies; programs) |
| Categories & specifics | **Taxonomy API** (category suggestions, item aspects) |
| Product matching | **Catalog API** |
| Images / video | **Media API** |
| Orders & shipping | **Sell Fulfillment API**, **Sell Logistics API** (labels, where available) |
| Payouts, fees, transactions | **Sell Finances API** (the foundation of True P&L) |
| Traffic & standards | **Sell Analytics API** (traffic report, seller standards profile, customer service metrics) |
| Promoted Listings | **Sell Marketing API** (campaigns, ads, reports, item promotions/markdowns) |
| Offers to watchers | **Sell Negotiation API** |
| Returns & cases | **Post-Order API** |
| Listing quality / violations | **Sell Compliance API**, **Sell Recommendation API** |
| Bulk operations | **Sell Feed API** (bulk inventory/order reports, LMS feeds) |
| Market comps (active) | **Browse API** |
| Market comps (sold) | **Marketplace Insights API** (restricted; requires approval, so build a fallback) |
| **Listing content source** | **Salsify API**: products, properties, digital assets, lists, export runs |
| Real-time events | **Notification API** plus Trading API Platform Notifications |
| Compliance requirement | Marketplace Account Deletion/Closure notification endpoint (**mandatory** for a production keyset) |

**Constraints to design around**
- Per-API daily call limits: use a central rate-limit budgeter, prefer bulk Feed API reports and webhooks over polling, and request a limit increase through eBay's Application Growth Check once usage is proven.
- Mixed listing origins: Inventory API listings and Seller Hub or Trading API listings behave differently. We need a migration path (`bulkMigrateListing`) or dual handling.
- Sold-price data access is restricted, so pricing must degrade gracefully (active comps, our own sales history, manual comps).
- Salsify API rate limits and export latency: use export runs for bulk loads and incremental pulls for changes, and cache digital assets in our object storage.
- Salsify property names and values are organization-specific, so the mapping layer must be fully configurable rather than hard-coded.

---

## 4. Architecture

```
                ┌─────────────────────────────────────────────┐
                │  Web app (Next.js, React, TanStack Table)   │
                │  + Mobile PWA (camera intake)               │
                └───────────────┬─────────────────────────────┘
                                │ tRPC / REST
                ┌───────────────▼─────────────────────────────┐
                │  API service (Node/TypeScript)              │
                │  auth · listings · orders · analytics · map │
                └──┬──────────────┬───────────────┬───────────┘
                   │              │               │
     ┌─────────────▼───┐  ┌───────▼───────┐  ┌────▼───────────────┐
     │ PostgreSQL      │  │ Redis         │  │ Object storage     │
     │ (OLTP + rollups)│  │ queues, cache │  │ (S3/R2: assets)    │
     └─────────────▲───┘  └───────▲───────┘  └────────────────────┘
                   │              │
     ┌─────────────┴──────────────┴──────────────────────────────┐
     │ Workers (BullMQ)                                           │
     │  • eBay sync (incremental + full reconcile)                │
     │  • Webhook ingestion (Notification API)                    │
     │  • Feed API bulk jobs  • Repricing / rules engine          │
     │  • Analytics rollups   • Salsify sync + mapping/publish    │
     │  • Rate-limit budgeter (per API, per account)              │
     └───────────────────────────┬───────────────────────────────┘
                                 │
                   ┌─────────────▼─────────────┐
                   │ eBay APIs · Salsify API · │
                   │ carriers · email/push     │
                   └───────────────────────────┘
```

**Stack recommendation**
- **Language:** TypeScript end to end (pnpm/Turborepo monorepo: `apps/web`, `apps/worker`, `packages/ebay-sdk`, `packages/salsify-sdk`, `packages/db`, `packages/core`).
- **DB:** PostgreSQL with Drizzle ORM. Raw eBay payloads are stored as JSONB alongside normalized tables, so we can reprocess history when logic changes. Add TimescaleDB or a ClickHouse sidecar only if analytics volume demands it.
- **Queue:** BullMQ on Redis, with idempotent jobs keyed by eBay IDs.
- **Salsify integration:** a `packages/salsify-sdk` client and a mapping engine in `packages/core`. Store raw Salsify product JSON for each version, so any listing can be traced back to the exact content it was built from.
- **Auth:** our own app login (passkeys/email) plus linked eBay accounts. eBay tokens are encrypted at rest with a KMS key.
- **Hosting:** start simple: Vercel or Fly.io for the web app, Fly or Railway for workers, managed Postgres (Neon or Supabase) and Upstash Redis. Containerized, so moving to AWS later is trivial.
- **Observability:** Sentry, structured logs, a dashboard of the API call budget, and an audit log table for every write made to eBay.

### Core data model (first cut)
`account` · `salsify_connection` · `salsify_product` (raw JSON, version, updated_at) · `category_mapping` · `attribute_mapping` · `template` · `ebay_connection` (tokens, marketplace) · `inventory_item` (SKU, COGS, source, bin, acquired_at) · `listing` (eBay item ID, offer ID, status, price history) · `listing_snapshot` (daily price, views, impressions, watchers) · `order` / `order_line` · `transaction` (from Finances API: fees, ad fees, shipping, refunds) · `payout` · `return_case` · `message` · `campaign` / `ad_metric_daily` · `rule` / `rule_run` / `audit_event` · `publish_job` (pipeline state, validation errors) · `asset`

**Key analytics primitive:** `sale_economics` is one row per order line with gross, each fee type, shipping cost, ad cost, refund, COGS and net. Every P&L view rolls up from it.

---

## 5. Roadmap

### Phase 0: Foundations (weeks 1–2)
- Monorepo scaffold, CI, linting, test harness, environments.
- eBay developer keyset (sandbox and production), OAuth connect flow, token refresh, encrypted storage.
- Marketplace account deletion endpoint, required for production keys.
- `ebay-sdk` package: typed clients, retry/backoff, rate-limit budgeter, request audit logging.
- **Exit criteria:** connect a real account and pull a list of active listings.

### Phase 1: See Everything (weeks 3–6) — *read-only MVP*
- Full and incremental sync of listings, orders, transactions and payouts.
- Unified listing grid with filters and search.
- Order inbox (read-only).
- **True P&L v1:** fees, shipping and ads from the Finances API, plus COGS entry (inline and through CSV).
- Today dashboard v1, plus the traffic report and seller-standards widgets.
- **Exit criteria:** "What did I net last month?" matches the eBay payouts to the penny.

### Phase 2: Act on It (weeks 7–10) — *listing management*
- Inline and bulk edits (price, quantity, title, policies) with preview, audit log and undo where possible.
- Listing health score and stale-inventory report.
- Relist, end and sell-similar actions.
- Handling for both Trading API listings and Inventory API listings, plus an optional migration path.
- **Exit criteria:** a 200-listing price change is done in under 2 minutes, fully logged.

### Phase 3: Salsify Onboarding Pipeline (weeks 11–15)
- Salsify connection, full and incremental product sync, digital asset caching.
- Mapping UI: categories, attributes (with transforms) and title/description templates, driven by Taxonomy API aspect requirements.
- Validator, preview, publish queue and bulk publish through the Inventory API, including variation groups.
- Change propagation from Salsify to live listings, with a diff history.
- Content quality report (blocked products, missing properties).
- **Exit criteria:** an eligible Salsify product is live on eBay within 15 minutes with no manual steps, and Salsify content edits reach eBay automatically.

### Phase 4: Automate (weeks 16–20)
- Rules engine (triggers, conditions, actions), dry-run mode, run history.
- Repricing rules with cost floors; offers-to-watchers campaigns; markdown sales.
- Webhook-driven real-time updates (sales, cases, messages).
- Alerts (email, push, Slack).
- Feedback automation.

### Phase 5: Deep Analytics (weeks 21–26)
- Promoted Listings ROI and break-even ad rates.
- Inventory aging and capital tied up in stock; sourcing ROI by source.
- Seasonality and market price trends.
- Tax and accounting exports (CSV, QuickBooks/Xero).
- Custom report builder with scheduled delivery.
- Optional write-back of eBay status and metrics to Salsify.
- Forecasting: run-rate, goals and cash flow.

### Phase 6+: Expand
- Messages and returns inbox with templates; shipping labels and pick lists.
- Multi-account and multi-marketplace.
- Cross-listing to other channels.
- Sourcing scanner mobile app.
- Team roles, and SaaS packaging if desired.

---

## 6. Success Metrics
| Metric | Target |
|---|---|
| Salsify → eBay automation | ≥ 95% of eligible products publish with no manual touch |
| Content freshness | Salsify edits live on eBay within 15 min |
| P&L accuracy | Matches eBay payouts to within $0.01 per payout |
| Weekly time saved | ≥ 5 hours per week for a 500-listing seller |
| Stale inventory | −30% aged (90+ day) listings within 3 months |
| Sync freshness | Orders < 2 min via webhooks; listings < 15 min |
| Automation safety | 0 unintended price changes below the floor |

## 7. Risks & Mitigations
| Risk | Mitigation |
|---|---|
| API rate limits | Central budgeter, Feed API bulk reports, webhooks, Application Growth Check |
| Restricted sold-data access | Apply early; fall back to active comps and your own sales history |
| Destructive bulk edits | Previews, dry runs, floors, audit log, snapshot before every write, staged rollout (10 items → all) |
| Trading vs. Inventory API split | Abstraction layer in `ebay-sdk`; opt-in migration |
| Incomplete or mismatched Salsify data | Pre-publish validation against Taxonomy aspects; mapping queue; content quality report for the content team |
| Salsify schema changes (renamed or removed properties) | Mapping health checks on every sync; alert on unmapped or missing properties |
| Content overwrite conflicts | Salsify always wins for content; manual eBay-side edits are detected and flagged |
| eBay policy compliance (API License Agreement, data retention) | Honor account deletion notices, don't resell eBay data, keep user data per policy |
| Token security | KMS encryption, least-privilege scopes, rotation, no tokens in logs |

## 8. Open Questions (to shape priorities)
1. **Seller profile:** roughly how many active listings and SKUs, and how many sales per month? What are the main categories?
2. **Salsify setup:** which properties hold eBay-relevant content? Is there already an eBay channel or product type in Salsify, and how are products flagged as ready for marketplaces?
3. **Price and quantity:** where do they live today (Salsify, an ERP or WMS, a spreadsheet)? This decides whether we pull them or manage them here.
4. **Variations:** are products modeled as parent/child in Salsify?
5. **Existing listings:** are current eBay listings created in Seller Hub, a third-party tool, or the API? Do they need to be linked to Salsify products (by SKU or GTIN)?
6. **Accounts:** one eBay account and one marketplace for now, or several?
7. **Write-back:** should eBay status and performance data flow back into Salsify?
8. **Hosting and budget:** any preferences or constraints?
