// The backend is the only payout calculator (server/src/lib/rules/payout.js).
// This module only normalises the breakdown the API returns for display.

/**
 * Normalise the server's payout breakdown into the display shape the tracker
 * renders. Returns null when the breakdown isn't recognisable.
 */
export function serverBreakdownToCalc(breakdown) {
  if (!breakdown || typeof breakdown !== "object" || Array.isArray(breakdown)) {
    return null;
  }

  if (breakdown.method === "theft") {
    const total = Number(breakdown.estimated_payable_inr) || 0;
    const idv = Number(breakdown.idv_inr) || total;
    return {
      gross: idv,
      depreciation: 0,
      deductible: Number(breakdown.deductible_inr) || 0,
      capLoss: 0,
      total,
      lines: [],
      zeroDep: false,
      metalUnknown: false,
      carAgeMonths: null,
      fromServer: true,
    };
  }

  if (breakdown.method !== "repair" || !Array.isArray(breakdown.lines)) {
    return null;
  }

  const gross = Number(breakdown.gross_estimate_inr) || 0;
  const depreciation = Number(breakdown.total_depreciation_inr) || 0;
  const subtotalRaw = Number(breakdown.subtotal_after_depreciation_inr);
  const subtotal = Number.isFinite(subtotalRaw) ? subtotalRaw : gross - depreciation;
  const deductible = Number(breakdown.deductible_inr) || 0;
  const total = Number(breakdown.estimated_payable_inr) || 0;
  const beforeCap = Math.max(0, subtotal - deductible);

  return {
    gross,
    depreciation,
    deductible,
    capLoss: Math.max(0, Math.round(beforeCap - total)),
    total,
    lines: breakdown.lines.map((line) => {
      const amount = Number(line.amount_inr) || 0;
      const payable = Number(line.payable_inr) || 0;
      const percent = Number(line.depreciation_percent) || 0;
      return {
        item: line.item,
        partType: line.part_type,
        amount,
        rate: percent / 100,
        depreciation: Math.max(0, amount - payable),
        payable,
      };
    }),
    zeroDep: Boolean(breakdown.zero_dep_applied),
    metalUnknown: false,
    carAgeMonths: breakdown.car_age_months ?? null,
    fromServer: true,
  };
}
