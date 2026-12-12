import express from "express";
import cors from "cors";
import { FLAG_MEANINGS, DOC_LABELS, STATUSES, CLAIM_TYPES, REQUIRED_DOCUMENTS } from "./lib/constants.js";
import { labelDocuments } from "./lib/rules/documents.js";
import { exclusionReasons } from "./lib/rules/flags.js";
import {
  getPolicy,
  getGarage,
  listGarages,
  listPolicies,
  getClaimBundle,
  listClaims,
  fileClaim,
  submitDocuments,
  opsChangeStatus,
  opsAddNote,
  ncbDecision,
  ncbAtStake,
  policyActiveOn,
  ValidationError,
} from "./repo/claims.js";
import { resetToSeed } from "./reset.js";
import { runSlaJob } from "./repo/sla.js";
import { aiRouter } from "./ai/routes.js";
import { v2Router, guardLegacy } from "./v2/routes.js";
import { query } from "./db.js";
import { istNow } from "./lib/time.js";

const app = express();
// Express 4 ignores rejected promises; without this one bad request ends the process.
for (const method of ["get", "post"]) {
  const register = app[method].bind(app);
  app[method] = (path, ...handlers) =>
    handlers.length
      ? register(path, ...handlers.map((fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)))
      : register(path); // app.get(name) reads a setting
}
app.use(cors()); // customer (3000) and ops (3001) are separate origins
app.use(express.json({ limit: "1mb" }));

app.use("/api/v2", v2Router);
app.use("/api", guardLegacy); // V2 claims are reachable only through /api/v2

// ---------------------------------------------------------------- shared

function flagDetails(flags) {
  return (flags ?? []).map((f) => ({ flag: f, meaning: FLAG_MEANINGS[f] ?? null }));
}

function nextStepsFor(claim, history = []) {
  switch (claim.status) {
    case "DOCS_PENDING": {
      const missing = claim.missing_documents ?? [];
      const steps = [];
      if (missing.length)
        steps.push(`Share these documents: ${labelDocuments(missing).join(", ")}`);
      steps.push("You'll get a reminder if we're still waiting. Claims auto-close after 3 reminders and 15 days.");
      return steps;
    }
    case "CUSTOMER_CONFIRMATION_PENDING": {
      // Once the customer has answered the R6 advisory, the "confirm" prompt is
      // stale - say what their recorded choice means for the claim instead.
      const decision = lastEntry(history, "NCB_DECISION");
      if (decision) {
        const continued =
          decision.details?.confirm === true || /confirmed|proceed/i.test(decision.note ?? "");
        return continued
          ? [
              "You chose to continue with the claim. A claims executive will confirm the next step.",
              "No payout is made until the claim is reviewed.",
            ]
          : [
              "You chose to keep your no-claim bonus. A claims executive will confirm the claim is closed.",
              "No payout is made on this claim.",
            ];
      }
      return [
        "This payout is smaller than the no-claim bonus you'd lose at renewal. Confirm whether you want to go ahead.",
        "If you withdraw the claim, your NCB discount stays intact.",
      ];
    }
    case "FAST_TRACK_APPROVED":
    case "APPROVED":
      return [
        claim.approved_amount_inr
          ? `Approved for ₹${claim.approved_amount_inr}. Cashless repair at ${claim.garage_name}${claim.garage_network ? "" : " (non-network: you pay the garage and claim reimbursement)"}.`
          : `Approved. Drop your car at ${claim.garage_name}.`,
        "Pick a service date with the garage. Payment goes to the garage directly for network garages.",
      ];
    case "MANUAL_REVIEW":
    case "SENIOR_REVIEW":
      return ["A claims executive is reviewing your claim. They may call you for details.", "No action needed from you right now."];
    case "SETTLED":
      return ["This claim is settled. Nothing more to do."];
    case "REJECTED": {
      const reason = rejectionReason(claim, history);
      if (!reason) {
        return [
          "This claim was rejected. Contact support with your claim number if you need the details.",
          "No payout is made on a rejected claim.",
        ];
      }
      return [
        reason.fromNote
          ? `This claim was rejected. ${reason.text}`
          : `This claim was rejected because ${reason.text}.`,
        "No payout is made on a rejected claim.",
      ];
    }
    case "REJECT_RECOMMENDED":
      return ["A reviewer is doing a final check before any decision reaches you."];
    case "AUTO_CLOSED":
      return ["We closed this claim automatically because we didn't receive the documents. Reply here to reopen it."];
    default:
      return ["We'll update you here as your claim moves."];
  }
}

