# Setup (Phase 0)

## 1. Local development

Requires Node 22+, pnpm 10 (`corepack enable`), and Docker (or a local PostgreSQL 16).

```bash
pnpm install
cp .env.example .env          # then fill in the values below
docker compose up -d postgres
pnpm db:migrate
pnpm dev:web                  # http://localhost:3000 (HTTP Basic: ADMIN_USER / ADMIN_PASSWORD)
pnpm dev:worker               # nightly sync + reconciliation schedules
```

Generate `TOKEN_ENCRYPTION_KEY` with `openssl rand -base64 32`. Keep it secret and stable: changing
it makes stored eBay tokens unreadable, and you will have to reconnect eBay.

## 2. Salsify

1. In Salsify, create an API token for a user who can read products and lists and edit the
   `eBay ID`, `eBay Item Title` and `eBay Status` properties.
2. Set `SALSIFY_ORG_ID` (the `s-…` ID in your Salsify URL) and `SALSIFY_API_TOKEN`.
3. `SALSIFY_ONBOARDING_LIST_ID` is pre-filled with the onboarding smart list.

## 3. eBay developer account

1. Sign in at <https://developer.ebay.com> and create a **Production** keyset. Copy the App ID
   (`EBAY_CLIENT_ID`) and Cert ID (`EBAY_CLIENT_SECRET`).
2. **Marketplace account deletion** (required before production keys work). Under _Alerts &
   Notifications_:
   - Endpoint: `https://<your-host>/api/ebay/account-deletion`. It must exactly match
     `APP_BASE_URL` + `/api/ebay/account-deletion`.
   - Verification token: a 32–80 character string (`[A-Za-z0-9_-]`). Put the same value in
     `EBAY_DELETION_VERIFICATION_TOKEN`.
   - Click **Send Test Notification**. The app answers eBay's challenge and verifies the signed
     notification.
   - The app must be deployed at a public HTTPS URL before this works.
3. **User tokens → Get a Token from eBay via Your Application → Add eBay Redirect URL.** This
   creates a _RuName_:
   - Auth accepted URL: `https://<your-host>/api/ebay/callback`
   - Put the RuName (not the URL) in `EBAY_RU_NAME`.
4. Open the web app and click **Connect eBay**, then sign in as the seller account. The refresh
   token lasts about 18 months, and the dashboard shows when re-authorization is due.

## 4. Phase 0 discovery report

With Salsify and eBay connected:

```bash
pnpm discovery                # sync Salsify + eBay, reconcile, write out/discovery-YYYY-MM-DD/
pnpm discovery --skip-ebay    # Salsify-only: JSP Category breakdown + field coverage
pnpm discovery --no-sync      # re-run reports on data already in the database
```

The output folder contains:

- `summary.md`
- JSP Category breakdowns (depth 1–3)
- field coverage for eBay-active products
- `reconciliation-issues.csv`, which lists every Salsify ↔ eBay mismatch and its suggested fix

**Nothing is written to Salsify or eBay in Phase 0.** Suggested fixes are only reported.

## 5. Tests

```bash
pnpm test                                                       # unit tests
TEST_DATABASE_URL=postgres://emp:emp@localhost:5432/emp_test pnpm test   # + DB integration tests
```

The integration tests **drop and recreate** the schema in `TEST_DATABASE_URL`. Never point that
variable at a real database.
