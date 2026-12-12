# ClaimDesk

Motor claims for both sides of the counter: a customer app for filing and tracking a
claim, and an ops app for the claims team — one backend, one database.

## Run it (3 commands)

```
npm install
npm run migrate && npm run reset
npm run dev:api & npm run dev:customer & npm run dev:ops   # or run each in its own terminal
```

| Part | Port | What |
|---|---|---|
| Customer app | http://localhost:3000 | File and track a claim |
| Ops app | http://localhost:3001 | Claims queue and detail |
| Backend API | http://localhost:8000 | Express + Neon PostgreSQL |

`DATABASE_URL` lives in `.env` (gitignored; see `.env.example`).
`npm run reset` restores the database to exactly the kit's seed data.

## Architecture

```mermaid
graph LR
  C["Customer app (Vite/React :3000)"] -->|/api proxy| B
  O["Ops app (Vite/React :3001)"] -->|/api proxy| B
  J["Judges' check_practice.py"] -->|Part C JSON| B
  B["Backend API (Express :8000)"] --> D[("Neon PostgreSQL")]
  B --- R["Rules engine (Level 2): payout, flags, triage R1-R8, outbox, SLA job"]
```

One database, one API. A claim filed in the customer app appears in the ops queue
because both read and write the same tables.

## Data model (server/migrations/001_init.sql)

- `policies`, `garages` — kit reference data
- `claims` (+ `claim_documents`, `claim_estimate_lines`) — with cached engine output:
  `status, flags, missing_documents, estimated_payable_inr, triage_rule, triage_reason`
- `claim_history` — audit trail: every change (actor: CUSTOMER / OPS / SYSTEM / ENGINE)
- `notifications` — the outbox (B4), cleared on reset

## API

See [docs/API_CONTRACT.md](docs/API_CONTRACT.md) for every endpoint with examples,
including the judges' mandatory Part C contract (`POST /api/admin/reset`,
`POST /api/claims`, `POST /api/admin/run-sla`).

## Status

- [ ] Level 1 — foundation done (schema, reset, API, audit, outbox, tests 10/10); UI next
- [ ] Level 2 — rules engine pending (`python check_practice.py http://localhost:8000` → 0/7 so far)
- [ ] Level 3 — not started (awaiting PO go-ahead)

Pending work and its parallel tracks: [docs/PENDING_TASKS.md](docs/PENDING_TASKS.md)