/** Closed claims keep their records, but never ask the customer for anything. */
const CLOSED_STATUSES = ["REJECTED", "SETTLED", "AUTO_CLOSED"];

// Seed/import bookkeeping is not an explanation the customer should see.
const INTERNAL_NOTE = /imported from seed|level\s*2|stub/i;

function lastEntry(history = [], action) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i].action === action) return history[i];
  }
  return null;
}

/**
 * Why a closed claim was declined: a rejection note from ops wins, else the
 * declarations that exclude cover. Null when neither exists - never invent a
 * reason for a historical claim.
 */
function rejectionReason(claim, history) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i];
    if (!entry.note || INTERNAL_NOTE.test(entry.note)) continue;
    const rejectedHere = entry.action === "STATUS_CHANGED" && entry.to_status === "REJECTED";
    if (rejectedHere || entry.action === "NOTE_ADDED")
      return { text: entry.note, fromNote: true };
  }
  const reasons = exclusionReasons(claim.declarations ?? {});
  return reasons.length ? { text: reasons.join(" and "), fromNote: false } : null;
}

/** What the customer sees for one claim: plain-language payout and next steps. */
function customerClaimView(bundle) {
  const { claim, documents, estimate, history, notifications } = bundle;
  const policy = {
    policy_no: claim.policy_no,
    holder_first_name: claim.holder_first_name,
    vehicle_make_model: claim.vehicle_make_model,
    vehicle_reg_no: claim.vehicle_reg_no,
    idv_inr: claim.idv_inr,
    start_date: claim.start_date,
    end_date: claim.end_date,
    zero_dep_addon: claim.zero_dep_addon,
    active_on_incident_date: policyActiveOn(claim, claim.incident_date),
  };
  const payout = {
    estimated_payable_inr: claim.estimated_payable_inr,
    approved_amount_inr: claim.approved_amount_inr,
    customer_pays_garage: !claim.garage_network,
    // Line-by-line depreciation, deductible and IDV cap, so the customer can
    // see why the payout is what it is (null on pre-automation seed claims).
    breakdown: claim.payout_breakdown,
  };
  const closed = CLOSED_STATUSES.includes(claim.status);
  const missing = closed ? [] : claim.missing_documents ?? [];
  return {
    claim_id: claim.claim_id,
    claim_type: claim.claim_type,
    incident_date: claim.incident_date,
    reported_at: claim.reported_at,
    status: claim.status,
    status_updated_at: claim.status_updated_at,
    // Engine verdicts, so the client never re-derives payout or NCB eligibility.
    flags: claim.flags ?? [],
    description: claim.description,
    garage: {
      garage_id: claim.garage_id,
      name: claim.garage_name,
      city: claim.garage_city,
      network: claim.garage_network,
    },
    policy,
    documents: {
      submitted: documents,
      required: REQUIRED_DOCUMENTS[claim.claim_type] ?? [],
      // A closed claim never has outstanding documents; the customer can't (and
      // shouldn't) act on them.
      missing,
      missing_labels: labelDocuments(missing),
      action_required: !closed && missing.length > 0,
    },
    estimate,
    payout,
    ncb_at_stake_inr: ncbAtStake(claim),
    next_steps: nextStepsFor(claim, history),
    timeline: history.map((h) => ({
      occurred_at: h.occurred_at,
      actor: h.actor,
      action: h.action,
      from_status: h.from_status,
      to_status: h.to_status,
      note: h.note,
    })),
    notifications: notifications
      .filter((n) => n.recipient === "CUSTOMER")
      .map((n) => ({ template: n.template, message: n.message, created_at: n.created_at })),
  };
}

