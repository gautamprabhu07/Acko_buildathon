// V2 orchestration. Insurance decisions come from the existing engine
// (lib/rules); this module only sequences people, evidence and state.
// Every write runs in one transaction under the global write lock, and no
// transaction is held across file or model I/O.
import { randomUUID } from "node:crypto";
import { runWriteTransaction } from "../db.js";
import { istNow, istToday } from "../lib/time.js";
import { triageClaim, buildNotifications } from "../lib/rules/engine.js";
import { missingDocuments, labelDocuments } from "../lib/rules/documents.js";
import { CLAIM_TYPES, DOC_LABELS, PART_TYPES, REQUIRED_DOCUMENTS } from "../lib/constants.js";
import { addHistory, addNotification, approvedInYear, changeStatusLocked } from "../repo/claims.js";
import { ApiError, bad, notFound, invalidState, text } from "./errors.js";
import { assertOwnsClaim } from "./auth.js";

export const TERMINAL = ["APPROVED", "SETTLED", "REJECTED", "AUTO_CLOSED"];
export const needsGarage = (claimType) => claimType !== "theft";
/** What the customer must upload. The repair estimate comes from the garage. */
export const customerDocuments = (claimType) =>
  (REQUIRED_DOCUMENTS[claimType] ?? []).filter((d) => d !== "REPAIR_ESTIMATE");

const PRE_ASSESSMENT_FLAGS = ["EARLY_CLAIM", "LATE_INTIMATION", "DUPLICATE_SUSPECTED", "POLICY_INACTIVE", "EXCLUSION"];
const one = async (client, sql, params) => (await client.query(sql, params)).rows[0] ?? null;
const many = async (client, sql, params) => (await client.query(sql, params)).rows;

// ---------------------------------------------------------------- shared helpers

const pendingRequest = (client, claimId) =>
  one(client, "select * from document_requests where claim_id = $1 and status <> 'ACCEPTED'", [claimId]);

/** While documents are outstanding the claim stays DOCS_PENDING and the
 *  requested stage is remembered on the request, so no context is lost. */
async function setStatus(client, claimId, status, now) {
  const request = await pendingRequest(client, claimId);
  if (request?.status === "OPEN") {
    await client.query("update document_requests set prior_status = $2 where request_id = $1", [request.request_id, status]);
    return;
  }
  await client.query(
    `update claims set status_updated_at = case when status = $2 then status_updated_at else $3 end, status = $2
     where claim_id = $1`,
    [claimId, status, now]
  );
}

const touch = (client, claimId) => client.query("update claims set version = version where claim_id = $1", [claimId]);

async function missingFor(client, claim) {
  const docs = (await many(client, "select doc_type from claim_documents where claim_id = $1", [claim.claim_id])).map((r) => r.doc_type);
  return { docs, missing: missingDocuments(claim.claim_type, docs).filter((d) => customerDocuments(claim.claim_type).includes(d)) };
}

/**
 * Re-run the engine for a V2 claim and apply the V2 orchestration rules:
 * no payout until there is an assessment, and never an automatic approval.
 */
