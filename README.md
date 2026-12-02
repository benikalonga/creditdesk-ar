# CreditDesk

**Offline-first accounts receivable and credit control** for distributors and service companies
whose credit controllers and sales-admin clerks work across branches. Invoices, receipts,
promises to pay and credit notes are captured offline; credit checks, cash application and the
dunning run are re-validated on the server so exposure is never understated.

## Features

* **Credit check on every invoice** - exposure = open invoices − unapplied cash + new invoice.
  An invoice is blocked when the customer is on hold, over limit or has items more than 60 days
  overdue; only a `CREDIT_MANAGER` may override, and the override and its reason are stored on
  the invoice.
* **Cash application** - receipts are applied oldest-due-first (or by explicit remittance
  allocations); surplus stays as unapplied cash on account and can be applied later. A database
  `CHECK` guarantees open amounts stay between 0 and the invoice amount.
* **Credit notes** with reason codes; clerks may credit up to 5 % of an invoice, larger credits
  need a credit manager.
* **Historical ageing** - the server's aged trial balance replays dated allocations, so it is
  correct for any past date, not only today. The offline dashboard shows the same five buckets
  (current, 1-30, 31-60, 61-90, 90+).
* **Dunning engine** (`packages/shared/src/receivables.ts`) - four configurable levels; escalate
  only above the last letter, minimum 7-day gap, silence while an unbroken promise to pay covers
  the overdue amount, automatic credit hold from level 3, and the cycle restarts once arrears are
  cleared. Letters are numbered gap-free per company.
* **Promises to pay** - one open promise per customer; the dunning run marks due promises `KEPT`
  or `BROKEN` from receipts actually received in the promise window.
* **Countback DSO** report over the last 12 months of sales.

## Domain commands

| Command | Rules enforced server-side |
| --- | --- |
| `customer.upsert` | credit manager, opaque `CUST_` code, optimistic version |
| `customer.hold` | credit manager, reason required, optimistic version |
| `invoice.issue` | credit check (hold / limit / severe arrears) or manager override with reason, unique number |
| `receipt.record` | allocations belong to the customer and never exceed open amounts |
| `receipt.applyUnapplied` | oldest-due-first application of cash on account |
| `creditNote.issue` | ≤ open amount; > 5 % of the invoice needs a credit manager |
| `promise.record` | future date, one open promise per customer |
| `dunning.run` | settles promises, issues next letters, applies holds |

## Data model (MariaDB)

`companies` → `customers` → `invoices` (`open_amount` with `CHECK`) ← `allocations` (from
`receipts` *or* `credit_notes`, enforced by `CHECK`); `promises`; `dunning_letters`.

## Sync scope

`X-Sync-Scope` = one or more **company codes** (e.g. `CO_001`). Roles: `AR_CLERK`, `CREDIT_MANAGER`.

## Tech stack

| Layer | Choice |
| --- | --- |
| Language | TypeScript (strict) end to end |
| Web client | React 18, React Router, Vite, `vite-plugin-pwa` (Workbox) |
| Offline store | IndexedDB via Dexie (`dexie-react-hooks` live queries) |
| API | Node.js 20+, Express, Zod validation |
| Database | MariaDB 10.6+ (InnoDB, utf8mb4) via the official `mariadb` connector |
| Tests | Vitest (pure domain logic in `packages/shared`) |
| Tooling | npm workspaces, `tsx` for dev, `tsup` for server builds. **No Docker required.** |

## Offline-first sync model

```
 ┌──────────── Browser / PWA ─────────────┐          ┌──────────── API (Express) ────────────┐
 │ React UI ──reads──▶ IndexedDB (Dexie)  │          │ POST /api/sync/push                    │
 │    │                     ▲             │  push    │   for each command (in order):         │
 │    └─ command ─▶ outbox ─┼─────────────┼────────▶ │   • idempotency check (mutationId)     │
 │       (+ optimistic row) │             │          │   • Zod validation + domain rules      │
 │                          │  pull       │          │   • write rows in ONE transaction      │
 │       change log ────────┴─────────────┼◀──────── │   • append snapshots to change log     │
 └────────────────────────────────────────┘          │ GET /api/sync/pull?since=<seq>         │
                                                     └──────────────── MariaDB ───────────────┘
```

* **Commands, not row diffs.** The client queues intent (`entity.op` + payload) in an outbox. The
  server is the source of truth and re-validates every command against current state, so
  business invariants hold even when devices were offline for days.
