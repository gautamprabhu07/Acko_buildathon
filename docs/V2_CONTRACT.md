# ClaimDesk V2 contract (baseline 1.0)

Owner: lead session. UI lanes must not change backend, root manifests or this file; send change requests to the lead.
V2 is an orchestration extension. The insurance rules (M-2..M-9, B1-B5, R1-R8) and Part C are unchanged.

## 1. Conventions
- Base `/api/v2`. JSON unless stated. Money is integer rupees. **A payout not yet calculated is `null` with `payout_state: "PENDING_ASSESSMENT"`; never show ₹0.**
- Auth: `Authorization: Bearer <token>`. CORS is open; the Vite proxy is still recommended.
- Errors: `{ "error": "human message", "code": "CODE" }`.

| Code | HTTP | Meaning |
|---|---|---|
| VALIDATION | 400 | Bad or missing field |
| UNAUTHENTICATED | 401 | No/expired token, wrong credentials |
| FORBIDDEN | 403 | Wrong role |
| NOT_FOUND | 404 | Missing, **or owned by someone else** (no existence leak) |
| INVALID_STATE | 409 | Action not allowed now |
| STALE_VERSION | 409 | `expected_version` differs; reload |
| ASSESSMENT_INCOMPLETE | 409 | Approval without an accepted assessment |
| DOCUMENTS_OUTSTANDING | 409 | Approval with missing/requested documents |
| FILE_TOO_LARGE | 413 | Over limit |
| UNSUPPORTED_FILE | 415 | Content is not JPEG/PNG/WEBP/PDF |
| UPLOAD_LIMIT | 409 | Too many files |
| AI_UNAVAILABLE | 503 | Model not configured/reachable. Never fake output |

## 2. Sessions (demo authentication, server verified)
- `POST /auth/login`
  - customer: `{ "role":"customer", "policy_no":"MP-1006", "reg_no":"..." }`
  - officer: `{ "role":"officer", "passcode":"..." }`
  - garage: `{ "role":"garage", "garage_id":"G-01", "passcode":"..." }`
  - → `{ "token", "role", "subject_id", "display_name", "expires_at" }`
- `GET /auth/me`, `POST /auth/logout`.
- Passcodes: `npm run demo:codes` (derived from server `DEMO_SECRET`; one per garage). Reset ends all sessions.
- This is a demo boundary, not production identity.

## 3. Reference data
- `GET /meta` → `{ claim_types, statuses, assessment_states, part_types, document_labels, required_documents, garage_required: {accident:true,flood:true,glass:true,theft:false}, upload: {max_bytes:8388608, max_files_per_claim:30, mime_types:[...]} }`
- `GET /garages` → `{ garages:[{garage_id,name,city,network}] }`

`required_documents` is what the **customer** must upload: accident `RC, DRIVING_LICENCE, PHOTOS`; flood/glass `RC, PHOTOS`; theft `RC, DRIVING_LICENCE, FIR, BOTH_KEYS`.
`REPAIR_ESTIMATE` is satisfied by the garage assessment. `BOTH_KEYS` is uploaded evidence only, not physical verification; label it so.

## 4. Files
- `POST /uploads` multipart: field `file`, field `doc_type` (a document code, `DAMAGE_PHOTO`, `ESTIMATE_ATTACHMENT` or `OTHER`), optional `claim_id`, `assignment_id`. → 201 `File`
  - Customer may omit `claim_id` before intake; the files attach on submit.
  - Garage must send its `assignment_id`.
- `GET /files/:fileId` → bytes (needs the header, so fetch as a blob then `URL.createObjectURL`).
- `DELETE /files/:fileId` → only your own file not yet part of a submission.
- `File = { file_id, claim_id|null, doc_type, filename, mime_type, size_bytes, uploader_role, verification_status: "UNVERIFIED"|"ACCEPTED"|"REPLACEMENT_REQUESTED", created_at }`
- Visibility: customer → own policy's claims; garage → its own uploads plus `DAMAGE_PHOTO`/`PHOTOS`/`RC` on claims assigned to it; officer → all.