async function evaluate(client, claimId, now) {
  const claim = await one(client, "select * from claims where claim_id = $1 for update", [claimId]);
  const policy = await one(client, "select * from policies where policy_no = $1 for update", [claim.policy_no]);
  const garage = claim.garage_id
    ? await one(client, "select * from garages where garage_id = $1", [claim.garage_id])
    : { name: "", network: false };
  const others = await many(client, "select claim_id, status, incident_date from claims where policy_no = $1 and claim_id <> $2", [claim.policy_no, claimId]);
  const { docs, missing } = await missingFor(client, claim);
  const estimate = await many(client, "select item, part_type, amount_inr from claim_estimate_lines where claim_id = $1 order by line_no", [claimId]);
  const assessment = await one(client, "select version from assessments where claim_id = $1 and status in ('SUBMITTED','ACCEPTED') order by version desc limit 1", [claimId]);
  const calculable = claim.claim_type === "theft" || Boolean(assessment);
  const ncb = await one(client, "select details from claim_history where claim_id = $1 and action = 'NCB_DECISION' order by id desc limit 1", [claimId]);

  const triage = triageClaim({
    policy,
    garage,
    otherClaimsOnPolicy: others,
    approvedThisYear: approvedInYear(others, policy),
    // A confirmation covers only the assessment the customer saw.
    skipNcbAdvisory: ncb?.details?.confirm === true && ncb.details.assessment_version === (assessment?.version ?? 0),
    claim: {
      claim_type: claim.claim_type,
      incident_date: claim.incident_date,
      reported_at: claim.reported_at,
      declarations: claim.declarations,
      // Until the garage reports, the estimate is not a customer document.
      documents_submitted: calculable ? docs : [...docs, "REPAIR_ESTIMATE"],
      estimate,
    },
  });

  let status = triage.status;
  let { rule, reason } = triage;
  let flags = triage.flags;
  let payable = triage.estimated_payable_inr;
  let breakdown = triage.breakdown;
  if (!calculable) {
    flags = flags.filter((f) => PRE_ASSESSMENT_FLAGS.includes(f));
    payable = null;
    breakdown = null;
    if (!["R1", "R2", "R3"].includes(rule)) {
      status = "MANUAL_REVIEW";
      rule = null;
      reason = "V2: waiting for a garage assessment before the payout can be calculated";
    }
  }
  const engineStatus = rule ? status : null;
  if (status === "FAST_TRACK_APPROVED") status = "MANUAL_REVIEW";

  await client.query(
    `update claims set engine_status = $2, triage_rule = $3, triage_reason = $4, flags = $5,
       estimated_payable_inr = $6, payout_breakdown = $7, missing_documents = $8 where claim_id = $1`,
    [claimId, engineStatus, rule, reason, JSON.stringify(flags), payable,
     breakdown ? JSON.stringify(breakdown) : null, JSON.stringify(missing)]
  );
  await setStatus(client, claimId, status, now);
  await addHistory(client, {
    claimId, occurredAt: now, actor: "ENGINE", action: "TRIAGE_DECISION",
    fromStatus: claim.status, toStatus: status, note: reason,
    details: { rule, engine_status: engineStatus, flags, estimated_payable_inr: payable, assessment_version: assessment?.version ?? null },
  });
  return { triage: { ...triage, status, estimated_payable_inr: payable }, status, missing, garage };
}

/** Send the engine's customer messages. V2 never produces its approval message:
 *  the status is downgraded before this point. */
async function notifyEngine(client, claimId, result, now, includeAck) {
  for (const n of buildNotifications({ claimId, triage: result.triage, garage: result.garage, includeAck })) {
    await addNotification(client, { claimId, createdAt: now, ...n });
  }
}

/** Lock a claim for a consequential action and reject stale or closed ones. */
async function lockClaim(client, claimId, expectedVersion) {
  const claim = await one(client, "select * from claims where claim_id = $1 for update", [claimId]);
  if (!claim) throw notFound("Claim not found");
  if (expectedVersion !== undefined && claim.version !== expectedVersion)
    throw new ApiError(409, "STALE_VERSION", "This claim changed since you opened it. Reload and try again.");
  if (TERMINAL.includes(claim.status)) throw invalidState(`This claim is ${claim.status} and can't be changed`);
  return claim;
}

async function attach(client, claim, fileIds, user, extra = {}) {
  const ids = [...new Set(Array.isArray(fileIds) ? fileIds : [])];
  const files = await many(
    client,
    `select * from attachments where file_id = any($1) and uploader_role = $2 and uploader_id = $3 and not submitted
       and (claim_id is null or claim_id = $4)`,
    [ids, user.role, user.id, claim.claim_id]
  );
  if (files.length !== ids.length) throw bad("One or more files are unknown or already submitted");
  await client.query(
    `update attachments set submitted = true, claim_id = $2, request_id = coalesce($3, request_id),
       assessment_id = coalesce($4, assessment_id) where file_id = any($1)`,
    [ids, claim.claim_id, extra.requestId ?? null, extra.assessmentId ?? null]
  );
  if (user.role === "customer") {
    for (const f of files.filter((x) => DOC_LABELS[x.doc_type])) {
      await client.query("insert into claim_documents (claim_id, doc_type) values ($1,$2) on conflict do nothing", [claim.claim_id, f.doc_type]);
    }
  }
  return files;
}

// ---------------------------------------------------------------- customer

