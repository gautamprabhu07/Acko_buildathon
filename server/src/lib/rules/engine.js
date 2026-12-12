import { missingDocuments } from "./documents.js";
import { calculatePayout } from "./payout.js";
import { computeFlags, exclusionReasons } from "./flags.js";
import { buildNotifications, notificationTemplates } from "./notifications.js";
import { daysBetween } from "../time.js";

export { notificationTemplates, buildNotifications };

/** M-9: NCB at stake = ncb_percent × base_od_premium_inr, rounded to the rupee. */
export function ncbAtStake(policy) {
  return Math.round((policy.ncb_percent * policy.base_od_premium_inr) / 100);
}

/** M-7: policy active on the incident date, inclusive of both ends. */
export function policyActiveOn(policy, incidentDate) {
  return policy.start_date <= incidentDate && incidentDate <= policy.end_date;
}

const inr = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

/**
 * Full Level 2 triage: payout (Part A), flags (B2) and rules R1–R8 (B3),
 * first match wins. Pure and deterministic — no LLM, no I/O.
 *
 * @param {object} context
 *   { policy, garage, claim, otherClaimsOnPolicy, approvedThisYear, skipNcbAdvisory }
 *   claim: { claim_type, incident_date, reported_at, declarations,
 *           documents_submitted, estimate }
 *   skipNcbAdvisory: after the customer confirms the NCB advisory, re-run with
 *   this true so R6 doesn't fire again.
 */
export function triageClaim(context) {
  const { policy, garage, claim, otherClaimsOnPolicy = [], approvedThisYear = 0 } = context;
  const skipNcbAdvisory = Boolean(context.skipNcbAdvisory);

  const policyIsActive = policyActiveOn(policy, claim.incident_date);
  const exclusions = exclusionReasons(claim.declarations);
  const zeroDepAvailable = policy.zero_dep_addon && approvedThisYear < 2; // M-5
  const ncb = ncbAtStake(policy);

  const payout = calculatePayout({ policy, claim, zeroDepAvailable });
  const missing = missingDocuments(claim.claim_type, claim.documents_submitted ?? []);

  // B2 flags on the unforced payout; HIGH_VALUE is dropped below when R1/R2
  // force the payout to ₹0, since a rejected claim pays nothing.
  const { flags: b2Flags, duplicateOf } = computeFlags({
    policy,
    claim,
    grossEstimateInr: payout.gross_estimate_inr,
    estimatedPayableInr: payout.estimated_payable_inr,
    approvedThisYear,
    otherClaimsOnPolicy,
    policyIsActive,
  });

  // --- triage, first match wins -------------------------------------------------
  let rule;
  let status;
  let reason;
  let payable = payout.estimated_payable_inr;

  if (!policyIsActive) {
    rule = "R1";
    status = "REJECT_RECOMMENDED";
    payable = 0;
    reason = `R1: policy ${policy.policy_no} was not active on ${claim.incident_date} (valid ${policy.start_date} to ${policy.end_date})`;
  } else if (exclusions.length > 0) {
    rule = "R2";
    status = "REJECT_RECOMMENDED";
    payable = 0;
    reason = `R2: excluded — ${exclusions.join("; ")} (M-6)`;
  } else if (missing.length > 0) {
    rule = "R3";
    status = "DOCS_PENDING";
    reason = `R3: waiting for documents: ${missing.join(", ")}`;
  } else if (
    claim.claim_type === "theft" ||
    payout.gross_estimate_inr > 0.75 * policy.idv_inr ||
    payout.estimated_payable_inr > 100000
  ) {
    rule = "R4";
    status = "SENIOR_REVIEW";
    reason =
      claim.claim_type === "theft"
        ? "R4: theft claim — senior review"
        : payout.gross_estimate_inr > 0.75 * policy.idv_inr
          ? `R4: gross estimate ${inr(payout.gross_estimate_inr)} is more than 75% of the IDV ${inr(policy.idv_inr)} — total-loss candidate`
          : `R4: estimated payout ${inr(payout.estimated_payable_inr)} is above ${inr(100000)}`;
  } else {
    const early = b2Flags.includes("EARLY_CLAIM");
    const late = b2Flags.includes("LATE_INTIMATION");
    const dup = b2Flags.includes("DUPLICATE_SUSPECTED");
    if (early || late || dup) {
      rule = "R5";
      status = "MANUAL_REVIEW";
      const clauses = [];
      if (early) clauses.push("filed within 15 days of the policy start date");
      if (late)
        clauses.push(`reported ${daysBetween(claim.incident_date, claim.reported_at.slice(0, 10))} days after the incident (more than 7)`);
      if (dup) clauses.push(`possible duplicate of ${duplicateOf.claim_id}`);
      reason = `R5: ${clauses.join(" and ")} — manual review`;
    } else if (!skipNcbAdvisory && ncb > 0 && payable < ncb) {
      rule = "R6";
      status = "CUSTOMER_CONFIRMATION_PENDING";
      reason = `R6: payout ${inr(payable)} is less than the no-claim bonus at stake (${inr(ncb)}) — the customer should decide whether claiming is worth it`;
    } else if (payable <= 25000 && garage.network) {
      rule = "R7";
      status = "FAST_TRACK_APPROVED";
      reason = `R7: payout ${inr(payable)} ≤ ${inr(25000)} and ${garage.name} is a network garage → fast track`;
    } else {
      rule = "R8";
      status = "MANUAL_REVIEW";
      reason = `R8: needs a reviewer — ${
        payable > 25000
          ? `payout ${inr(payable)} is above the ${inr(25000)} fast-track limit`
          : `${garage.name} is not a network garage`
      }`;
    }
  }

  // --- flags ----------------------------------------------------------------------
  // B2 flags are computed on every claim; the rule that fires adds its own flag.
  const flags = [...b2Flags];
  if (rule === "R1" || rule === "R2") {
    // Forced ₹0 payout: drop HIGH_VALUE (a rejected claim pays nothing).
    const i = flags.indexOf("HIGH_VALUE");
    if (i !== -1) flags.splice(i, 1);
  }
  if (rule === "R1") flags.push("POLICY_INACTIVE");
  if (rule === "R2") flags.push("EXCLUSION");
  if (rule === "R6") flags.push("NCB_ADVISORY");

  return {
    status,
    flags,
    rule,
    reason,
    estimated_payable_inr: payable,
    missing_documents: missing,
    breakdown: payout.breakdown,
    gross_estimate_inr: payout.gross_estimate_inr,
    zero_dep_applied: zeroDepAvailable,
    ncb_at_stake_inr: ncb,
    approved_claims_this_policy_year: approvedThisYear,
  };
}
