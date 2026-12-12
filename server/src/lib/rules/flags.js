import { daysBetween } from "../time.js";

/**
 * M-6 exclusions. Returns human-readable reasons (empty array = no exclusion).
 * Unknown/missing declarations are treated as not excluded: only an explicit
 * false/true/cause triggers the corresponding exclusion.
 */
export function exclusionReasons(declarations = {}) {
  const reasons = [];
  if (declarations.driver_had_valid_licence === false)
    reasons.push("the driver had no valid licence");
  if (declarations.alcohol_involved === true)
    reasons.push("alcohol or drugs were involved");
  if (declarations.commercial_use === true)
    reasons.push("the private car was used commercially");
  if (["mechanical_breakdown", "electrical_breakdown", "wear_and_tear"].includes(declarations.cause))
    reasons.push(`the cause was ${declarations.cause.replace(/_/g, " ")}`);
  return reasons;
}

/**
 * B2 flags, computed on every new claim — except the rule flags
 * (POLICY_INACTIVE, EXCLUSION, NCB_ADVISORY), which the triage rule that fires
 * owns. HIGH_VALUE uses the final estimated payout, so it never fires on claims
 * forced to ₹0 by R1/R2.
 *
 * @param {object} args { policy, claim, grossEstimateInr, estimatedPayableInr,
 *                        approvedThisYear, otherClaimsOnPolicy, policyIsActive }
 * @returns {string[]} flags in kit order: EARLY_CLAIM, LATE_INTIMATION,
 *   DUPLICATE_SUSPECTED, TOTAL_LOSS_CANDIDATE, HIGH_VALUE, ZERO_DEP_EXHAUSTED
 */
export function computeFlags({
  policy,
  claim,
  grossEstimateInr,
  estimatedPayableInr,
  approvedThisYear,
  otherClaimsOnPolicy = [],
  policyIsActive,
}) {
  const flags = [];

  // EARLY_CLAIM: incident less than 15 days after the policy start date.
  // If the incident predates the policy, R1 covers it — no early-claim flag.
  const daysSinceStart = daysBetween(policy.start_date, claim.incident_date);
  if (policyIsActive && daysSinceStart >= 0 && daysSinceStart < 15)
    flags.push("EARLY_CLAIM");

  // LATE_INTIMATION: reported_at date more than 7 days after the incident date.
  const reportedDate = String(claim.reported_at ?? "").slice(0, 10);
  if (daysBetween(claim.incident_date, reportedDate) > 7)
    flags.push("LATE_INTIMATION");

  // DUPLICATE_SUSPECTED: live claim (not REJECTED/AUTO_CLOSED) on the same
  // policy with an incident date within 3 days of this one.
  const duplicateOf = otherClaimsOnPolicy.find(
    (o) =>
      !["REJECTED", "AUTO_CLOSED"].includes(o.status) &&
      Math.abs(daysBetween(o.incident_date, claim.incident_date)) <= 3
  );
  if (duplicateOf) flags.push("DUPLICATE_SUSPECTED");

  // TOTAL_LOSS_CANDIDATE: not theft, gross estimate (before depreciation)
  // more than 75% of the IDV.
  if (claim.claim_type !== "theft" && grossEstimateInr > 0.75 * policy.idv_inr)
    flags.push("TOTAL_LOSS_CANDIDATE");

  // HIGH_VALUE: estimated payout more than ₹1,00,000.
  if (estimatedPayableInr > 100000) flags.push("HIGH_VALUE");

  // ZERO_DEP_EXHAUSTED: policy has zero-dep but 2 approved claims already
  // exist this policy year (M-5).
  if (policy.zero_dep_addon && approvedThisYear >= 2) flags.push("ZERO_DEP_EXHAUSTED");

  return { flags, duplicateOf };
}