export function validateIntake(body = {}) {
  if (!CLAIM_TYPES.includes(body.claim_type)) throw bad(`claim_type must be one of ${CLAIM_TYPES.join(", ")}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(body.incident_date ?? "") || Number.isNaN(Date.parse(body.incident_date)))
    throw bad("incident_date must be a real date, YYYY-MM-DD");
  if (body.incident_date > istToday()) throw bad("incident_date can't be in the future");
  const description = text(body.description, "description");
  const d = body.declarations;
  for (const key of ["driver_had_valid_licence", "alcohol_involved", "commercial_use"]) {
    if (typeof d?.[key] !== "boolean") throw bad(`declarations.${key} must be true or false`);
  }
  if ("estimate" in body) throw bad("Customers don't provide estimates; the garage does");
  if (needsGarage(body.claim_type) && !body.garage_id) throw bad("garage_id is required for repair claims");
  if (!needsGarage(body.claim_type) && body.garage_id) throw bad("Theft claims don't use a garage");
  return {
    claim_type: body.claim_type,
    incident_date: body.incident_date,
    description,
    garage_id: body.garage_id ?? null,
    declarations: {
      driver_had_valid_licence: d.driver_had_valid_licence,
      alcohol_involved: d.alcohol_involved,
      commercial_use: d.commercial_use,
      ...(typeof d.cause === "string" && d.cause.trim() ? { cause: d.cause.trim().toLowerCase().slice(0, 60) } : {}),
    },
  };
}

export async function intake(user, body, idempotencyKey) {
  const input = validateIntake(body);
  if (body.confirmed !== true) throw bad("confirmed must be true: review the claim before submitting");
  const key = idempotencyKey ?? text(body.idempotency_key, "idempotency_key", 100);
  return runWriteTransaction(async (client) => {
    const existing = await one(client, "select claim_id from claims where policy_no = $1 and idempotency_key = $2", [user.id, key]);
    if (existing) return { claimId: existing.claim_id, replayed: true };
    if (input.garage_id && !(await one(client, "select 1 from garages where garage_id = $1", [input.garage_id])))
      throw bad("Unknown garage_id");
    const now = istNow();
    const { claim_id } = await one(client, "select 'CL-' || lpad(nextval('claim_claim_id_seq')::text, 4, '0') as claim_id");
    await client.query(
      `insert into claims (claim_id, policy_no, claim_type, incident_date, reported_at, garage_id, description,
         declarations, status, status_updated_at, created_at, intake_version, assessment_state, idempotency_key)
       values ($1,$2,$3,$4,$5,$6,$7,$8,'MANUAL_REVIEW',$5,$5,2,$9,$10)`,
      [claim_id, user.id, input.claim_type, input.incident_date, now, input.garage_id, input.description,
       input.declarations, needsGarage(input.claim_type) ? "NOT_REQUESTED" : "NOT_REQUIRED", key]
    );
    await attach(client, { claim_id }, body.file_ids, user);
    await addHistory(client, {
      claimId: claim_id, occurredAt: now, actor: "CUSTOMER", action: "CLAIM_FILED", note: "Claim filed",
      details: { claim_type: input.claim_type, garage_id: input.garage_id },
    });
    await notifyEngine(client, claim_id, await evaluate(client, claim_id, now), now, true);
    return { claimId: claim_id, replayed: false };
  });
}

export async function addDocuments(user, claimId, fileIds) {
  return runWriteTransaction(async (client) => {
    const claim = await lockClaim(client, claimId);
    assertOwnsClaim(user, claim);
    if (claim.intake_version !== 2) throw notFound("Claim not found");
    if (!Array.isArray(fileIds) || !fileIds.length) throw bad("file_ids is required");
    if (!(await missingFor(client, claim)).missing.length) throw invalidState("No mandatory documents are outstanding");
    const files = await attach(client, claim, fileIds, user);
    const now = istNow();
    await addHistory(client, {
      claimId, occurredAt: now, actor: "CUSTOMER", action: "DOCUMENTS_SUBMITTED",
      note: `Customer uploaded: ${labelDocuments(files.map((f) => f.doc_type)).join(", ")}`,
    });
    const { missing } = await missingFor(client, claim);
    if (!missing.length) await notifyEngine(client, claimId, await evaluate(client, claimId, now), now, false);
    else await client.query("update claims set missing_documents = $2 where claim_id = $1", [claimId, JSON.stringify(missing)]);
  });
}

export async function respondToRequest(user, claimId, requestId, body = {}) {
  return runWriteTransaction(async (client) => {
    const claim = await lockClaim(client, claimId);
    assertOwnsClaim(user, claim);
    const request = await one(client, "select * from document_requests where request_id = $1 and claim_id = $2", [requestId, claimId]);
    if (!request) throw notFound("Request not found");
    if (request.status !== "OPEN") throw invalidState("This request has already been answered");
    const items = Array.isArray(body.items) ? body.items : [];
    for (const type of request.items) {
      if (!items.some((i) => i?.doc_type === type && i.file_ids?.length)) throw bad(`Upload ${DOC_LABELS[type] ?? type} to respond`);
    }
    for (const item of items) {
      const files = await attach(client, claim, item.file_ids, user, { requestId });
      if (files.some((f) => f.doc_type !== item.doc_type)) throw bad("A file's type doesn't match the item it answers");
    }
    const now = istNow();
    await client.query(
      "update document_requests set status = 'SUBMITTED', responded_at = $2, response_note = $3 where request_id = $1",
      [requestId, now, String(body.note ?? "").slice(0, 1000) || null]
    );
    await addHistory(client, { claimId, occurredAt: now, actor: "CUSTOMER", action: "DOCUMENT_REQUEST_ANSWERED", note: "Customer sent the requested documents" });
    await setStatus(client, claimId, request.prior_status, now);
    const { missing } = await missingFor(client, claim);
    await client.query("update claims set missing_documents = $2 where claim_id = $1", [claimId, JSON.stringify(missing)]);
    if (request.prior_status === "DOCS_PENDING" && !missing.length)
      await notifyEngine(client, claimId, await evaluate(client, claimId, now), now, false);
    await touch(client, claimId);
  });
}

export async function ncbAnswer(user, claimId, confirm) {
  if (typeof confirm !== "boolean") throw bad("confirm must be true or false");
  return runWriteTransaction(async (client) => {
    const claim = await lockClaim(client, claimId);
    assertOwnsClaim(user, claim);
    if (claim.status !== "CUSTOMER_CONFIRMATION_PENDING") throw invalidState("This claim has no no-claim bonus choice open");
    const { v } = await one(client, "select coalesce(max(version),0)::int as v from assessments where claim_id = $1 and status in ('SUBMITTED','ACCEPTED')", [claimId]);
    const now = istNow();
    await addHistory(client, {
      claimId, occurredAt: now, actor: "CUSTOMER", action: "NCB_DECISION",
      note: confirm ? "Customer confirmed: proceed despite the NCB impact." : "Customer withdrew the claim to keep the NCB discount.",
      details: { confirm, assessment_version: v },
    });
    if (confirm) await evaluate(client, claimId, now);
    else await setStatus(client, claimId, "MANUAL_REVIEW", now);
    await touch(client, claimId);
  });
}

// ---------------------------------------------------------------- officer

/** The single source of which officer actions are legal; views and writes share it. */
export async function officerActions(client, claim) {
  if (TERMINAL.includes(claim.status)) return ["ADD_NOTE"];
  const request = await pendingRequest(client, claim.claim_id);
  const missing = claim.intake_version === 2 ? (await missingFor(client, claim)).missing : claim.missing_documents ?? [];
  const actions = ["ADD_NOTE", "REJECT", "ESCALATE"];
  if (!request) actions.push("REQUEST_DOCUMENTS");
  if (request?.status === "SUBMITTED") actions.push("REVIEW_DOCUMENTS");
  const repair = claim.intake_version === 2 && needsGarage(claim.claim_type);
  if (repair && !missing.length && claim.status !== "REJECT_RECOMMENDED") actions.push("ASSIGN_GARAGE");
  if (repair && claim.assessment_state === "SUBMITTED") actions.push("ACCEPT_ASSESSMENT");
  if (repair && ["SUBMITTED", "ACCEPTED"].includes(claim.assessment_state)) actions.push("REQUEST_REVISION");
  if (!request && !missing.length && (!repair || claim.assessment_state === "ACCEPTED") &&
      claim.status !== "CUSTOMER_CONFIRMATION_PENDING") actions.push("APPROVE");
  return actions;
}

async function officerWrite(claimId, body, action, fn) {
  if (!Number.isInteger(body?.expected_version)) throw bad("expected_version is required");
  return runWriteTransaction(async (client) => {
    const claim = await lockClaim(client, claimId, body.expected_version);
    const allowed = await officerActions(client, claim);
    if (!allowed.includes(action)) {
      if (action === "APPROVE") {
        if (claim.intake_version === 2 && needsGarage(claim.claim_type) && claim.assessment_state !== "ACCEPTED")
          throw new ApiError(409, "ASSESSMENT_INCOMPLETE", "Accept a garage assessment before approving");
        if ((await pendingRequest(client, claimId)) || claim.missing_documents?.length)
          throw new ApiError(409, "DOCUMENTS_OUTSTANDING", "Documents are still outstanding");
      }
      throw invalidState(`${action} isn't available for this claim right now`);
    }
    await fn(client, claim, istNow());
    await touch(client, claimId);
  });
}

