# Pending tasks — parallelize from here

Foundation + Level 2 backend (this commit): monorepo, schema + migration, transactional
seed reset, Express API with the judges' Part C contract, full rules engine
(payout, flags, R1–R8, outbox, SLA job on demand + hourly schedule), audit trail,
concurrency-safe zero-dep accounting, tested and verified against practice_expected.json.

---

## Track A — Level 2 rules engine: ✅ DONE (backend owned by the main worktree)

Implemented in `server/src/lib/rules/` (payout.js, flags.js, engine.js, documents.js,
notifications.js) and `server/src/repo/sla.js`. Remaining nice-to-haves:

- [x] Recompute the payout when ops approves a 3rd zero-dep claim that was estimated
      with the benefit still available — done: `opsChangeStatus` re-checks the
      approved-claim count under a policy-row lock at approval time (regression test
      covers the sequential and the concurrent case).

## Track B — customer app (:3000, `apps/customer`)
- [ ] File a claim: policy number + reg no → claim type → incident date + description →
      garage (network badge, cashless hint) → documents checklist → estimate lines.
      Uses `POST /api/claims` (same endpoint as the judges' script).
- [ ] Track a claim: status timeline, what's needed from me, next steps, payout
      estimate with breakdown, NCB "worth it?" callout when advised.
- [ ] Taste: copy, empty states, errors, mobile width. The person is on the worst day of their month.

## Track C — ops app (:3001, `apps/ops`)

- [ ] Claims queue: filters (status, flag, docs missing, type), sorting, search; counts.
- [ ] Claim detail: policy, vehicle, documents, estimate, full history, outbox, and the
      triage reason ("R7: payout ₹6,750 ≤ ₹25,000, network garage → fast track").
- [ ] Actions: change status (with note), add note — all audited.
- [ ] Taste: the ops person is on claim #200 of the day; scan speed matters.

## Track D — deliverables

- [ ] PRODUCT_NOTE.md by 11:30 (template in the kit) — user-owned, but prep inputs.
- [ ] DECISION_LOG.md entries as choices get made (seeded, keep appending with times).
- [ ] README.md: run in ≤3 commands, architecture diagram, API docs (copy from docs/API_CONTRACT.md).
- [ ] Level 3 (agent, 3A or 3B) — only after PO go-ahead; not started.

## Known decisions to revisit

- Triage stub replaced by the real engine; re-filing an existing claim_id remains a documented no-op.
- Repeated `run-sla` breach semantics: alert once per claim per status period (assumption).
- `EARLY_CLAIM` not set when incident precedes start_date (R1 covers it) — assumption.
- Approved-claim policy-year placement uses the incident date — assumption.
- HIGH_VALUE uses the final estimated payout, so it never fires on R1/R2-rejected claims —
  "estimated payout" read as what the claim actually pays.
- When ops approves a claim that was estimated with zero-dep still available, the estimate
  is not recomputed at approval time (filing-time accounting only).
