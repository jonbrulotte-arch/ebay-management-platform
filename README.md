# eBay Management Platform

A personal command center for the eBay store. It onboards Salsify products to eBay automatically, manages listings in bulk, reports true profit, emails scheduled payout reports, and runs automation with safeguards.

- **[docs/PLAN.md](docs/PLAN.md)**: vision, feature map, architecture and roadmap
- **[docs/SETUP.md](docs/SETUP.md)**: local setup, Salsify and eBay credentials, discovery report
- **[docs/DEPLOY.md](docs/DEPLOY.md)**: production deployment (Docker Compose on 10.0.10.106:8022)

## Layout

| Path               | What                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| `apps/web`         | Next.js app: sign-in, dashboard, payouts log, admin (users, roles, backups, audit), eBay OAuth         |
| `apps/worker`      | pg-boss jobs (syncs, reconciliation, payout report and log, backups); `users`, `backup` and other CLIs |
| `packages/auth`    | Users, roles and permissions (RBAC), sessions, invitations and password resets                         |
| `packages/backup`  | Encrypted `pg_dump` backups, test restores, restore and retention                                      |
| `packages/payouts` | Payout report: build, email and keep each payout's CSV                                                 |
| `packages/ebay`    | eBay OAuth, Trading, Finances, Fulfillment and Account API clients, payout CSV builder                 |
| `packages/mail`    | Microsoft Graph mail                                                                                   |
| `packages/salsify` | Salsify REST client, property names, product normalization                                             |
| `packages/db`      | Drizzle schema, migrations, encrypted token store                                                      |
| `packages/core`    | Pure logic: reconciliation, category breakdown, field coverage, crypto, CSV                            |
| `packages/config`  | Environment validation                                                                                 |

The UI follows the Sympl design system: see [docs/design-system.md](docs/design-system.md) and
[CLAUDE.md](CLAUDE.md).

## Commands

```bash
pnpm dev:web | pnpm dev:worker | pnpm discovery
pnpm test | pnpm typecheck | pnpm lint | pnpm format
pnpm db:generate | pnpm db:migrate
```
