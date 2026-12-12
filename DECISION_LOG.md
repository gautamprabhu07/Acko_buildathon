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