## 5. Customer
- `POST /claims/intake`
  ```json
  { "idempotency_key":"uuid", "claim_type":"accident", "incident_date":"2026-12-10",
    "description":"...", "declarations":{"driver_had_valid_licence":true,"alcohol_involved":false,"commercial_use":false,"cause":"collision"},
    "garage_id":"G-01", "file_ids":["..."], "confirmed":true, "draft_token":null }
  ```
  `garage_id` required for repair types, rejected for theft. `estimate` and part fields are rejected. Policy comes from the session. → 201 `CustomerClaim`; same key replays → 200 same claim.
- `GET /claims` → `{ claims:[Summary] }`, `GET /claims/:id` → `CustomerClaim`
- `POST /claims/:id/documents` `{ "file_ids":[...] }` for missing mandatory documents → `CustomerClaim`
- `POST /claims/:id/document-requests/:requestId/response` `{ "items":[{"doc_type":"RC","file_ids":["..."]}], "note":"" }` (all requested types) → `CustomerClaim`
- `POST /claims/:id/ncb-decision` `{ "confirm":true }` → `CustomerClaim`
- `GET /notifications` → `{ notifications:[{id,claim_id,template,message,created_at}] }`

```
Summary = { claim_id, claim_type, incident_date, status, assessment_state, payout_state,
            estimated_payable_inr|null, approved_amount_inr|null, version, updated_at, action_required,
            reported_at, missing_documents, reminders_sent, last_reminder_at }
// officer rows and detail also have document_request_status: "OPEN"|"SUBMITTED"|null; /meta has flag_meanings
CustomerClaim = Summary + { description, declarations, garage|null, documents:{required,submitted,missing},
  files:[File], document_requests:[DocRequest], breakdown|null, next_steps:[string],
  timeline:[{occurred_at,actor,action,note}] }
DocRequest = { request_id, claim_id, status:"OPEN"|"SUBMITTED"|"ACCEPTED", items:[{doc_type,label}], reason,
  requested_by, requested_at, responded_at|null, response_note|null, prior_status, files:[File] }
```

## 6. Officer
- `GET /ops/claims?status=&assessment_state=` → `{ claims:[Summary + {policy_no, holder_first_name, vehicle_reg_no, flags, garage|null, intake_version}] }` (includes legacy claims, `intake_version:1`)
- `GET /ops/claims/:id` → `OpsClaim = CustomerClaim + { intake_version, policy, flags:[{flag,meaning}], engine:{rule,status,reason}|null, estimate:[Line], assignments:[Assignment], assessments:[Assessment], history, allowed_actions:[string] }`
- All writes take `expected_version` and return `OpsClaim`:
  - `POST /ops/claims/:id/assignments` `{ garage_id, instructions, due_date|null }` (assign or reassign; a previous active assignment becomes `SUPERSEDED`)
  - `POST /ops/claims/:id/assessment/accept` `{}`
  - `POST /ops/claims/:id/assessment/revision` `{ reason }`
  - `POST /ops/claims/:id/document-requests` `{ items:["RC"], reason }`
  - `POST /ops/claims/:id/document-requests/:requestId/review` `{ decision:"ACCEPT"|"REPLACE", reason }`
  - `POST /ops/claims/:id/decision` `{ decision:"APPROVE"|"REJECT"|"ESCALATE", note, approved_amount_inr? }`
  - `POST /ops/claims/:id/notes` `{ note }`
- `allowed_actions` values: `ASSIGN_GARAGE, ACCEPT_ASSESSMENT, REQUEST_REVISION, REQUEST_DOCUMENTS, REVIEW_DOCUMENTS, APPROVE, REJECT, ESCALATE, ADD_NOTE`. Drive buttons from it.

## 7. Garage
- `GET /garage/assignments?status=` → `{ assignments:[Assignment] }`
- `GET /garage/assignments/:id` → `Assignment + { vehicle:{make_model,reg_no,first_registration_date}, incident:{claim_type,date,description}, files:[File], assessments:[Assessment] }`. No policy money, payout or customer history.
- `POST /garage/assignments/:id/accept` `{}`; `POST .../decline` `{ reason }`
- `POST .../assessments` → 201 `Assessment`
  ```json
  { "idempotency_key":"uuid", "expected_version":0, "findings":"...",
    "lines":[{"item":"Front bumper","part_type":"plastic","action":"REPLACE","amount_inr":8500}],
    "file_ids":["..."] }
  ```
  `expected_version` = latest submitted assessment version (0 if none). `part_type`: plastic, rubber, fibreglass, glass, paint, labour, metal, total. `action`: REPAIR | REPLACE.