* **Exactly-once.** Every command carries a client-generated UUID `mutationId`; replays return the
  stored result (`sync_mutations` table), so flaky networks never double-post.
* **Optimistic UI.** Screens write a provisional row flagged `_pending` in the same Dexie
  transaction as the outbox entry. The authoritative snapshot from the change log replaces it.
* **Rejections are visible.** A command that breaks a rule is marked `rejected`/`conflict` and shown
  on the **Sync** screen where the operator can retry or discard it (discard removes the
  optimistic row).
* **Partitioned pull.** Change-log rows carry an optional `scope` (see below); a device only
  pulls the partitions listed in its `X-Sync-Scope` header.
* **Resilient loop.** Sync runs on start, on `online`/`visibilitychange`, every 15 s, with
  exponential backoff (max 5 min) on failure. The service worker precaches the app shell and
  never caches `/api` traffic.

## Getting started (no Docker)

Prerequisites: **Node.js ≥ 20.11** and a local or remote **MariaDB ≥ 10.6** server.

```bash
# 1. install all workspaces
npm install

# 2. configure the API (replace every CAPITALISED placeholder)
cp apps/server/.env.example apps/server/.env

# 3. create the database (if needed) and apply migrations
npm run db:migrate

# 4. load demo reference data (placeholders only, no real data)
npm run db:seed

# 5. start API (http://localhost:4000) + web app (http://localhost:5173)
npm run dev
```

The MariaDB user configured in `.env` needs `CREATE`, `ALTER`, `INDEX`, `SELECT`, `INSERT`,
`UPDATE`, `DELETE` on the `creditdesk` schema (plus `CREATE` on the server the first time, if the
migrator should create the database for you).

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | API with hot reload (`tsx watch`) + Vite dev server with `/api` proxy |
| `npm run build` | Bundles the API to `apps/server/dist` and the PWA to `apps/web/dist` |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm test` | Vitest unit tests for the domain rules |
| `npm run db:migrate` | Applies `apps/server/migrations/*.sql` in order (checksummed) |
| `npm run db:seed` | Inserts placeholder reference data and publishes it to the change log |

Production: `npm run build`, then `node apps/server/dist/index.js` behind your reverse proxy,
and serve `apps/web/dist` as static files (with `/api` proxied to the Node process).

## Identity & security

This repository intentionally contains **no passwords, API keys, tokens or personal data**.

* The API expects to run **behind an identity-aware gateway** (OIDC proxy, mTLS, etc.) that
  verifies the user and injects `X-Actor-Id`, `X-Actor-Roles` and `X-Sync-Scope` from trusted
  claims. The web app's *Settings* screen lets you set these values for local development only.
* Records reference people and places by opaque codes (e.g. `OPERATOR_001`, `CUSTOMER_REF`).
  Any field that could hold personal data in a real deployment is represented by a
  CAPITALISED placeholder such as `ORG_NAME`, `CONTACT_PHONE` or `SITE_ADDRESS`.
* All configuration lives in `apps/server/.env` (git-ignored); `.env.example` only holds
  placeholders.
* Helmet security headers, strict CORS allow-list, 1 MB JSON body limit, parameterised SQL
  everywhere, and an append-only command log (`sync_mutations`) that doubles as an audit trail.

## Repository layout

```
.
├── apps/
│   ├── server/                 # Express API
│   │   ├── migrations/         # Versioned MariaDB DDL (001_sync_core.sql, 002_*.sql…)
│   │   └── src/
│   │       ├── db/             # pool, migrator, seed
│   │       ├── domain/         # command handlers (business rules, transactions)
│   │       ├── http/           # request context, error mapping
│   │       ├── routes/         # read-only/report endpoints
│   │       └── sync/           # push/pull engine + command registry
│   └── web/                    # React PWA
│       └── src/
│           ├── db/             # Dexie schema (local mirror + outbox)
│           ├── sync/           # sync manager, session headers
│           ├── pages/          # screens
│           └── components/
├── packages/
│   └── shared/                 # Zod schemas + pure domain logic used by both sides (unit-tested)
├── .github/workflows/ci.yml    # typecheck, test, build
└── LICENSE                     # MIT
```

## License

[MIT](./LICENSE) © 2026 benikalonga. Free to use, copy, modify, merge, publish, distribute, sublicense and sell, for any purpose, provided the copyright and licence notice are kept.