const opsHistory = (client, claimId, now, action, note, details) =>
  addHistory(client, { claimId, occurredAt: now, actor: "OPS", action, note, details });

const notifyGarage = (client, claimId, garageId, message, now) =>
  client.query(
    `insert into notifications (claim_id, recipient, garage_id, template, message, created_at)
     values ($1,'GARAGE',$2,'ASSESSMENT_REQUESTED',$3,$4)`,
    [claimId, garageId, message, now]
  );

/** Remove the live estimate so a superseded assessment can't feed a payout. */
async function withdrawEstimate(client, claimId) {
  await client.query("delete from claim_estimate_lines where claim_id = $1", [claimId]);
  await client.query("delete from claim_documents where claim_id = $1 and doc_type = 'REPAIR_ESTIMATE'", [claimId]);
}

export const assignGarage = (claimId, body) =>
  officerWrite(claimId, body, "ASSIGN_GARAGE", async (client, claim, now) => {
    const garage = await one(client, "select * from garages where garage_id = $1", [body.garage_id]);
    if (!garage) throw bad("Unknown garage_id");
    const instructions = text(body.instructions, "instructions");
    const due = body.due_date || null;
    if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || Number.isNaN(Date.parse(due)) || due < istToday()))
      throw bad("due_date must be a date from today onwards");
    const live = await one(client, "select * from garage_assignments where claim_id = $1 and status not in ('DECLINED','SUPERSEDED')", [claimId]);
    if (live && live.garage_id === garage.garage_id) throw invalidState("That garage already has this assignment");
    if (live) await client.query("update garage_assignments set status = 'SUPERSEDED' where assignment_id = $1", [live.assignment_id]);
    // Reassigning invalidates whatever the previous garage reported.
    await client.query("update assessments set status = 'SUPERSEDED' where claim_id = $1 and status <> 'SUPERSEDED'", [claimId]);
    await withdrawEstimate(client, claimId);
    await client.query(
      `insert into garage_assignments (assignment_id, claim_id, garage_id, status, instructions, due_date, created_at)
       values ($1,$2,$3,'REQUESTED',$4,$5,$6)`,
      [randomUUID(), claimId, garage.garage_id, instructions, due, now]
    );
    await client.query("update claims set garage_id = $2, assessment_state = 'REQUESTED' where claim_id = $1", [claimId, garage.garage_id]);
    await evaluate(client, claimId, now);
    await setStatus(client, claimId, "GARAGE_ASSESSMENT_PENDING", now);
    await opsHistory(client, claimId, now, "ASSESSMENT_REQUESTED", `Assessment requested from ${garage.name}`, { garage_id: garage.garage_id });
    await notifyGarage(client, claimId, garage.garage_id, `New inspection request for claim ${claimId}.`, now);
  });

