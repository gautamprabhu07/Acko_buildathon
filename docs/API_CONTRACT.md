# ClaimDesk API contract

Base URL: `http://localhost:8000` — JSON in, JSON out.
All timestamps are IST with **no timezone suffix** (`YYYY-MM-DD` for dates, `YYYY-MM-DDTHH:mm:ss` for moments).
Money is plain integers (rupees) in the API; the UIs format with Indian grouping.

Shared by: customer app (:3000), ops app (:3001), judges' `check_practice.py`.

---

## Part C — judges' endpoints (field names are fixed by the kit; do not rename)

### POST /api/admin/reset

Resets the database to exactly `data/seed_claims.json`, in one transaction: all claims, documents, estimate lines, audit history and notifications are replaced; the outbox is cleared; seed claims get one `CLAIM_FILED` audit row each.

Request body: `{}`

Response:
```json
{ "ok": true, "claims": 13, "policies": 12, "garages": 11 }
```

### POST /api/claims

Files a claim. Body: one claim object in the shape of `data/practice_claims.json`:

```json
{
  "claim_id": "PC-1",
  "policy_no": "MP-1006",
  "claim_type": "accident",
  "incident_date": "2026-12-01",
  "reported_at": "2026-12-01T20:00:00",
  "garage_id": "G-01",
  "description": "Reversed into a pole; rear bumper cracked.",
  "declarations": {
    "driver_had_valid_licence": true,
    "alcohol_involved": false,
    "commercial_use": false,
    "cause": "collision"
  },
  "documents_submitted": ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
  "estimate": [
    { "item": "Rear bumper", "part_type": "plastic", "amount_inr": 7000 },
    { "item": "Paint", "part_type": "paint", "amount_inr": 3000 },
    { "item": "Labour", "part_type": "labour", "amount_inr": 2000 }
  ]
}
```

- `claim_id` is optional; if omitted the server assigns `CL-02xx` (above the seed range).
- Re-filing an existing `claim_id` is a no-op: no duplicate row, no new notifications, `201` with the stored state.
- Unknown `policy_no` / `garage_id` → `404`; bad `claim_type` / dates → `400`, body `{ "error": "…" }`.

