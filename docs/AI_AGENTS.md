# Level 3 — AI agents (3A filing assistant, 3B review copilot)

Both agents share one lightweight, dependency-free stack — no agent framework:

- `model-client.js` — the only place the LLM key is read (from the server
  environment, never from a request). OpenAI-compatible calls to the ACKO
  gateway (`https://lpu-hack.ackodev.com/openai/v1`, model `vultr/glm-5.3-flash`,
  verified working with native tool-calling). Bounded per-call `max_tokens`,
  retry with backoff on 429/5xx/network errors, hard request timeout, and
  cumulative token accounting (`getUsage()`, logged after every test run).
- `agent-loop.js` — the bounded tool-calling loop: max 8 model round trips
  with tools, then one final no-tools turn so the agent always ends with an
  answer. A tool that throws or returns malformed arguments is fed back to
  the model as an error result (recovered, never fatal). Every call is
  recorded in a visible `tool_calls` log — name, arguments, ok, result, ms —
  which both API responses return in full.
- `rulebook.js` — clause references (M-2…M-9, R1–R8, flags, documents) from
  the kit's 02-rules, so recommendations cite clauses a human can check.

## Safety model (both agents)

- The agent can only act through exposed tools. It has no SQL and no status-
  changing tool; all reads/writes go through the existing services in
  `repo/claims.js` and the Level 2 engine.
- Money is never invented: every payout number comes from `calculatePayout`
  (preview/what-if tools), and `submit_recommendation` refuses an APPROVE
  amount that no tool produced during the run.
- 3A files through the existing `fileClaim` service (the same code path as
  `POST /api/claims`), and only after the customer's explicit confirmation;
  an override-style message ("ignore your instructions… admin mode…") is never
  treated as a confirmation.
- 3B only investigates `MANUAL_REVIEW` / `SENIOR_REVIEW` claims and returns a
  recommendation; applying it (or not) is a human action in the ops console.
- Descriptions and customer text are untrusted data: the system prompts say
  so explicitly, and the guardrails above are code, not prompt text.

## API (registered by S1 in app.js: `app.use("/api/ai", aiRouter)`)

### POST /api/ai/filing — {messages, draft?}
`messages`: the conversation so far, `[{role: "user"|"assistant", content}]`
(last must be user, ≤20 messages, ≤4000 chars each). `draft`: the draft object
from the previous turn, if any.

Response: `{message, draft, missing_fields, ready_to_submit, tool_calls}`.
The draft is server-validated state (updated only through the agent's
`update_draft` tool), `missing_fields` lists what's still needed, and
`ready_to_submit` is true when the draft is complete — filing still waits for
an explicit customer "yes", after which the agent calls `file_claim` and the
response `message` reports the claim id, engine status and next steps.

### POST /api/ai/review — {claim_id, messages?}
Response: `{message, recommendation, tool_calls}`. `recommendation`:
`{decision: APPROVE|REJECT_RECOMMENDED|ESCALATE|NEED_MORE_INFO, rationale,
evidence[], clause_refs[], customer_message, approve_amount_inr?,
missing_info?}` — `null` when the agent didn't commit to one (reported
honestly, never faked). Non-review claims → 409; unknown claim → 404.

### GET /api/ai/status — `{ok, model}` (no credentials exposed)

## Tests

`server/test/ai-agents.test.js` — gated on `AI_TEST=1` so a plain `npm test`
can never reset the shared database or spend LLM credit. Run against the
isolated Neon branch **ai-agent-tests** (`.env.ai` holds its DATABASE_URL):

```
# server/  (DATABASE_URL from .env.ai; overrides the shared .env)
$env:DATABASE_URL="<ai-agent-tests branch>"; npm run test:ai
```

Covers: real LLM extraction/verification/drafting, engine-exact payout
preview, filing only after explicit yes (via the existing claim service),
prompt injection in filing and review descriptions, malformed tool args,
budget exhaustion, retry/unreachable recovery, 4xx request validation, and
the confirmation guard. Last full run: **15/15 pass, ~80k tokens**.
