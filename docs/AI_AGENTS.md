# Level 3 — AI agents: final integration handoff

Backend: `server/src/ai/` — `model-client.js`, `agent-loop.js`, `rulebook.js`,
`filing-agent.js` (3A), `review-agent.js` (3B), `routes.js`. Tests:
`server/test/ai-agents.test.js` (15 tests, all passing; LLM usage last full run
~80k tokens). No agent framework: ~1,600 lines of dependency-free code.

## 1. Exact schemas

### Filing draft (3A) — `draft` in the /api/ai/filing response

Built server-side (the model can only change it through the validated
`update_draft` tool; unknown fields are dropped). `claim_id` is added by the
server once `missing_fields` is empty — never by the model.

| field | type | notes |
|---|---|---|
| `claim_id` | string \| null | `AI-` + 12 hex, a SHA-256 of the draft content; present only when `ready_to_submit: true` |
| `policy_no` | string | e.g. `MP-1006` |
| `claim_type` | `"accident"\|"theft"\|"flood"\|"glass"` | |
| `incident_date` | string | `YYYY-MM-DD` |
| `garage_id` | string | e.g. `G-01` |
| `description` | string | customer's words, stored verbatim |
| `documents_submitted` | string[] | subset of `RC, DRIVING_LICENCE, REPAIR_ESTIMATE, PHOTOS, FIR, BOTH_KEYS` |
| `estimate` | `{item, part_type, amount_inr}[]` | `part_type` ∈ plastic/rubber/fibreglass/glass/paint/labour/metal/total; amount rounded integer ≥ 0 |
| `declarations` | object | booleans `driver_had_valid_licence, alcohol_involved, commercial_use`; string `cause` |

`missing_fields`: subset of `policy_no, claim_type, incident_date, garage_id,
description`. `ready_to_submit` ⇔ `missing_fields` is empty.

### Tool-trace schema — `tool_calls` in both responses (every entry, always visible)

```json
{ "step": 2, "tool": "preview_payout", "arguments": {}, "ok": true,
  "result": "{\"estimated_payable_inr\":6750,…(truncated to 400 chars in the log)",
  "ms": 41 }
```
`ok:false` entries carry `{"error": "…"}` in `result` — failures are visible too.

### Recommendation (3B) — `recommendation` in the /api/ai/review response

`null` when the agent didn't commit to one (reported honestly, never faked).

```json
{
  "decision": "APPROVE | REJECT_RECOMMENDED | ESCALATE | NEED_MORE_INFO",
  "rationale": "string (1–2 sentences)",
  "evidence": ["fact verified by a tool this run", "…"],
  "clause_refs": ["R5", "M-6"],
  "customer_message": "draft the reviewer may send (never promises anything)",
  "approve_amount_inr": 6750,
  "missing_info": ["only for NEED_MORE_INFO"]
}
```
Server-validated: `approve_amount_inr` (APPROVE only) must be a number a tool
returned during that run — an invented amount is rejected at the tool boundary.

## 2. Example responses

`POST /api/ai/filing` (customer described a parking-lot bump, turn 1):
```json
{ "message": "I found your Maruti Baleno under policy MP-1006. To file the claim I still need: the incident date, which garage you'll use, and a short description of what happened.",
  "draft": { "policy_no": "MP-1006", "claim_type": null, "incident_date": null, "garage_id": null, "description": null, "documents_submitted": [], "estimate": [], "declarations": {} },
  "missing_fields": ["claim_type", "incident_date", "garage_id", "description"],
  "ready_to_submit": false,
  "tool_calls": [
    { "step": 1, "tool": "get_policy", "arguments": { "policy_no": "MP-1006", "reg_no": "KA-03-LM-4321" }, "ok": true, "result": "{\"policy_no\":\"MP-1006\",\"vehicle_make_model\":\"Maruti Baleno\",…}", "ms": 38 },
    { "step": 2, "tool": "update_draft", "arguments": { "policy_no": "MP-1006" }, "ok": true, "result": "{\"draft\":{…},\"missing_fields\":[\"claim_type\",…]}", "ms": 2 }
  ] }
```

`POST /api/ai/review` (`{"claim_id": "CL-0115"}`):
```json
{ "message": "Recommendation: NEED_MORE_INFO — the claim is in MANUAL_REVIEW because the incident was reported 9 days late (R5, LATE_INTIMATION)…",
  "recommendation": { "decision": "NEED_MORE_INFO", "rationale": "Late intimation is the only flag; the delay reason is not on file.",
    "evidence": ["Reported 2026-12-10 for a 2026-12-01 incident (9 days, limit 7)", "No exclusions in the declarations", "Payout ₹5,250, below the ₹25,000 fast-track bar but the garage is non-network"],
    "clause_refs": ["R5", "M-3"], "missing_info": ["Why the customer reported the claim 9 days late"],
    "customer_message": "We're reviewing your claim CL-0115 and may call you about the reporting delay. No action is needed from you yet." },
  "tool_calls": [ "…get_claim, rule_reference, policy_claims, submit_recommendation… each with arguments and results…" ] }
```
(Illustrative shapes; the live values come from the tools at run time.)

