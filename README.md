# eBay Management Platform

A personal command center for the eBay store. It onboards Salsify products to eBay automatically, manages listings in bulk, reports true profit, emails scheduled payout reports, and runs automation with safeguards.

- **[docs/PLAN.md](docs/PLAN.md)**: vision, feature map, architecture and roadmap
- **[docs/SETUP.md](docs/SETUP.md)**: local setup, Salsify and eBay credentials, discovery report
- **[docs/DEPLOY.md](docs/DEPLOY.md)**: production deployment (Docker Compose on 10.0.10.106:8022)

## Layout

| Path               | What                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `apps/web`         | Next.js dashboard, eBay OAuth connect/callback, account-deletion endpoint                                 |
| `apps/worker`      | pg-boss jobs: Salsify sync, eBay listing sync, reconciliation, deletion-notice pull; `pnpm discovery` CLI |
| `packages/ebay`    | eBay OAuth, Trading API client, Marketplace Account Deletion helpers                                      |
| `packages/salsify` | Salsify REST client, property names, product normalization                                                |
| `packages/db`      | Drizzle schema, migrations, encrypted token store                                                         |
| `packages/core`    | Pure logic: reconciliation, category breakdown, field coverage, crypto, CSV                               |
| `packages/config`  | Environment validation                                                                                    |

## Commands

```bash
pnpm dev:web | pnpm dev:worker | pnpm discovery
pnpm test | pnpm typecheck | pnpm lint | pnpm format
pnpm db:generate | pnpm db:migrate
```