const submittedAssessment = (client, claimId) =>
  one(client, "select * from assessments where claim_id = $1 and status in ('SUBMITTED','ACCEPTED') order by version desc limit 1", [claimId]);

export const acceptAssessment = (claimId, body) =>
  officerWrite(claimId, body, "ACCEPT_ASSESSMENT", async (client, claim, now) => {
    const assessment = await submittedAssessment(client, claimId);
    await client.query("update assessments set status = 'ACCEPTED' where assessment_id = $1", [assessment.assessment_id]);
    await client.query("update garage_assignments set status = 'COMPLETED' where assignment_id = $1", [assessment.assignment_id]);
    await client.query("update claims set assessment_state = 'ACCEPTED' where claim_id = $1", [claimId]);
    await opsHistory(client, claimId, now, "ASSESSMENT_ACCEPTED", `Assessment v${assessment.version} accepted`);
  });

export const requestRevision = (claimId, body) =>
  officerWrite(claimId, body, "REQUEST_REVISION", async (client, claim, now) => {
    const reason = text(body.reason, "reason");
    const assessment = await submittedAssessment(client, claimId);
    await client.query("update assessments set status = 'REVISION_REQUESTED', revision_reason = $2 where assessment_id = $1", [assessment.assessment_id, reason]);
    await client.query("update garage_assignments set status = 'REVISION_REQUESTED', revision_reason = $2 where assignment_id = $1", [assessment.assignment_id, reason]);
    await withdrawEstimate(client, claimId);
    await client.query("update claims set assessment_state = 'REVISION_REQUESTED' where claim_id = $1", [claimId]);
    await evaluate(client, claimId, now);
    await setStatus(client, claimId, "GARAGE_ASSESSMENT_PENDING", now);
    await opsHistory(client, claimId, now, "ASSESSMENT_REVISION_REQUESTED", reason);
    await notifyGarage(client, claimId, claim.garage_id, `Revision requested for claim ${claimId}: ${reason}`, now);
  });

