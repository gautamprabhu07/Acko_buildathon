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

Response (201) — the Part C shape, `notifications` lists template names, `ACK` always first:
```json
{
  "claim_id": "PC-1",
  "status": "MANUAL_REVIEW",
  "flags": [],
  "estimated_payable_inr": null,
  "missing_documents": [],
  "notifications": ["ACK"]
}
```

> ⚠️ Level 2 status: today the triage engine is a stub — it applies the B1 document check
> (missing docs → `DOCS_PENDING`, otherwise `MANUAL_REVIEW`), writes `ACK` / `DOCS_MISSING`
> notifications, and leaves `estimated_payable_inr` null. The full rules engine (R1–R8,
> payout, flags) lands in the Level 2 phase and must reproduce `practice_expected.json`.

### POST /api/admin/run-sla

Runs the SLA job as of a given moment (B5: reminders, auto-close, breach alerts).

Request body: `{ "now": "2026-12-12T18:00:00" }`

Response:
```json
{ "actions": [ { "claim_id": "CL-0111", "action": "REMINDER_SENT" } ] }
```

`action` ∈ `REMINDER_SENT | AUTO_CLOSED | SLA_BREACH`. Currently a stub returning `{ "actions": [] }`.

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
    "estimated_payable_inr": null,
    "approved_amount_inr": null,
    "customer_pays_garage": false,
    "breakdown": null
  },
  "ncb_at_stake_inr": 4000,
  "next_steps": [ "Share these documents: Driving licence, Garage repair estimate, Photos of the damage", "…" ],
  "timeline": [ { "occurred_at": "…", "actor": "CUSTOMER|OPS|SYSTEM|ENGINE", "action": "CLAIM_FILED", "from_status": null, "to_status": "DOCS_PENDING", "note": "…" } ],
  "notifications": [ { "template": "ACK", "message": "…", "created_at": "…" } ]
}
```

- `payout.breakdown` is filled by Level 2: per-line depreciation, deductible, IDV cap — so the customer sees *why* the payout is what it is.
- `ncb_at_stake_inr` powers the "is this claim worth it?" moment (M-9, R6).

### POST /api/claims/:claimId/documents — `{ "documents": ["PHOTOS"], "note?": "…" }`
Adds documents, recomputes the missing list, appends to the timeline.
Response: `{ "added": ["PHOTOS"], "missing_documents": ["REPAIR_ESTIMATE"] }`.

### POST /api/claims/:claimId/ncb-decision — `{ "confirm": true | false }`
Customer's answer to the NCB advisory (R6). Recorded in the timeline; Level 2 continues or closes the claim accordingly.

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
  "reason": "payout ₹6,750 ≤ ₹25,000, network garage → fast track",
  "flags": [ { "flag": "EARLY_CLAIM", "meaning": "Incident is less than 15 days after the policy start date" } ],
  "missing_documents": [],
  "estimated_payable_inr": 6750
}
```
plus `history` (every change: actor, action, from/to status, note, details) and `notifications` (the outbox for this claim).

### POST /api/ops/claims/:claimId/status — `{ "status": "APPROVED", "note?": "…", "approved_amount_inr?": 6750 }`
Status transition, audited. Response: `{ "claim_id", "from", "to", "status_updated_at" }`.

### POST /api/ops/claims/:claimId/notes — `{ "note": "Called customer…" }`
Timeline note without a status change.

### GET /api/ops/notifications?recipient=CUSTOMER&template=REMINDER&claim_id=…
The outbox, newest first.

---

## Errors

Any client mistake returns `4xx` with `{ "error": "human-readable message" }`. Unknown routes → `404` JSON. Server faults → `500` JSON (message, no stack, no credentials).
