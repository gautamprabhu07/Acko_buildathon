import { missingDocuments } from "./documents.js";

/**
 * Triage engine — PLACEHOLDER for Level 2.
 *
 * Level 2 replaces the body of triageClaim() with the full playbook
 * (02-rules Part A + B), as pure functions:
 *   - payout:    depreciation by part type and car age (M-4), zero-dep with its
 *                2-claim limit (M-5), ₹1,000 deductible (M-3), IDV cap (M-2),
 *                theft = IDV - deductible (M-2), rounding half-up once
 *   - flags:     EARLY_CLAIM, LATE_INTIMATION, DUPLICATE_SUSPECTED,
 *                TOTAL_LOSS_CANDIDATE, HIGH_VALUE, ZERO_DEP_EXHAUSTED (B2)
 *   - triage:    rules R1-R8, first match wins (B3), including the NCB advisory
 *   - notifications: B4 (ACK, DOCS_MISSING, APPROVED, NCB_ADVISORY; rejections silent)
 *
 * Until then this stub implements only the document check (B1) and R3-style
 * docs pending, so Level 1 has a working file -> queue -> track flow.
 *
 * @param {object} input  claim fields + policy + garage rows
 * @param {object} context  { approvedClaimsThisPolicyYear: number } (Level 2)
 */
export function triageClaim(input, context = {}) {
  const missing = missingDocuments(input.claim_type, input.documents_submitted ?? []);
  const status = missing.length > 0 ? "DOCS_PENDING" : "MANUAL_REVIEW";
  return {
    status,
    flags: [],
    missing_documents: missing,
    estimated_payable_inr: null, // Level 2 payout calculator fills this in
    rule: null,
    reason:
      "Provisional triage (document check only). The Level 2 rules engine (R1-R8, payout, flags) is pending.",
    approved_claims_this_policy_year: context.approvedClaimsThisPolicyYear ?? null,
  };
}

/**
 * NCB at stake (M-9): ncb_percent × base_od_premium_inr, rounded to the nearest rupee.
 * Used by R6 and the customer-facing "is this claim worth it?" view.
 */
export function ncbAtStake(policy) {
  return Math.round((policy.ncb_percent * policy.base_od_premium_inr) / 100);
}

/** M-7: policy active on the incident date, inclusive of both ends. */
export function policyActiveOn(policy, incidentDate) {
  return policy.start_date <= incidentDate && incidentDate <= policy.end_date;
}
