// Read models. Each role gets only what it needs.
import { query } from "../db.js";
import { DOC_LABELS, FLAG_MEANINGS } from "../lib/constants.js";
import { policyActiveOn } from "../lib/rules/engine.js";
import { getClaimBundle } from "../repo/claims.js";
import { notFound } from "./errors.js";
import { publicFile } from "./files.js";
import { TERMINAL, customerDocuments, officerActions } from "./service.js";

const rows = async (sql, params) => (await query(sql, params)).rows;

export const assignmentView = (a) => ({
  assignment_id: a.assignment_id, claim_id: a.claim_id, garage_id: a.garage_id, status: a.status,
  instructions: a.instructions, due_date: a.due_date, decline_reason: a.decline_reason,
  revision_reason: a.revision_reason, created_at: a.created_at,
});

export async function assessmentsFor(where, params) {
  const list = await rows(`select * from assessments where ${where} order by version`, params);
  const ids = list.map((a) => a.assessment_id);
  const lines = await rows("select * from assessment_lines where assessment_id = any($1) order by line_no", [ids]);
  const files = await rows("select * from attachments where assessment_id = any($1) order by created_at", [ids]);
  return list.map((a) => {
    const own = lines.filter((l) => l.assessment_id === a.assessment_id);
    return {
      assessment_id: a.assessment_id, version: a.version, status: a.status, findings: a.findings,
      lines: own.map(({ item, part_type, action, amount_inr }) => ({ item, part_type, action, amount_inr })),
      gross_amount_inr: own.reduce((s, l) => s + l.amount_inr, 0),
      submitted_at: a.submitted_at, revision_reason: a.revision_reason,
      files: files.filter((f) => f.assessment_id === a.assessment_id).map(publicFile),
    };
  });
}

function nextSteps(claim, missing, request) {
  if (claim.status === "REJECTED") return ["This claim was not approved. No payout is made."];
  if (claim.status === "APPROVED" || claim.status === "SETTLED") return ["Your claim is approved."];
  if (claim.status === "AUTO_CLOSED") return ["This claim was closed because documents weren't received."];
  if (request?.status === "OPEN") return ["Upload the documents your claims officer asked for."];
  if (missing.length) return [`Upload: ${missing.map((d) => DOC_LABELS[d]).join(", ")}`];
  if (claim.status === "CUSTOMER_CONFIRMATION_PENDING") return ["Decide whether to continue: claiming affects your no-claim bonus."];
  if (claim.status === "GARAGE_ASSESSMENT_PENDING") return ["A garage is inspecting your car. Nothing is needed from you."];
  return ["A claims officer is reviewing your claim."];
}

export function summary(claim) {
  const closed = TERMINAL.includes(claim.status);
  return {
    claim_id: claim.claim_id, claim_type: claim.claim_type, incident_date: claim.incident_date,
    status: claim.status, assessment_state: claim.assessment_state,
    payout_state: claim.estimated_payable_inr === null ? "PENDING_ASSESSMENT" : "CALCULATED",
    estimated_payable_inr: claim.estimated_payable_inr, approved_amount_inr: claim.approved_amount_inr,
    version: claim.version, updated_at: claim.status_updated_at,
    reported_at: claim.reported_at, missing_documents: closed ? [] : claim.missing_documents ?? [],
    reminders_sent: claim.reminders_sent, last_reminder_at: claim.last_reminder_at,
    action_required: !closed && ["DOCS_PENDING", "CUSTOMER_CONFIRMATION_PENDING"].includes(claim.status),
  };
}

export async function claimView(claimId, role) {
  const bundle = await getClaimBundle(claimId);
  if (!bundle || (role === "customer" && bundle.claim.intake_version !== 2)) throw notFound("Claim not found");
  const { claim, documents, estimate, history, notifications } = bundle;
  const files = await rows("select * from attachments where claim_id = $1 and submitted order by created_at", [claimId]);
  const requests = await rows("select * from document_requests where claim_id = $1 order by requested_at", [claimId]);
  const required = customerDocuments(claim.claim_type);
  const missing = TERMINAL.includes(claim.status) ? [] : required.filter((d) => !documents.includes(d));
  const view = {
    ...summary(claim),
    document_request_status: requests.find((r) => r.status !== "ACCEPTED")?.status ?? null,
    description: claim.description,
    declarations: claim.declarations,
    garage: claim.garage_id ? { garage_id: claim.garage_id, name: claim.garage_name, city: claim.garage_city, network: claim.garage_network } : null,
    documents: { required, submitted: documents, missing },
    files: files.map(publicFile),
    document_requests: requests.map((r) => ({
      request_id: r.request_id, claim_id: r.claim_id, status: r.status,
      items: r.items.map((d) => ({ doc_type: d, label: DOC_LABELS[d] ?? "Other document" })),
      reason: r.reason, requested_by: r.requested_by, requested_at: r.requested_at,
      responded_at: r.responded_at, response_note: r.response_note, prior_status: r.prior_status,
      files: files.filter((f) => f.request_id === r.request_id).map(publicFile),
    })),
    breakdown: claim.payout_breakdown,
    next_steps: nextSteps(claim, missing, requests.find((r) => r.status === "OPEN")),
    timeline: history
      // Engine reasoning and internal notes stay on the officer side.
      .filter((h) => role === "officer" || (h.actor !== "ENGINE" && h.action !== "NOTE_ADDED"))
      .map((h) => ({ occurred_at: h.occurred_at, actor: h.actor, action: h.action, note: h.note })),
  };
  if (role !== "officer") return view;

  const assignments = await rows("select * from garage_assignments where claim_id = $1 order by created_at", [claimId]);
  return {
    ...view,
    policy_no: claim.policy_no,
    intake_version: claim.intake_version,
    policy: {
      policy_no: claim.policy_no, holder_first_name: claim.holder_first_name, vehicle_make_model: claim.vehicle_make_model,
      vehicle_reg_no: claim.vehicle_reg_no, idv_inr: claim.idv_inr, start_date: claim.start_date, end_date: claim.end_date,
      zero_dep_addon: claim.zero_dep_addon, ncb_percent: claim.ncb_percent, base_od_premium_inr: claim.base_od_premium_inr,
      active_on_incident_date: policyActiveOn(claim, claim.incident_date),
    },
    flags: (claim.flags ?? []).map((flag) => ({ flag, meaning: FLAG_MEANINGS[flag] ?? null })),
    engine: claim.triage_rule
      ? { rule: claim.triage_rule, status: claim.engine_status ?? claim.status, reason: claim.triage_reason }
      : null,
    estimate,
    assignments: assignments.map(assignmentView),
    assessments: await assessmentsFor("claim_id = $1", [claimId]),
    history,
    notifications,
    allowed_actions: await officerActions({ query }, claim),
  };
}
