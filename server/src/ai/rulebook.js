// Clause reference for the review agent (3B) and the filing agent (3A).
// Text follows the kit's 02-rules (Parts A and B) so every recommendation can
// cite a clause the human reviewer can check. Read-only data, no logic.

import { REQUIRED_DOCUMENTS, DOC_LABELS, FLAG_MEANINGS } from "../lib/constants.js";

export const RULEBOOK = {
  exclusions_and_payout: {
    "M-2": "Theft/total loss pays the IDV minus the ₹1,000 compulsory deductible.",
    "M-3": "A compulsory deductible of ₹1,000 applies to every claim.",
    "M-4": "Depreciation by part type: plastic/rubber 50%, fibreglass 30%, paint 25%, glass 0%, labour 0%; metal by car age (0% ≤6 months → 40% >60 months).",
    "M-5": "Zero-dep add-on: no depreciation, but only for the first 2 approved claims in a policy year (approved = FAST_TRACK_APPROVED, APPROVED or SETTLED). From the 3rd claim onwards, normal M-4 depreciation applies.",
    "M-6": "Exclusions — nothing is payable if the driver had no valid licence, alcohol or drugs were involved, a private car was used commercially, or the cause was mechanical/electrical breakdown or wear and tear.",
    "M-7": "The policy must be active: the incident date must fall between start_date and end_date, inclusive.",
    "M-8": "Cashless repair is available only at network garages. At other garages the customer pays and is reimbursed.",
    "M-9": "NCB: if a claim is paid, the NCB discount at next renewal drops to 0%. NCB at stake = ncb_percent × base_od_premium_inr.",
  },
  triage: {
    R1: "Policy not active on the incident date (M-7) → REJECT_RECOMMENDED, flag POLICY_INACTIVE, payout 0. First match wins.",
    R2: "Any exclusion applies (M-6) → REJECT_RECOMMENDED, flag EXCLUSION, payout 0.",
    R3: "Any required document missing → DOCS_PENDING, listing exactly which documents are missing.",
    R4: "Theft, TOTAL_LOSS_CANDIDATE or HIGH_VALUE → SENIOR_REVIEW.",
    R5: "EARLY_CLAIM, LATE_INTIMATION or DUPLICATE_SUSPECTED → MANUAL_REVIEW.",
    R6: "NCB at stake more than 0 and the payout is less than the NCB at stake → CUSTOMER_CONFIRMATION_PENDING, flag NCB_ADVISORY; the customer decides whether claiming is worth it.",
    R7: "Payout ₹25,000 or less and the garage is in the network → FAST_TRACK_APPROVED.",
    R8: "Anything else → MANUAL_REVIEW.",
  },
  flags: FLAG_MEANINGS,
  documents: Object.fromEntries(
    Object.entries(REQUIRED_DOCUMENTS).map(([type, docs]) => [type, docs.map((d) => `${d} (${DOC_LABELS[d]})`)])
  ),
  notes: [
    "Triage is first-match-wins: R1 is checked before R7, so an excluded small claim is still rejected.",
    "Rejections are never communicated automatically — a human must confirm a rejection before the customer is told anything (B4).",
    "SLA: MANUAL_REVIEW/SENIOR_REVIEW older than 48h triggers an SLA_BREACH alert to the ops lead (B5, S3).",
  ],
};

/** The `rule_reference` tool: returns the whole rulebook or one topic. */
export function lookupRules(topic) {
  if (!topic) return RULEBOOK;
  const key = topic.toLowerCase();
  const match = {
    exclusion: "exclusions_and_payout",
    payout: "exclusions_and_payout",
    depreciation: "exclusions_and_payout",
    zero: "exclusions_and_payout",
    ncb: "exclusions_and_payout",
    triage: "triage",
    rule: "triage",
    flag: "flags",
    document: "documents",
  };
  for (const [needle, section] of Object.entries(match)) {
    if (key.includes(needle)) return { [section]: RULEBOOK[section] };
  }
  return RULEBOOK;
}
