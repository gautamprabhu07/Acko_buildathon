// A customer-facing, indicative payout breakdown. The API is authoritative;
// this exists so the tracker can explain a null/stub breakdown in plain language.
// It mirrors the public policy rules in the kit: depreciation, zero-dep,
// compulsory deductible and the IDV cap.

const PART_RATES = {
  plastic: 0.5,
  rubber: 0.5,
  fibreglass: 0.3,
  glass: 0,
  paint: 0.25,
  labour: 0,
};

const DEDUCTIBLE = 1000;

function fullMonthsBetween(from, to) {
  if (!from || !to) return null;
  const [fy, fm, fd] = String(from).split("-").map(Number);
  const [ty, tm, td] = String(to).split("-").map(Number);
  if (!fy || !fm || !fd || !ty || !tm || !td) return null;
  let months = (ty - fy) * 12 + (tm - fm);
  if (td < fd) months -= 1;
  return Math.max(0, months);
}

function metalRate(months) {
  if (months === null) return null;
  if (months <= 6) return 0;
  if (months <= 12) return 0.05;
  if (months <= 24) return 0.1;
  if (months <= 36) return 0.15;
  if (months <= 48) return 0.25;
  if (months <= 60) return 0.35;
  return 0.4;
}

/**
 * @returns {null | {
 *   gross:number, depreciation:number, deductible:number, capLoss:number,
 *   total:number, lines:Array, zeroDep:boolean, metalUnknown:boolean,
 *   carAgeMonths:number|null
 * }}
 */
export function calculatePayout({
  policy,
  estimate = [],
  claimType,
  incidentDate,
  approvedClaimsBefore = 0,
}) {
  if (!policy) return null;

  const idv = Number(policy.idv_inr) || 0;
  if (claimType === "theft") {
    const total = Math.max(0, Math.min(idv, idv - DEDUCTIBLE));
    return {
      gross: idv,
      depreciation: 0,
      deductible: Math.min(DEDUCTIBLE, idv),
      capLoss: 0,
      total,
      lines: [],
      zeroDep: Boolean(policy.zero_dep_addon),
      metalUnknown: false,
      carAgeMonths: null,
    };
  }

  const lines = (estimate ?? [])
    .map((line) => ({
      item: line.item,
      partType: line.part_type,
      amount: Number(line.amount_inr) || 0,
    }))
    .filter((line) => line.amount > 0);

  if (lines.length === 0) return null;

  const carAgeMonths = fullMonthsBetween(
    policy.first_registration_date,
    incidentDate
  );
  const metal = metalRate(carAgeMonths);
  const zeroDep = Boolean(policy.zero_dep_addon) && approvedClaimsBefore < 2;
  let metalUnknown = false;

  let gross = 0;
  let depreciation = 0;
  const rows = lines.map((line) => {
    let rate;
    if (line.partType === "metal") {
      rate = metal;
      if (rate === null) metalUnknown = true;
    } else if (line.partType === "total") {
      rate = 0;
    } else {
      rate = PART_RATES[line.partType] ?? 0;
    }
    if (zeroDep) rate = 0;
    const appliedRate = rate ?? 0;
    const dep = Math.round((line.amount * appliedRate + Number.EPSILON) * 100) / 100;
    const payable = line.amount - dep;
    gross += line.amount;
    depreciation += dep;
    return {
      ...line,
      rate: appliedRate,
      depreciation: dep,
      payable,
    };
  });

  const afterDepreciation = gross - depreciation;
  const beforeCap = Math.max(0, afterDepreciation - DEDUCTIBLE);
  const total = Math.round(Math.min(idv, beforeCap));
  const capLoss = Math.max(0, Math.round(beforeCap - total));

  return {
    gross: Math.round(gross),
    depreciation: Math.round(depreciation),
    deductible: Math.min(DEDUCTIBLE, Math.round(afterDepreciation)),
    capLoss,
    total,
    lines: rows,
    zeroDep,
    metalUnknown,
    carAgeMonths,
  };
}

/**
 * Normalise the server's payout breakdown into the same shape as
 * calculatePayout, so the tracker explains real approved figures instead of an
 * independent estimate. Returns null when the breakdown isn't recognisable.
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
