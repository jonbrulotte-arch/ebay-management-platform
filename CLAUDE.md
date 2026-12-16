# eBay Management Platform

Multi-user platform for the JS Products eBay store: Salsify ↔ eBay reconciliation, the payout
report and log, and (next) listing onboarding from Salsify. No AI features. See `docs/PLAN.md`.

## Design system: "Sympl UI"

The UI MUST match the SymplPM look, feel and UX patterns. The full reference is
`docs/design-system.md`. The components in `apps/web/components/ui/` and
`apps/web/components/layout/` are the canonical implementations: use them as they are, and extend
rather than restyle them. `apps/web/components/page.tsx` has the standard page frame and table
pieces; `apps/web/components/form.tsx` has labels, alerts and submit buttons.

## Architecture

- **Monorepo:** pnpm workspace. `apps/web` (Next.js), `apps/worker` (pg-boss jobs and CLIs),
  `packages/*` (TypeScript source, imported directly; add new ones to `transpilePackages` in
  `apps/web/next.config.ts` and to the `COPY …/package.json` list in the `Dockerfile`).
- **Framework:** Next.js 16 (App Router, Turbopack, `proxy.ts` instead of middleware), React 19.
- **Database:** PostgreSQL 16 via Drizzle (`packages/db/src/schema.ts`; `pnpm db:generate` makes
  a migration, which runs on deploy).
- **Auth:** `@emp/auth`: email + password (scrypt), sessions stored in the database by SHA-256 of
  the cookie, invitations and password resets by one-time links.
- **RBAC:** permissions are defined in code (`packages/auth/src/permissions.ts`); roles in the
  database are named sets of them. Admin always has every permission.
- **Styling:** Tailwind CSS v4 (no tailwind.config; `globals.css` uses `@import 'tailwindcss'`).
- **UI primitives:** Radix UI + class-variance-authority + tailwind-merge. **Icons:** Lucide React
  (`h-5 w-5 shrink-0` in nav, `h-4 w-4` in buttons). **Font:** Geist via the `geist` package.
- **Email:** Microsoft Graph (`@emp/mail`). **Backups:** `@emp/backup` (encrypted `pg_dump`).

## Key conventions

- Every page under `apps/web/app/(app)/` is signed-in and wrapped by AppShell. Each page calls
  `requireUser('<permission>')`; each server action and API route calls `assertPermission` or
  checks `currentUser()` itself. Hiding a menu item is not access control.
- A new permission goes in `PERMISSIONS`, and in `DEFAULT_ROLES` for Manager/Viewer if they should
  have it. Nobody may grant a permission they don't hold (see the Users and Roles actions).
- Record changes people make in the audit log (`audit()` from `@emp/auth`).
- Public routes are listed in `apps/web/proxy.ts`; everything else needs a session cookie.
- Use `cn()` from `@/lib/utils` for className merging. Primary colour is **blue-600**.
- Sidebar: gray-900 background, blue-600 active item, gray-300 inactive text. An item is active on
  an exact match or a child route, never a plain prefix. Content: gray-50; white cards, gray-200
  borders. Text: gray-900 headings, gray-700 body, gray-500 secondary, gray-400 placeholder.
- Forms use Input and Textarea; Dialogs use `DialogContent`; Badges use the semantic variants.
- Tables: white, gray-200 borders, gray-50 header row, text-sm, left-aligned (numbers right).
- A client component must not export helpers that server components call (e.g. `buttonVariants`
  lives in `button-variants.ts` for that reason).
- Never log or print secrets, tokens or buyer PII. Never commit `.env` files.

## Commands

```bash
pnpm test | pnpm typecheck | pnpm lint | pnpm format
TEST_DATABASE_URL=postgres://emp:emp@localhost:5432/emp_test pnpm test   # with DB integration tests
pnpm --filter @emp/web build
```

Run `pnpm typecheck` without `-s` and check its exit code.

## Important: Next.js 16

@AGENTS.md
