# ClaimDesk

> **This branch (`v2/improvements`) is post-buildathon work**, built with Claude on supervisor feedback. The original submission is commit `d32244c`. Everything below the V2 section describes that release.

## V2: what changed

- Customers upload real photos and documents. They no longer enter parts or repair costs.
- A third app for garages: accept a job, record findings and estimate lines, submit.
- Officers assign a garage, ask for revisions or more documents, and make the final decision.
- Theft claims need no garage or estimate.
- The payout comes from the same engine, and shows as not calculated until a garage reports.

| Part | Port |
|---|---|
| Customer app | 3000 |
| Ops app | 3001 |
| Garage app | 3002 |
| API (`/api/v2`) | 8000 |

```
npm install
npm run migrate && npm run reset
npm run dev:api          # then dev:customer, dev:ops, dev:garage, each in its own terminal
npm run demo:codes       # officer and garage sign-in codes
```

`.env` needs `DATABASE_URL`, `DEMO_SECRET` (16+ random characters) and, for the AI agents, `API_KEY`.
Customers sign in with policy number and vehicle registration.
Uploads are stored in `server/uploads/` (not committed); a reset deletes them.
`npm test` resets the database it points at, so use a development database.

Details: [docs/V2_CONTRACT.md](docs/V2_CONTRACT.md) and [docs/IMPROVEMENT_LOG.md](docs/IMPROVEMENT_LOG.md).

### Known limitations

- Sign-in is a demo boundary, not production identity.
- The original `/api/ops` routes and `/api/admin/reset` have no authentication. Run this locally only.
- The AI agents cannot see photos or documents.

---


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
  B --- A["AI agents (Level 3): 3A filing assistant, 3B review copilot"]
  A --- M["ACKO AI gateway (OpenAI-compatible chat/completions)"]
```

One database, one API. A claim filed in the customer app appears in the ops queue
because both read and write the same tables. The AI agents act **only** through
tools that call the same Level 2 engine and claim service — they can't touch the
database directly, never approve money or reject a claim on their own, and every
tool call is returned in the response's `tool_calls` trace.

## Level 3 — AI agents

Two agents, no framework — ~1,600 lines of dependency-free Node in
`server/src/ai/` (details, exact schemas and guardrails:
[docs/AI_AGENTS.md](docs/AI_AGENTS.md)):

- **3A Claim-filing assistant (customer).** A guided chat that collects policy,
  incident, garage and description into a structured draft. It can *preview* the
  payout via the engine but has **no filing tool**: the chat never creates a
  claim. When the draft is complete it is sealed with a deterministic
  `claim_id` (`AI-` + hash of its content) and the customer's explicit confirm
  submits it through the same `POST /api/claims` as the form — replays are the
  documented idempotent no-op, and a typed "yes" in the chat creates nothing
  (both tested).
- **3B Claims-reviewer copilot (ops).** For `MANUAL_REVIEW`/`SENIOR_REVIEW`
  claims it investigates with read-only tools (claim, policy, history, flags,
  rule references), then recommends `APPROVE` / `REJECT_RECOMMENDED` /
  `ESCALATE` / `NEED_MORE_INFO` with evidence and clause references, and drafts
  the customer message. A human applies the decision through the ops API. Any
  `approve_amount_inr` it proposes must be a number a tool returned that run —
  invented amounts are rejected at the tool boundary.

Runtime model: `vultr/glm-5.3-flash` (native tool-calling) via the ACKO gateway;
override with `AI_MODEL`. Bounded at 8 tool turns with per-call token caps.

Environment (server `.env`, never committed): `API_KEY` (or `AI_API_KEY`) —
gateway key; `DATABASE_URL`; optional `AI_MODEL`, `AI_MAX_TOKENS`,
`AI_GATEWAY_URL`, `AI_TIMEOUT_MS`, and `AI_TEST=1` for the AI test suite.
See `.env.example` for the base setup.

AI endpoints (full request/response shapes in docs/AI_AGENTS.md):

| Method | Path | What |
|---|---|---|
| GET | `/api/ai/status` | Config check: `{ "ok": true, "model": "…" }` |
| POST | `/api/ai/filing` | One 3A turn: `{ "message", "draft", "missing_fields", "ready_to_submit", "tool_calls" }` |
| POST | `/api/ai/review` | One 3B investigation: `{ "message", "recommendation", "tool_calls" }` |

AI test command (isolated Neon branch only — never the shared DB):

```
# server/  (with ../.env.ai pointing DATABASE_URL at the ai-agent-tests branch and AI_TEST=1)
npm run test:ai     # 15 tests
```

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

- [x] Level 1 — shipped: customer app (guided filing, claim tracking), ops app
  (queue, review, actions), backend, Neon Postgres, transactional reset
- [x] Level 2 — shipped: payout calculator, B2 flags, R1–R8 triage, notification
  outbox, SLA job. `python check_practice.py http://localhost:8000` → **7/7**;
  52/52 backend tests. Both production builds verified.
- [x] Level 3 — shipped: 3A filing assistant + 3B review copilot (`server/src/ai/`),
  tool-only facts, sealed drafts, single submission path, human-applies decisions.
  15/15 AI tests on an isolated branch; `GET /api/ai/status` to check config.

Deliverables: [PRODUCT_NOTE.md](PRODUCT_NOTE.md) · [DECISION_LOG.md](DECISION_LOG.md)
Pending work and its parallel tracks: [docs/PENDING_TASKS.md](docs/PENDING_TASKS.md)
