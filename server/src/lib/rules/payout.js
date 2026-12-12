import { DEPRECIATION_BY_PART, COMPULSORY_DEDUCTIBLE_INR } from "../constants.js";
import { completedMonths, roundHalfUp } from "../time.js";

/** M-4: metal depreciation by car age in completed months. */
export function metalDepreciationPercent(months) {
  if (months <= 6) return 0;
  if (months <= 12) return 0.05;
  if (months <= 24) return 0.1;
  if (months <= 36) return 0.15;
  if (months <= 48) return 0.25;
  if (months <= 60) return 0.35;
  return 0.4;
}

/** M-4: depreciation fraction for one estimate line. */
export function lineDepreciationPercent(partType, carAgeMonths) {
  if (partType === "metal") return metalDepreciationPercent(carAgeMonths);
  if (partType === "total") return 0;
  const fixed = DEPRECIATION_BY_PART[partType];
  return fixed ?? 0;
}

/**
 * Payout estimate (Part A). Deterministic pure function.
 * Rounding: keep exact fractions through the sum, round half-up once at the end.
 * @param {object} args { policy, claim, zeroDepAvailable }
 * @returns {{ estimated_payable_inr, gross_estimate_inr, breakdown }}
 */
export function calculatePayout({ policy, claim, zeroDepAvailable }) {
  const estimate = claim.estimate ?? [];

  if (claim.claim_type === "theft") {
    // M-2: theft/total loss pays the IDV minus the deductible; estimate lines don't apply.
    const payable = Math.max(policy.idv_inr - COMPULSORY_DEDUCTIBLE_INR, 0);
    return {
      estimated_payable_inr: payable,
      gross_estimate_inr: estimate.reduce((s, l) => s + (l.amount_inr ?? 0), 0),
      breakdown: {
        method: "theft",
        idv_inr: policy.idv_inr,
        deductible_inr: COMPULSORY_DEDUCTIBLE_INR,
        estimated_payable_inr: payable,
        note: "Theft pays the IDV minus the ₹1,000 compulsory deductible (M-2).",
      },
    };
  }

  const carAgeMonths = completedMonths(policy.first_registration_date, claim.incident_date);
  let subtotal = 0;
  let totalDepreciation = 0;
  let gross = 0;
  const lines = estimate.map((l) => {
    const amount = l.amount_inr ?? 0;
    const pct = zeroDepAvailable ? 0 : lineDepreciationPercent(l.part_type, carAgeMonths);
    const depreciation = amount * pct;
    const payable = amount - depreciation;
    subtotal += payable;
    totalDepreciation += depreciation;
    gross += amount;
    return {
      item: l.item,
      part_type: l.part_type,
      amount_inr: amount,
      depreciation_percent: Math.round(pct * 100),
      depreciation_inr: roundHalfUp(depreciation), // display rounding only
      payable_inr: roundHalfUp(payable),
    };
  });

  const afterDeductible = subtotal - COMPULSORY_DEDUCTIBLE_INR;
  const capped = Math.min(Math.max(afterDeductible, 0), policy.idv_inr);
  const payable = roundHalfUp(capped);

  return {
    estimated_payable_inr: payable,
    gross_estimate_inr: gross,
    breakdown: {
      method: "repair",
      car_age_months: carAgeMonths,
      zero_dep_applied: Boolean(zeroDepAvailable),
      lines,
      gross_estimate_inr: gross,
      total_depreciation_inr: roundHalfUp(totalDepreciation),
      deductible_inr: COMPULSORY_DEDUCTIBLE_INR,
      subtotal_after_depreciation_inr: roundHalfUp(subtotal),
      idv_inr: policy.idv_inr,
      capped_by_idv: afterDeductible > policy.idv_inr,
      estimated_payable_inr: payable,
    },
  };
}