export const requestDocuments = (claimId, body) =>
  officerWrite(claimId, body, "REQUEST_DOCUMENTS", async (client, claim, now) => {
    const items = [...new Set(Array.isArray(body.items) ? body.items : [])];
    if (!items.length || items.some((d) => (!DOC_LABELS[d] && d !== "OTHER") || d === "REPAIR_ESTIMATE"))
      throw bad("items must be customer document codes");
    if (claim.intake_version !== 2) throw invalidState("Legacy claims can't receive uploaded documents");
    const reason = text(body.reason, "reason");
    await client.query(
      `insert into document_requests (request_id, claim_id, status, items, reason, requested_by, requested_at, prior_status)
       values ($1,$2,'OPEN',$3,$4,'officer',$5,$6)`,
      [randomUUID(), claimId, JSON.stringify(items), reason, now, claim.status]
    );
    await client.query(
      "update claims set status = 'DOCS_PENDING', status_updated_at = $2, reminders_sent = 0, last_reminder_at = null where claim_id = $1",
      [claimId, now]
    );
    await opsHistory(client, claimId, now, "DOCUMENTS_REQUESTED", reason, { items, prior_status: claim.status });
    await addNotification(client, {
      claimId, recipient: "CUSTOMER", template: "DOC_REQUEST", createdAt: now, meta: { items },
      message: `We need a bit more for claim ${claimId}: ${labelDocuments(items).join(", ")}. ${reason}`,
    });
  });

export const reviewDocuments = (claimId, requestId, body) =>
  officerWrite(claimId, body, "REVIEW_DOCUMENTS", async (client, claim, now) => {
    const request = await one(client, "select * from document_requests where request_id = $1 and claim_id = $2 and status = 'SUBMITTED'", [requestId, claimId]);
    if (!request) throw notFound("Request not found");
    const accept = body.decision === "ACCEPT";
    if (!accept && body.decision !== "REPLACE") throw bad("decision must be ACCEPT or REPLACE");
    const reason = accept ? String(body.reason ?? "") : text(body.reason, "reason");
    await client.query(
      "update attachments set verification_status = $2 where request_id = $1 and verification_status = 'UNVERIFIED'",
      [requestId, accept ? "ACCEPTED" : "REPLACEMENT_REQUESTED"]
    );
    await opsHistory(client, claimId, now, accept ? "DOCUMENTS_ACCEPTED" : "DOCUMENT_REPLACEMENT_REQUESTED", reason || null);
    if (accept) {
      await client.query("update document_requests set status = 'ACCEPTED' where request_id = $1", [requestId]);
      return;
    }
    await client.query(
      "update document_requests set status = 'OPEN', reason = $2, prior_status = $3, responded_at = null where request_id = $1",
      [requestId, reason, claim.status]
    );
    await client.query(
      "update claims set status = 'DOCS_PENDING', status_updated_at = $2, reminders_sent = 0, last_reminder_at = null where claim_id = $1",
      [claimId, now]
    );
    await addNotification(client, { claimId, recipient: "CUSTOMER", template: "DOC_REQUEST", createdAt: now, message: `Please send a replacement for claim ${claimId}. ${reason}` });
  });