/** What ops sees for one claim: the full record plus why it was routed here. */
function opsClaimView(bundle) {
  const { claim, documents, estimate, history, notifications } = bundle;
  return {
    claim_id: claim.claim_id,
    policy_no: claim.policy_no,
    claim_type: claim.claim_type,
    incident_date: claim.incident_date,
    reported_at: claim.reported_at,
    garage_id: claim.garage_id,
    description: claim.description,
    declarations: claim.declarations,
    status: claim.status,
    status_updated_at: claim.status_updated_at,
    reminders_sent: claim.reminders_sent,
    last_reminder_at: claim.last_reminder_at,
    approved_amount_inr: claim.approved_amount_inr,
    created_at: claim.created_at,
    policy: {
      policy_no: claim.policy_no,
      holder_first_name: claim.holder_first_name,
      city: claim.policy_city,
      vehicle_make_model: claim.vehicle_make_model,
      vehicle_reg_no: claim.vehicle_reg_no,
      first_registration_date: claim.first_registration_date,
      idv_inr: claim.idv_inr,
      start_date: claim.start_date,
      end_date: claim.end_date,
      zero_dep_addon: claim.zero_dep_addon,
      ncb_percent: claim.ncb_percent,
      base_od_premium_inr: claim.base_od_premium_inr,
      active_on_incident_date: policyActiveOn(claim, claim.incident_date),
    },
    garage: {
      garage_id: claim.garage_id,
      name: claim.garage_name,
      city: claim.garage_city,
      network: claim.garage_network,
    },
    documents,
    estimate,
    triage: {
      rule: claim.triage_rule,
      reason: claim.triage_reason,
      flags: flagDetails(claim.flags),
      missing_documents: claim.missing_documents,
      estimated_payable_inr: claim.estimated_payable_inr,
      ncb_at_stake_inr: ncbAtStake(claim),
    },
    payout: {
      estimated_payable_inr: claim.estimated_payable_inr,
      approved_amount_inr: claim.approved_amount_inr,
      breakdown: claim.payout_breakdown,
    },
    history,
    notifications,
  };
}

// ---------------------------------------------------------------- meta

app.get("/api/health", (req, res) => res.json({ ok: true, now: istNow() }));

app.get("/api/meta", (req, res) =>
  res.json({
    statuses: STATUSES,
    claim_types: CLAIM_TYPES,
    required_documents: REQUIRED_DOCUMENTS,
    flag_meanings: FLAG_MEANINGS,
    document_labels: DOC_LABELS,
  })
);

app.get("/api/garages", async (req, res) => res.json({ garages: await listGarages() }));

app.get("/api/policies", async (req, res) => res.json({ policies: await listPolicies() }));

// Customer identifies their policy: policy number plus vehicle registration.
app.get("/api/policies/:policyNo", async (req, res) => {
  const policy = await getPolicy(req.params.policyNo);
  if (!policy) return res.status(404).json({ error: `Unknown policy_no "${req.params.policyNo}"` });
  const regNo = req.query.reg_no;
  if (regNo && regNo.toUpperCase() !== policy.vehicle_reg_no.toUpperCase()) {
    return res.status(400).json({ error: "Policy number and vehicle registration do not match" });
  }
  res.json({ policy });
});

// ---------------------------------------------------------------- judges' contract (Part C) — do not rename fields

app.post("/api/admin/reset", async (req, res) => {
  const counts = await resetToSeed();
  res.json({ ok: true, ...counts });
});

