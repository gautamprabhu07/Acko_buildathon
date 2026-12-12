# Decision log (5–8 lines with times)

12:40: Chose React+Vite (two apps, 3000/3001) + Express 8000 + Neon Postgres over the
kit's Python stub: JS everywhere, one language for both frontends and backend, pg driver
already wired and tested.
12:45: Kept DATE columns as plain strings in pg (type 1082 parser) and stored kit
timestamps verbatim: IST-with-no-suffix must round-trip exactly through reset; JS Date
conversion shifts them.
12:50: Cached engine output on the claims row (status, flags, missing_documents,
estimated_payable_inr, triage_rule, triage_reason): ops queue filtering and "why was this
routed to me" need zero extra joins; reset rewrites it deterministically.
12:55: Reset is one transaction (truncate + reseed + clear outbox), so it either restores
exactly data/seed_claims.json or changes nothing. Seed claims get one CLAIM_FILED history
row so timelines are never empty; missing_documents are recomputed at seed time (B1).
13:00: Triage engine is a stub for the foundation (B1 docs check only → DOCS_PENDING,
else MANUAL_REVIEW) so Level 1 flows work end-to-end; the full R1–R8 engine is a
separate, pure-function phase with check_practice.py as its harness.
13:05: POST /api/claims is shared by the customer app and the judges: same code path,
contract fields unchanged; re-files with an existing claim_id are no-ops (no duplicate
rows, no duplicate notifications).
14:10: Level 2 engine is pure functions (payout/flags/triage) fed by a context assembled
inside one transaction that locks the policy row — concurrent claims on a policy serialize,
so the zero-dep remaining benefit can't be double-counted; no LLM anywhere in the money path.
14:15: Flags: B2's six are computed on every claim; POLICY_INACTIVE/EXCLUSION/NCB_ADVISORY
are owned by the rule that fires (first-match-wins). HIGH_VALUE uses the final payout, so a
rejected claim is never high-value. EARLY_CLAIM is not set when the incident predates the
policy (R1 already covers it).
14:20: Rounding: exact fractions through the sum, round half-up once at the end (kit's
suggested assumption). Breakdown lines are rounded for display only, so hidden claims with
fractional line values still match the ±1 tolerance.
14:25: SLA breaches alert once per claim per status period (checked against the outbox);
S1 reminders update counters but never status_updated_at. On docs-complete and on NCB
confirm=true, triage re-runs transactionally so the claim leaves DOCS_PENDING /
CUSTOMER_CONFIRMATION_PENDING automatically.
14:40: The backend is the single payout calculator: the customer view now exposes the
engine's flags, ClaimTracking renders the stored breakdown only (no client-side maths),
and NCB eligibility is derived from the server's R6 decision (status + NCB_ADVISORY
flag) instead of a recomputed payout-vs-NCB comparison.
14:50: Zero-dep is re-checked when ops approves (claim row → policy row lock order), so a
claim estimated with the benefit but approved after two other approvals is recomputed
without it; concurrent approvals serialize on the same locks.