export async function decide(claimId, body) {
  const map = { APPROVE: "APPROVED", REJECT: "REJECTED", ESCALATE: "SENIOR_REVIEW" };
  if (!map[body?.decision]) throw bad("decision must be APPROVE, REJECT or ESCALATE");
  return officerWrite(claimId, body, body.decision, async (client, claim, now) => {
    const note = text(body.note, "note");
    let amount = body.approved_amount_inr ?? null;
    if (amount !== null && (!Number.isInteger(amount) || amount < 0)) throw bad("approved_amount_inr must be a whole number of rupees");
    await changeStatusLocked(client, claimId, map[body.decision], note, amount, false);
    if (body.decision === "ESCALATE") return;
    if (body.decision === "APPROVE") {
      // Zero-dep may have been recomputed just now; never approve above it.
      const fresh = await one(client, "select estimated_payable_inr from claims where claim_id = $1", [claimId]);
      if (amount !== null && amount > fresh.estimated_payable_inr)
        throw bad(`approved_amount_inr can't exceed the engine payout of ${fresh.estimated_payable_inr}`);
      amount = amount ?? fresh.estimated_payable_inr;
      await client.query("update claims set approved_amount_inr = $2 where claim_id = $1", [claimId, amount]);
    }
    // Close anything still waiting on the garage or the customer.
    await client.query("update garage_assignments set status = 'SUPERSEDED' where claim_id = $1 and status in ('REQUESTED','ACCEPTED','REVISION_REQUESTED')", [claimId]);
    await client.query("update document_requests set status = 'ACCEPTED' where claim_id = $1", [claimId]);
    await addNotification(client, {
      claimId, recipient: "CUSTOMER", createdAt: now,
      template: body.decision === "APPROVE" ? "APPROVED" : "DECISION",
      message: body.decision === "APPROVE" ? `Claim ${claimId} is approved for ₹${amount.toLocaleString("en-IN")}.` : `Claim ${claimId} was not approved. ${note}`,
    });
  });
}

export const addNote = (claimId, body) =>
  runWriteTransaction(async (client) => {
    const claim = await one(client, "select version from claims where claim_id = $1 for update", [claimId]);
    if (!claim) throw notFound("Claim not found");
    if (claim.version !== body?.expected_version) throw new ApiError(409, "STALE_VERSION", "This claim changed since you opened it. Reload and try again.");
    await opsHistory(client, claimId, istNow(), "NOTE_ADDED", text(body.note, "note"));
    await touch(client, claimId);
  });

// ---------------------------------------------------------------- garage

async function lockAssignment(client, user, assignmentId) {
  const a = await one(client, "select * from garage_assignments where assignment_id = $1 and garage_id = $2 for update", [assignmentId, user.id]);
  if (!a) throw notFound("Assignment not found");
  return a;
}

export async function answerAssignment(user, assignmentId, accept, reason) {
  return runWriteTransaction(async (client) => {
    const a = await lockAssignment(client, user, assignmentId);
    if (accept && a.status === "ACCEPTED") return a.claim_id; // double click
    if (a.status !== "REQUESTED") throw invalidState(`This assignment is ${a.status}`);
    const now = istNow();
    const why = accept ? null : text(reason, "reason", 1000);
    await lockClaim(client, a.claim_id);
    await client.query("update garage_assignments set status = $2, decline_reason = $3 where assignment_id = $1", [assignmentId, accept ? "ACCEPTED" : "DECLINED", why]);
    await client.query("update claims set assessment_state = $2 where claim_id = $1", [a.claim_id, accept ? "IN_PROGRESS" : "DECLINED"]);
    if (!accept) await setStatus(client, a.claim_id, "MANUAL_REVIEW", now);
    await addHistory(client, { claimId: a.claim_id, occurredAt: now, actor: "GARAGE", action: accept ? "ASSIGNMENT_ACCEPTED" : "ASSIGNMENT_DECLINED", note: why });
    return a.claim_id;
  });
}

