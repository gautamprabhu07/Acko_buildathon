# Pending tasks — parallelize from here

Foundation (this commit): monorepo, schema + migration, transactional seed reset,
Express API with the judges' Part C endpoints wired, audit trail, notification outbox,
B1 document check, tested (10/10) and working against Neon.

---

## Track A — Level 2 rules engine (backend only, pure functions)

> Highest risk, best started first. Plain code, no LLM. Everything lands in
> `server/src/lib/rules/` and is verified with `python check_practice.py http://localhost:8000` (target 7/7).

- [ ] `payout.js`: M-2 (theft = IDV − 1,000), M-3 (₹1,000 deductible), M-4 (depreciation by
      part type; metal by car age in completed months — helpers already in `lib/time.js`),
      M-5 (zero-dep for first 2 approved claims per policy year; `approvedClaimsThisPolicyYear()`
      already exists), IDV cap, round half-up once. Fill `payout.breakdown` for the customer view.
- [ ] `flags.js`: B2 flags — EARLY_CLAIM (<15 days after start), LATE_INTIMATION (>7 days),
      DUPLICATE_SUSPECTED (within 3 days, not REJECTED/AUTO_CLOSED), TOTAL_LOSS_CANDIDATE
      (gross > 75% IDV, not theft), HIGH_VALUE (payout > ₹1,00,000), ZERO_DEP_EXHAUSTED,
      POLICY_INACTIVE, EXCLUSION.
- [ ] `triage`: R1–R8 first-match-wins in `engine.js`, store `rule` + human-readable
      `reason` on the claim (ops must see *why*). R6 NCB advisory uses `ncbAtStake()`.
- [ ] `notifications`: B4 — ACK always; DOCS_MISSING / APPROVED / NCB_ADVISORY to the
      outbox; REJECT_RECOMMENDED sends nothing automatically.
- [ ] `run-sla`: B5 — S1 reminder (≥72h since last reminder or status update, <3 reminders),
      S2 auto-close (3 reminders + ≥15 days), S3 SLA breach (MANUAL/SENIOR_REVIEW > 48h).
      Wire into `POST /api/admin/run-sla` + a schedule. Decide breach-once semantics and log it.
- [ ] Unit tests for the cases the 7 practice claims don't cover: R1, EARLY_CLAIM,
      DUPLICATE_SUSPECTED, TOTAL_LOSS_CANDIDATE, ZERO_DEP_EXHAUSTED, non-network garage (G-02),
      flood claims, all SLA rules.
- [ ] After docs-complete submission (customer posts missing docs), re-run triage so a
      DOCS_PENDING claim can move to FAST_TRACK_APPROVED (R7) etc.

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

- Triage stub returns DOCS_PENDING/MANUAL_REVIEW only — replaced wholesale by Track A.
- Repeated `run-sla` breach semantics: alert once per claim per status period (assumption).
- `EARLY_CLAIM` not set when incident precedes start_date (R1 covers it) — assumption.
- Approved-claim policy-year placement uses the incident date — assumption.