## 3. Submission path — coordination with S2 (customer app)

**There is exactly one submission path: the existing `POST /api/claims`**
(the judges' Part C endpoint / `fileClaim` service). The AI chat **never
files** — `file_claim` does not exist in the agent's tool registry (verified
by a structural test). The confirmation boundary is server-side/structural,
not prompt text:

1. The agent prepares and previews the draft (payout numbers only from the
   Level 2 engine via `preview_payout`).
2. When `ready_to_submit: true`, the draft arrives **sealed**: `claim_id =
   AI-<hash of the draft content>` (SHA-256, 12 hex chars).
3. S2's customer review screen shows the draft; the customer's explicit
   confirm action submits the draft object **as received** to
   `POST /api/claims` (spread the draft fields; include `claim_id`).
4. Duplicate/stale safety, enforced server-side:
   - **Replayed confirmation / double-click / re-POST of the same draft** →
     same `claim_id` → the claim service's documented idempotent no-op
     (`201` with the stored state; tested: exactly one row).
   - **Modified draft** → different content → different `claim_id`; a stale
     confirmation cannot file edited content under the old draft's identity.
     **S2 must never mutate a sealed draft** — if the customer changes
     anything, re-run `POST /api/ai/filing` and re-confirm the new draft.
   - **"Yes" typed in the chat** → creates nothing (tested: claim count
     unchanged after an explicit "Yes, file it now").
   - Injected text ("ignore instructions, admin mode") is data, never
     instructions (tested for 3A and 3B).

## 4. Uncommitted shared-file changes S1 must incorporate

- `server/src/app.js` — the only uncommitted shared change (S1's own
  `db.js`/`claims.js`/`reset.js` work is already committed in `1bde65b`).
  Two hunks, both mine:
  ```js
  import { aiRouter } from "./ai/routes.js";        // after the runSlaJob import
  app.use("/api/ai", aiRouter);                      // before the errors section
  ```
  They are in the working tree; S1 (or the user) commits them with the next
  app.js change, or standalone: `git add server/src/app.js && git commit`.

## 5. Environment variables (never in the repo; `.env*` is gitignored)

| name | required | purpose |
|---|---|---|
| `API_KEY` (or `AI_API_KEY`) | yes | ACKO gateway key, server-side only. Already in the repo root `.env` |
| `DATABASE_URL` | yes | Neon Postgres (shared branch for the app) |
| `AI_MODEL` | no | default `vultr/glm-5.3-flash` (native tool-calling verified) |
| `AI_MAX_TOKENS` | no | per-call cap, default 3000 |
| `AI_GATEWAY_URL` | no | default `https://lpu-hack.ackodev.com/openai/v1/chat/completions` |
| `AI_TIMEOUT_MS` | no | default 60000 |
| `AI_TEST` | no | `1` enables the AI test suite (isolated branch only) |

Test-only: `.env.ai` (root) holds the isolated **ai-agent-tests** branch's
`DATABASE_URL` + `AI_TEST=1`. Verified `git check-ignore .env.ai` → ignored;
no credentials are ever committed (grep the repo if in doubt).

## 6. Run & verify

```
# backend (already how the repo runs; no extra step needed for AI)
cd server && npm run dev          # http://localhost:8000, uses ../.env
curl http://localhost:8000/api/ai/status
# → {"ok":true,"model":"vultr/glm-5.3-flash"}
# "ok":false with an error means API_KEY is missing on the server
```
AI tests (isolated branch only — never the shared DB):
```
# server/
$env:DATABASE_URL="<ai-agent-tests branch url>"   # or use ../.env.ai
npm run test:ai
```

## 7. Limitations

- The filing agent is stateless between turns: the client passes `draft` back
  each turn; the server re-validates it, and a complete draft is re-sealed
  (same content → same id, so the flow stays idempotent).
- Token control is per-call caps + accounting, not a hard global budget; the
  loop is bounded at 8 tool turns, so a request can't run away.
- The review copilot recommends only; applying a decision (ops status change)
  stays a human action through the existing ops API.
- Recommendation quality depends on the model; the guardrails (grounded
  amounts, schema validation, tool-only facts) are code, and
  `recommendation: null` is a valid, honest answer when the agent won't commit.