- `GET /garage/notifications`

```
Assignment = { assignment_id, claim_id, garage_id, status:"REQUESTED"|"ACCEPTED"|"DECLINED"|"SUBMITTED"|"REVISION_REQUESTED"|"COMPLETED"|"SUPERSEDED",
  instructions, due_date|null, decline_reason|null, revision_reason|null, created_at }
Assessment = { assessment_id, version, status:"SUBMITTED"|"ACCEPTED"|"REVISION_REQUESTED"|"SUPERSEDED",
  findings, lines:[Line], gross_amount_inr, submitted_at, revision_reason|null, files:[File] }
Line = { item, part_type, action, amount_inr }
```

## 8. State machine
`assessment_state`: `NOT_REQUIRED` (theft), `NOT_REQUESTED`, `REQUESTED`, `IN_PROGRESS`, `DECLINED`, `SUBMITTED`, `REVISION_REQUESTED`, `ACCEPTED`.
`status`: original statuses plus **`GARAGE_ASSESSMENT_PENDING`** (V2 only).

| Event | status | assessment_state |
|---|---|---|
| Intake, R1/R2 applies | REJECT_RECOMMENDED | unchanged initial |
| Intake, mandatory docs missing | DOCS_PENDING | NOT_REQUESTED / NOT_REQUIRED |
| Intake, repair, docs complete | MANUAL_REVIEW | NOT_REQUESTED |
| Intake, theft, docs complete | SENIOR_REVIEW (R4) | NOT_REQUIRED |
| Officer assigns | GARAGE_ASSESSMENT_PENDING | REQUESTED |
| Garage accepts | same | IN_PROGRESS |
| Garage declines | MANUAL_REVIEW | DECLINED |
| Garage submits | engine result (R7 → MANUAL_REVIEW) | SUBMITTED |
| Officer requests revision | GARAGE_ASSESSMENT_PENDING | REVISION_REQUESTED |
| Officer accepts assessment | unchanged | ACCEPTED |
| Officer requests documents | DOCS_PENDING (prior_status kept) | unchanged |
| Response submitted / accepted | prior_status | unchanged |
| Officer asks replacement | DOCS_PENDING | unchanged |
| Approve / reject | APPROVED / REJECTED (terminal) | unchanged |

- A V2 claim is **never auto-approved**. An R7 result is exposed as `engine.status: "FAST_TRACK_APPROVED"` (a recommendation).
- Approve requires: repair → `ACCEPTED`; theft → all mandatory docs; no open or unreviewed document request. Zero-dep is rechecked at approval; a customer's NCB withdrawal blocks approval.
- No actions on terminal claims (APPROVED, SETTLED, REJECTED, AUTO_CLOSED). There is no reopening.
- B5: reminders and auto-close apply to missing **mandatory** documents as before. Officer-requested documents get reminders but **never auto-close**. Garage waiting states are never touched.

## 9. AI
- `GET /ai/status` → `{ ok, model }`
- `POST /ai/filing` (customer) `{ messages, draft? }` → `{ message, draft, missing_fields, ready_to_submit, required_documents, draft_token|null, tool_calls }`. Draft has `claim_type, incident_date, description, declarations, garage_id`. No costs, parts or filing. Files go through upload controls; submit through `/claims/intake` with `draft_token`. A draft edited after sealing is rejected.
- `POST /ai/review` (officer) `{ claim_id, messages? }` → `{ message, recommendation|null, claim_version, tool_calls }`. Mark stale when `claim_version` differs from the claim's `version`. Applying is a separate officer action.

## 10. Legacy
`/api/*` (Part C, V1 apps) is unchanged for legacy claims. V2 claims are hidden from and rejected by legacy routes. New UIs use only `/api/v2`.

## 11. Sample data
Policy `MP-1006`, garage `G-01` (network), `G-02` (non-network). Registration numbers are in `data/policies.json`. Treat today as 2026-12-12.

## 12. Dependencies
UI work may start now against these shapes. Real calls need the lead's backend commits: `git merge v2/improvements` in your worktree when told. Do not mock success in the finished UI.