The moment a claim is filed, the full Level 2 engine runs inside one transaction (with the
policy row locked, so concurrent claims on one policy can't share the zero-dep benefit):
payout (Part A), B2 flags, triage R1–R8 first-match-wins, audit rows and outbox messages.
Ops sees the matched rule and reason on every claim; the customer sees the payout breakdown.

Response (201) — the Part C shape, `notifications` lists template names, `ACK` always first:
```json
{
  "claim_id": "PC-1",
  "status": "FAST_TRACK_APPROVED",
  "flags": [],
  "estimated_payable_inr": 6750,
  "missing_documents": [],
  "notifications": ["ACK", "APPROVED"]
}
```

Status → notifications (B4): `DOCS_PENDING` → `ACK, DOCS_MISSING`; `FAST_TRACK_APPROVED` →
`ACK, APPROVED`; `CUSTOMER_CONFIRMATION_PENDING` → `ACK, NCB_ADVISORY`;
`REJECT_RECOMMENDED` → `ACK` only — a human must confirm a rejection before the customer
is told anything.

### POST /api/admin/run-sla

Runs the SLA job (B5) as of a given moment. Also runs on a schedule (hourly by default,
configurable with `SLA_INTERVAL_MS`).

- **S1** `DOCS_PENDING`, fewer than 3 reminders, at least 72h since the last reminder
  (or since `status_updated_at` if none sent) → `REMINDER_SENT`; updates `reminders_sent`
  and `last_reminder_at` but never `status_updated_at`.
- **S2** `DOCS_PENDING`, 3 reminders, at least 15 days since `status_updated_at` →
  `AUTO_CLOSED` (status change + customer message).
- **S3** `MANUAL_REVIEW` / `SENIOR_REVIEW`, more than 48h since `status_updated_at` →
  `SLA_BREACH` to the ops lead, **once per status period** (a new status resets the clock;
  repeated runs don't re-alert).

Each action is its own transaction: claim update, audit row and outbox row commit together.

Request body: `{ "now": "2026-12-12T18:00:00" }` (omit `now` to use the server clock)

Response:
```json
{ "actions": [ { "claim_id": "CL-0111", "action": "REMINDER_SENT" } ] }
```

`action` ∈ `REMINDER_SENT | AUTO_CLOSED | SLA_BREACH`. On the fresh seed at
`2026-12-12T18:00:00` the actions are `CL-0111:REMINDER_SENT`, `CL-0113:AUTO_CLOSED`,
`CL-0115:SLA_BREACH`.

---

## Reference data

### GET /api/health → `{ "ok": true, "now": "…" }`

### GET /api/meta
Statuses, claim types, the B1 document table, flag meanings and document labels — the frontends never hard-code these.

### GET /api/garages → `{ "garages": [ { "garage_id", "name", "city", "network" } ] }`

### GET /api/policies → `{ "policies": [ …full policy rows… ] }`

### GET /api/policies/:policyNo?reg_no=KA-03-LM-4321
Customer identifies their policy by policy number + vehicle registration.
Mismatch → `400`, unknown policy → `404`.

---

## Customer app (:3000)

Goal: the customer understands their payout and what happens next.

### GET /api/claims?policy_no=MP-1006
Their claims list: `claim_id, claim_type, incident_date, status, status_updated_at, vehicle_make_model, vehicle_reg_no, estimated_payable_inr, missing_documents`.

### GET /api/claims/:claimId — the tracking view
```json
{
  "claim_id": "CL-0201",
  "status": "DOCS_PENDING",
  "status_updated_at": "2026-12-12T10:00:00",
  "garage": { "garage_id": "G-01", "name": "Silk Board Motors", "city": "Bengaluru", "network": true },
  "policy": { "policy_no": "MP-1006", "vehicle_make_model": "Maruti Baleno", "vehicle_reg_no": "KA-03-LM-4321", "idv_inr": 380000, "start_date": "2026-07-01", "end_date": "2027-06-30", "zero_dep_addon": false, "active_on_incident_date": true },
  "documents": {
    "submitted": ["RC"],
    "required": ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
    "missing": ["DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
    "missing_labels": ["Driving licence", "Garage repair estimate", "Photos of the damage"]
  },
  "estimate": [ { "line_no": 1, "item": "Rear bumper", "part_type": "plastic", "amount_inr": 7000 } ],
  "payout": {
    "estimated_payable_inr": 6750,
    "approved_amount_inr": null,
    "customer_pays_garage": false,
    "breakdown": {
      "method": "repair",
      "car_age_months": 89,
      "zero_dep_applied": false,
      "lines": [
        { "item": "Rear bumper", "part_type": "plastic", "amount_inr": 7000,
          "depreciation_percent": 50, "depreciation_inr": 3500, "payable_inr": 3500 },
        { "item": "Paint", "part_type": "paint", "amount_inr": 3000,
          "depreciation_percent": 25, "depreciation_inr": 750, "payable_inr": 2250 },
        { "item": "Labour", "part_type": "labour", "amount_inr": 2000,
          "depreciation_percent": 0, "depreciation_inr": 0, "payable_inr": 2000 }
      ],
      "gross_estimate_inr": 12000,
      "total_depreciation_inr": 4250,
      "deductible_inr": 1000,
      "subtotal_after_depreciation_inr": 7750,
      "idv_inr": 380000,
      "capped_by_idv": false,
      "estimated_payable_inr": 6750
    }
  },
  "ncb_at_stake_inr": 4000,
  "next_steps": [ "Share these documents: Driving licence, Garage repair estimate, Photos of the damage", "…" ],
  "timeline": [ { "occurred_at": "…", "actor": "CUSTOMER|OPS|SYSTEM|ENGINE", "action": "CLAIM_FILED", "from_status": null, "to_status": "DOCS_PENDING", "note": "…" } ],
  "notifications": [ { "template": "ACK", "message": "…", "created_at": "…" } ]
}
```

- `payout.breakdown` is the engine's line-by-line calculation (depreciation per part,
  car age, the ₹1,000 deductible, IDV cap); `method: "theft"` breakdowns show the IDV
  minus the deductible. It is null only on pre-automation seed claims.
- When the customer completes their documents and the claim leaves `DOCS_PENDING`, triage
  runs again — the response of the documents endpoint reports the new `status` and any new
  `notifications`.
- `ncb_at_stake_inr` powers the "is this claim worth it?" moment (M-9, R6).

### POST /api/claims/:claimId/documents — `{ "documents": ["PHOTOS"], "note?": "…" }`
Adds documents, recomputes the missing list, appends to the timeline. If that completes
the required set and the claim was `DOCS_PENDING`, triage runs again and the claim moves
(e.g. → `FAST_TRACK_APPROVED` with an `APPROVED` message).
Response: `{ "added": ["PHOTOS"], "missing_documents": [], "status": "FAST_TRACK_APPROVED", "notifications": ["APPROVED"] }`.

### POST /api/claims/:claimId/ncb-decision — `{ "confirm": true | false }`
Customer's answer to the NCB advisory (R6), recorded in the timeline. With `confirm: true`
the engine re-runs triage with R6 skipped and the claim proceeds (e.g. →
`FAST_TRACK_APPROVED`); with `confirm: false` the customer is withdrawing — the decision is
recorded and a human decides the final status (no automatic rejection).
Response: `{ "claim_id", "confirm", "recorded_at", "status", "notifications" }`.

---

## Ops app (:3001)

Goal: ops understands **why a claim was routed to them** and can act, with everything audited.

### GET /api/ops/claims — the queue

Query params (all optional, combinable):

| param | values |
|---|---|
| `status` | e.g. `MANUAL_REVIEW`, `DOCS_PENDING` |
| `flag` | e.g. `HIGH_VALUE`, `LATE_INTIMATION` (matches `flags` jsonb) |
| `policy_no` | `MP-1006` |
| `claim_type` | `accident \| theft \| flood \| glass` |
| `garage_id` | `G-01` |
| `docs_missing` | `true` |
| `q` | free text: claim id, description, reg no, holder name |
| `sort` | `status_updated_at` (default) \| `reported_at` \| `created_at` \| `estimated_payable_inr` \| `claim_id` |
| `order` | `desc` (default) \| `asc` |

Response: `{ "claims": [ { claim_id, policy_no, holder_first_name, vehicle_reg_no, claim_type, incident_date, reported_at, status, status_updated_at, flags, missing_documents, estimated_payable_inr, approved_amount_inr, garage_id, garage_name, garage_network, triage_rule, triage_reason, reminders_sent, created_at } ] }`

### GET /api/ops/claims/:claimId — the detail
Full record: claim fields, `policy` (incl. `active_on_incident_date`), `garage`, `documents`, `estimate`, and:
```json
"triage": {
  "rule": "R7",
  "reason": "R7: payout ₹6,750 ≤ ₹25,000 and Silk Board Motors is a network garage → fast track",
  "flags": [ { "flag": "EARLY_CLAIM", "meaning": "Incident is less than 15 days after the policy start date" } ],
  "missing_documents": [],
  "estimated_payable_inr": 6750,
  "ncb_at_stake_inr": 4000
},
"payout": {
  "estimated_payable_inr": 6750,
  "approved_amount_inr": 6750,
  "breakdown": { "method": "repair", "lines": [ "…same breakdown the customer sees…" ] }
}
```
plus `history` (every change: actor, action, from/to status, note, details) and
`notifications` (the outbox for this claim).

### POST /api/ops/claims/:claimId/status — `{ "status": "APPROVED", "note?": "…", "approved_amount_inr?": 6750 }`
Status transition, audited. Response: `{ "claim_id", "from", "to", "status_updated_at", "payout_recomputed?" }`.

**Approving a claim** (any of `FAST_TRACK_APPROVED` / `APPROVED` / `SETTLED`) re-checks
zero-dep eligibility at approval time (M-5): the claim and policy rows are locked,
other claims already approved in the policy year are counted, and if the two-claim
limit is already taken the payout is recomputed without the benefit —
`estimated_payable_inr`, `payout_breakdown` and the `ZERO_DEP_EXHAUSTED` flag are
updated, a `PAYOUT_RECOMPUTED` audit row is written, and `approved_amount_inr`
follows unless ops set an explicit amount. The lock order (claim → policy)
serializes concurrent approvals, so two simultaneous approvals can't both consume
the last zero-dep slot. `payout_recomputed` is `{ "from_inr", "to_inr", "reason" }`
and appears only when the payout changed.

### POST /api/ops/claims/:claimId/notes — `{ "note": "Called customer…" }`
Timeline note without a status change.

### GET /api/ops/notifications?recipient=CUSTOMER&template=REMINDER&claim_id=…
The outbox, newest first.

---

## Errors

Any client mistake returns `4xx` with `{ "error": "human-readable message" }`. Unknown routes → `404` JSON. Server faults → `500` JSON (message, no stack, no credentials).