app.post("/api/claims", async (req, res) => {
  try {
    const result = await fileClaim(req.body ?? {});
    res.status(201).json(result);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

app.post("/api/admin/run-sla", async (req, res) => {
  const now = req.body?.now;
  if (now && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(now))
    return res.status(400).json({ error: "now must be YYYY-MM-DDTHH:mm:ss (IST, no timezone suffix)" });
  const actions = await runSlaJob(now);
  res.json({ actions });
});

// ---------------------------------------------------------------- customer app (port 3000)

app.get("/api/claims", async (req, res) => {
  let rows = await listClaims({
    policy_no: req.query.policy_no,
    status: req.query.status,
  });
  rows = rows.filter((c) => c.intake_version === 1);
  res.json({
    claims: rows.map((c) => ({
      claim_id: c.claim_id,
      claim_type: c.claim_type,
      incident_date: c.incident_date,
      status: c.status,
      status_updated_at: c.status_updated_at,
      vehicle_make_model: c.vehicle_make_model,
      vehicle_reg_no: c.vehicle_reg_no,
      estimated_payable_inr: c.estimated_payable_inr,
      missing_documents: c.missing_documents,
    })),
  });
});

app.get("/api/claims/:claimId", async (req, res) => {
  const bundle = await getClaimBundle(req.params.claimId);
  if (!bundle) return res.status(404).json({ error: `Unknown claim "${req.params.claimId}"` });
  res.json(customerClaimView(bundle));
});

app.post("/api/claims/:claimId/documents", async (req, res) => {
  try {
    const bundle = await getClaimBundle(req.params.claimId);
    if (!bundle) return res.status(404).json({ error: `Unknown claim "${req.params.claimId}"` });
    if (CLOSED_STATUSES.includes(bundle.claim.status))
      return res
        .status(409)
        .json({ error: "This claim is closed, so documents can no longer be added." });

    const result = await submitDocuments(
      req.params.claimId,
      req.body?.documents,
      req.body?.note
    );
    res.json(result);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

// Customer answers the NCB advisory (R6): confirm and continue, or withdraw for ops to close.
app.post("/api/claims/:claimId/ncb-decision", async (req, res) => {
  try {
    const bundle = await getClaimBundle(req.params.claimId);
    if (!bundle) return res.status(404).json({ error: `Unknown claim "${req.params.claimId}"` });
    const { claim, history } = bundle;
    if (claim.status !== "CUSTOMER_CONFIRMATION_PENDING" || !(claim.flags ?? []).includes("NCB_ADVISORY"))
      return res
        .status(409)
        .json({ error: "This claim has no no-claim bonus choice open." });
    if (lastEntry(history, "NCB_DECISION"))
      return res.status(409).json({ error: "A no-claim bonus decision was already recorded." });

    const result = await ncbDecision(req.params.claimId, req.body?.confirm);
    res.json(result);
  } catch (err) {
    if (err instanceof ValidationError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

// ---------------------------------------------------------------- ops app (port 3001)

app.get("/api/ops/claims", async (req, res) => {
  let rows = await listClaims(req.query);
  rows = rows.filter((c) => c.intake_version === 1);
  res.json({
    claims: rows.map((c) => ({
      claim_id: c.claim_id,
      policy_no: c.policy_no,
      holder_first_name: c.holder_first_name,
      vehicle_reg_no: c.vehicle_reg_no,
      claim_type: c.claim_type,
      incident_date: c.incident_date,
      reported_at: c.reported_at,
      status: c.status,
      status_updated_at: c.status_updated_at,
      flags: c.flags,
      missing_documents: c.missing_documents,
      estimated_payable_inr: c.estimated_payable_inr,
      approved_amount_inr: c.approved_amount_inr,
      garage_id: c.garage_id,
      garage_name: c.garage_name,
      garage_network: c.garage_network,
      triage_rule: c.triage_rule,
      triage_reason: c.triage_reason,
      reminders_sent: c.reminders_sent,
      last_reminder_at: c.last_reminder_at, // needed by ops UI for the B5 72h reminder clock
      created_at: c.created_at,
    })),
  });
});

app.get("/api/ops/claims/:claimId", async (req, res) => {
  const bundle = await getClaimBundle(req.params.claimId);
  if (!bundle) return res.status(404).json({ error: `Unknown claim "${req.params.claimId}"` });
  res.json(opsClaimView(bundle));
});

app.post("/api/ops/claims/:claimId/status", async (req, res) => {
  try {
    const result = await opsChangeStatus(
      req.params.claimId,
      req.body?.status,
      req.body?.note,
      req.body?.approved_amount_inr,
      req.body?.override_withdrawal === true
    );
    res.json({ claim_id: req.params.claimId, ...result });
  } catch (err) {
    if (err instanceof ValidationError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

app.post("/api/ops/claims/:claimId/notes", async (req, res) => {
  try {
    const result = await opsAddNote(req.params.claimId, req.body?.note);
    res.json({ claim_id: req.params.claimId, ...result });
  } catch (err) {
    if (err instanceof ValidationError) return res.status(err.status).json({ error: err.message });
    throw err;
  }
});

app.get("/api/ops/notifications", async (req, res) => {
  const params = [];
  const where = [];
  if (req.query.claim_id) where.push(`claim_id = $${params.push(req.query.claim_id)}`);
  if (req.query.recipient) where.push(`recipient = $${params.push(req.query.recipient)}`);
  if (req.query.template) where.push(`template = $${params.push(req.query.template)}`);
  const { rows } = await query(
    `select id, claim_id, recipient, template, message, created_at, meta
     from notifications ${where.length ? `where ${where.join(" and ")} and` : "where"}
       claim_id not in (select claim_id from claims where intake_version = 2)
     order by id desc limit 500`,
    params
  );
  res.json({ notifications: rows });
});

// ---------------------------------------------------------------- Level 3 agents (owned by the AI track; registered by S1's app.js)

app.use("/api/ai", aiRouter);

// ---------------------------------------------------------------- errors

app.use((req, res) => res.status(404).json({ error: `No route: ${req.method} ${req.path}` }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status ?? 500).json({ error: err.message ?? "Internal server error" });
});

export default app;