export function validateLines(lines) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 100) throw bad("lines needs 1 to 100 entries");
  return lines.map((l) => {
    if (!PART_TYPES.includes(l?.part_type)) throw bad(`part_type must be one of ${PART_TYPES.join(", ")}`);
    if (!["REPAIR", "REPLACE"].includes(l.action)) throw bad("action must be REPAIR or REPLACE");
    if (!Number.isInteger(l.amount_inr) || l.amount_inr < 0 || l.amount_inr > 10_000_000)
      throw bad("amount_inr must be a whole number of rupees");
    return { item: text(l.item, "item", 200), part_type: l.part_type, action: l.action, amount_inr: l.amount_inr };
  });
}

export async function submitAssessment(user, assignmentId, body = {}) {
  const lines = validateLines(body.lines);
  const findings = text(body.findings, "findings", 4000);
  const key = text(body.idempotency_key, "idempotency_key", 100);
  return runWriteTransaction(async (client) => {
    const a = await lockAssignment(client, user, assignmentId);
    const replay = await one(client, "select assessment_id from assessments where assignment_id = $1 and idempotency_key = $2", [assignmentId, key]);
    if (replay) return { assessmentId: replay.assessment_id, replayed: true };
    if (!["ACCEPTED", "REVISION_REQUESTED"].includes(a.status)) throw invalidState(`This assignment is ${a.status}`);
    const claim = await lockClaim(client, a.claim_id);
    const { latest, mine } = await one(
      client,
      `select coalesce(max(version),0)::int as latest, coalesce(max(version) filter (where assignment_id = $2),0)::int as mine
       from assessments where claim_id = $1`,
      [a.claim_id, assignmentId]
    );
    if (body.expected_version !== mine)
      throw new ApiError(409, "STALE_VERSION", "A newer assessment exists. Reload and try again.");
    const id = randomUUID();
    const now = istNow();
    await client.query("update assessments set status = 'SUPERSEDED' where claim_id = $1 and status <> 'SUPERSEDED'", [a.claim_id]);
    await client.query(
      `insert into assessments (assessment_id, assignment_id, claim_id, version, status, findings, submitted_at, idempotency_key)
       values ($1,$2,$3,$4,'SUBMITTED',$5,$6,$7)`,
      [id, assignmentId, a.claim_id, latest + 1, findings, now, key]
    );
    await client.query("delete from claim_estimate_lines where claim_id = $1", [a.claim_id]);
    for (const [i, l] of lines.entries()) {
      await client.query("insert into assessment_lines (assessment_id, line_no, item, part_type, action, amount_inr) values ($1,$2,$3,$4,$5,$6)", [id, i + 1, l.item, l.part_type, l.action, l.amount_inr]);
      await client.query("insert into claim_estimate_lines (claim_id, line_no, item, part_type, amount_inr) values ($1,$2,$3,$4,$5)", [a.claim_id, i + 1, l.item, l.part_type, l.amount_inr]);
    }
    await client.query("insert into claim_documents (claim_id, doc_type) values ($1,'REPAIR_ESTIMATE') on conflict do nothing", [a.claim_id]);
    await attach(client, claim, body.file_ids, user, { assessmentId: id });
    await client.query("update garage_assignments set status = 'SUBMITTED' where assignment_id = $1", [assignmentId]);
    await client.query("update claims set assessment_state = 'SUBMITTED' where claim_id = $1", [a.claim_id]);
    await addHistory(client, { claimId: a.claim_id, occurredAt: now, actor: "GARAGE", action: "ASSESSMENT_SUBMITTED", note: `Assessment v${latest + 1} submitted` });
    const result = await evaluate(client, a.claim_id, now);
    if (result.status === "CUSTOMER_CONFIRMATION_PENDING") await notifyEngine(client, a.claim_id, result, now, false);
    await addNotification(client, { claimId: a.claim_id, recipient: "OPS_LEAD", template: "ASSESSMENT_SUBMITTED", message: `Garage assessment ready for claim ${a.claim_id}.`, createdAt: now });
    return { assessmentId: id, replayed: false };
  });
}
