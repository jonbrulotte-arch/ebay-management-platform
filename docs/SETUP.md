# Setup (Phase 0)

## 1. Local development

Requires Node 22+, pnpm 10 (`corepack enable`), and Docker (or a local PostgreSQL 16).

```bash
pnpm install
cp .env.example .env          # then fill in the values below
docker compose up -d postgres
pnpm db:migrate
pnpm dev:web                  # http://localhost:3000
pnpm dev:worker               # nightly sync, reconciliation, payout log and backup schedules
pnpm --filter @emp/worker users create-admin --email you@example.com   # prints a link to set your password
```

Backups need the PostgreSQL 16 client tools (`pg_dump`, `pg_restore`, `psql`) on your PATH; they are
written to `BACKUP_DIR` (default `./backups`).

Generate `TOKEN_ENCRYPTION_KEY` with `openssl rand -base64 32`. Keep it secret and stable: changing
it makes stored eBay tokens unreadable, and you will have to reconnect eBay.

## 2. Salsify

1. In Salsify, create an API token for a user who can read products and lists and edit the
   `eBay ID`, `eBay Item Title`, `eBay Status`, `eBay URL` and `eBay Launch Date` properties.
2. Set `SALSIFY_ORG_ID` (the `s-…` ID in your Salsify URL) and `SALSIFY_API_TOKEN`.
3. `SALSIFY_ONBOARDING_LIST_ID` is pre-filled with the onboarding smart list.
4. **Write access for launched listings.** When a listing goes live, the platform writes its eBay ID,
   title, status, URL and launch date to the product in Salsify, using `SALSIFY_API_TOKEN`. If the
   token's Salsify user is an org admin, nothing more is needed. Otherwise, in Salsify, give that
   user's role edit rights on those five properties. A listing whose write-back fails shows
   "Salsify update pending" on the board and retries every 15 minutes.

**Warehouse inventory (optional).** To ship each listing from the warehouse with the most stock,
set `MANGO_DB_HOST`, `MANGO_DB_PORT` (default 3306), `MANGO_DB_USER`, `MANGO_DB_PASSWORD` and
`MANGO_DB_NAME` (default `product_management`). Use a MySQL user that can only `SELECT` from
`current_inventory`. The server running the platform must be able to reach the MySQL server.

On the production server, MySQL (on ecomdbsvr) is reached through the `mango-db-tunnel` systemd
SSH tunnel. Its usual forward, `127.0.0.1:3307`, can't be reached from containers, so the tunnel
also listens on Docker's bridge address, `172.17.0.1:3307`. Containers reach that address as
`host.docker.internal`, which `deploy/docker-compose.yml` maps; the rest of the network can't.
Set `MANGO_DB_HOST=host.docker.internal` and `MANGO_DB_PORT=3307`.

## 3. eBay developer account

eBay needs two public HTTPS endpoints: the Marketplace Account Deletion endpoint and the OAuth
"auth accepted URL". In production these are served by the Cloudflare relay Worker in
`apps/relay`, so the platform itself stays on your LAN. For the full eBay developer portal setup,
see **[DEPLOY.md](DEPLOY.md) §5–6**.

For local development against the relay, run it with `pnpm --filter @emp/relay dev`. That needs
`apps/relay/.dev.vars` containing `RELAY_PULL_TOKEN` and `EBAY_DELETION_VERIFICATION_TOKEN`.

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
