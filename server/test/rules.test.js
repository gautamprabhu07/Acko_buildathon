import { test } from "node:test";
import assert from "node:assert/strict";

const {
  metalDepreciationPercent,
  lineDepreciationPercent,
  calculatePayout,
} = await import("../src/lib/rules/payout.js");
const { computeFlags, exclusionReasons } = await import("../src/lib/rules/flags.js");
const { triageClaim, ncbAtStake, policyActiveOn } = await import("../src/lib/rules/engine.js");
const { completedMonths, roundHalfUp } = await import("../src/lib/time.js");
const { missingDocuments } = await import("../src/lib/rules/documents.js");

const POLICY = {
  policy_no: "MP-TEST",
  first_registration_date: "2023-01-05",
  idv_inr: 780000,
  start_date: "2026-01-05",
  end_date: "2027-01-04",
  zero_dep_addon: false,
  ncb_percent: 25,
  base_od_premium_inr: 16000,
};

const GARAGE = { garage_id: "G-01", name: "Silk Board Motors", network: true };
const OFF_GARAGE = { garage_id: "G-02", name: "Hebbal Car Clinic", network: false };
const DECLS = {
  driver_had_valid_licence: true,
  alcohol_involved: false,
  commercial_use: false,
  cause: "collision",
};

const claim = (over = {}) => ({
  claim_type: "accident",
  incident_date: "2026-12-10",
  reported_at: "2026-12-10T12:00:00",
  declarations: { ...DECLS },
  documents_submitted: ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
  estimate: [],
  ...over,
});

const triage = (over = {}, ctx = {}) =>
  triageClaim({
    policy: POLICY,
    garage: GARAGE,
    otherClaimsOnPolicy: [],
    approvedThisYear: 0,
    claim: claim(over),
    ...ctx,
  });

// ------------------------------------------------------------ car age

test("completedMonths: a month completes only when the day is reached", () => {
  assert.equal(completedMonths("2024-08-10", "2026-08-09"), 23);
  assert.equal(completedMonths("2024-08-10", "2026-08-10"), 24);
  assert.equal(completedMonths("2025-01-31", "2025-02-28"), 0); // day 28 < 31
  assert.equal(completedMonths("2025-01-31", "2025-03-01"), 1);
  assert.equal(completedMonths("2026-05-20", "2026-05-20"), 0);
});

test("metal depreciation bands (M-4)", () => {
  const bands = [
    [0, 0], [6, 0], [7, 0.05], [12, 0.05], [13, 0.1], [24, 0.1],
    [25, 0.15], [36, 0.15], [37, 0.25], [48, 0.25], [49, 0.35],
    [60, 0.35], [61, 0.4], [100, 0.4],
  ];
  for (const [m, expected] of bands) assert.equal(metalDepreciationPercent(m), expected, `${m} months`);
});

// ------------------------------------------------------------ payout

test("part-type depreciation (M-4)", () => {
  assert.equal(lineDepreciationPercent("plastic", 10), 0.5);
  assert.equal(lineDepreciationPercent("rubber", 10), 0.5);
  assert.equal(lineDepreciationPercent("fibreglass", 10), 0.3);
  assert.equal(lineDepreciationPercent("glass", 10), 0);
  assert.equal(lineDepreciationPercent("paint", 10), 0.25);
  assert.equal(lineDepreciationPercent("labour", 10), 0);
  assert.equal(lineDepreciationPercent("metal", 6), 0);
  assert.equal(lineDepreciationPercent("metal", 7), 0.05);
  assert.equal(lineDepreciationPercent("metal", 61), 0.4);
});

test("payout: depreciation by part, deductible, clamp to zero", () => {
  // 46-month-old car → metal 25%: (18000+9000)×0.75 + 8000×0.5 + 7000×0.75 + 6000 = 35500 − 1000
  const r = calculatePayout({
    policy: POLICY,
    claim: claim({
      estimate: [
        { item: "door", part_type: "metal", amount_inr: 18000 },
        { item: "fender", part_type: "metal", amount_inr: 9000 },
        { item: "bumper", part_type: "plastic", amount_inr: 8000 },
        { item: "paint", part_type: "paint", amount_inr: 7000 },
        { item: "labour", part_type: "labour", amount_inr: 6000 },
      ],
    }),
    zeroDepAvailable: false,
  });
  assert.equal(r.estimated_payable_inr, 34500);
  assert.equal(r.breakdown.car_age_months, 47); // 2023-01-05 → 2026-12-10
  assert.equal(r.breakdown.deductible_inr, 1000);
});

test("payout: estimate below the deductible pays zero", () => {
  const r = calculatePayout({
    policy: POLICY,
    claim: claim({ estimate: [{ item: "clip", part_type: "plastic", amount_inr: 500 }] }),
    zeroDepAvailable: false,
  });
  assert.equal(r.estimated_payable_inr, 0);
});

test("payout: capped at the IDV", () => {
  const r = calculatePayout({
    policy: POLICY,
    claim: claim({
      estimate: [
        { item: "everything", part_type: "labour", amount_inr: 2000000 },
      ],
    }),
    zeroDepAvailable: true,
  });
  assert.equal(r.estimated_payable_inr, POLICY.idv_inr);
  assert.equal(r.breakdown.capped_by_idv, true);
});

test("payout: theft is IDV minus deductible, estimate ignored (M-2)", () => {
  const r = calculatePayout({
    policy: POLICY,
    claim: claim({
      claim_type: "theft",
      estimate: [{ item: "Vehicle (theft)", part_type: "total", amount_inr: 400000 }],
    }),
    zeroDepAvailable: false,
  });
  assert.equal(r.estimated_payable_inr, 779000);
  assert.equal(r.breakdown.method, "theft");
});

test("payout: zero-dep removes depreciation (M-5)", () => {
  const est = claim({
    estimate: [
      { item: "bumper", part_type: "plastic", amount_inr: 8000 },
      { item: "labour", part_type: "labour", amount_inr: 2000 },
    ],
  });
  const withZeroDep = calculatePayout({ policy: POLICY, claim: est, zeroDepAvailable: true });
  const without = calculatePayout({ policy: POLICY, claim: est, zeroDepAvailable: false });
  assert.equal(withZeroDep.estimated_payable_inr, 9000);
  assert.equal(without.estimated_payable_inr, 5000);
});

test("payout: rounding is half-up, once, at the end", () => {
  // plastic 3001 → 1500.5 payable; labour 0 → subtotal 1500.5 − 1000 = 500.5 → 501
  const r = calculatePayout({
    policy: POLICY,
    claim: claim({ estimate: [{ item: "trim", part_type: "plastic", amount_inr: 3001 }] }),
    zeroDepAvailable: false,
  });
  assert.equal(r.estimated_payable_inr, 501);
  assert.equal(roundHalfUp(2.5), 3);
  assert.equal(roundHalfUp(-2.5), -3);
});

// ------------------------------------------------------------ exclusions / flags

test("exclusions (M-6)", () => {
  assert.equal(exclusionReasons(DECLS).length, 0);
  assert.equal(exclusionReasons({ ...DECLS, driver_had_valid_licence: false }).length, 1);
  assert.equal(exclusionReasons({ ...DECLS, alcohol_involved: true }).length, 1);
  assert.equal(exclusionReasons({ ...DECLS, commercial_use: true }).length, 1);
  assert.equal(exclusionReasons({ ...DECLS, cause: "mechanical_breakdown" }).length, 1);
  assert.equal(exclusionReasons({ ...DECLS, cause: "electrical_breakdown" }).length, 1);
  assert.equal(exclusionReasons({ ...DECLS, cause: "wear_and_tear" }).length, 1);
  // Missing declarations are not exclusions
  assert.equal(exclusionReasons({}).length, 0);
});

test("flag boundaries: early claim, late intimation, duplicate, total loss, high value", () => {
  const base = {
    policy: POLICY,
    grossEstimateInr: 10000,
    estimatedPayableInr: 9000,
    approvedThisYear: 0,
    otherClaimsOnPolicy: [],
    policyIsActive: true,
  };
  const flags = (over) => computeFlags({ ...base, claim: claim(), ...over }).flags;

  // EARLY_CLAIM: < 15 days after start, and only when the policy is active
  assert.ok(flags({ claim: claim({ incident_date: "2026-01-19" }) }).includes("EARLY_CLAIM")); // 14 days
  assert.ok(!flags({ claim: claim({ incident_date: "2026-01-20" }) }).includes("EARLY_CLAIM")); // 15 days
  assert.ok(!flags({ claim: claim({ incident_date: "2025-12-25" }), policyIsActive: false }).includes("EARLY_CLAIM"));

  // LATE_INTIMATION: more than 7 days
  assert.ok(!flags({ claim: claim({ reported_at: "2026-12-17T00:00:00" }) }).includes("LATE_INTIMATION")); // 7 days
  assert.ok(flags({ claim: claim({ reported_at: "2026-12-18T00:00:00" }) }).includes("LATE_INTIMATION")); // 8 days

  // DUPLICATE_SUSPECTED: within 3 days, live claims only
  const live = { claim_id: "CL-X", status: "MANUAL_REVIEW", incident_date: "2026-12-08" };
  const rejected = { ...live, status: "REJECTED" };
  const autoClosed = { ...live, status: "AUTO_CLOSED" };
  assert.ok(flags({ otherClaimsOnPolicy: [live] }).includes("DUPLICATE_SUSPECTED")); // 2 days
  assert.ok(!flags({ otherClaimsOnPolicy: [{ ...live, incident_date: "2026-12-06" }] }).includes("DUPLICATE_SUSPECTED")); // 4 days
  assert.ok(!flags({ otherClaimsOnPolicy: [rejected] }).includes("DUPLICATE_SUSPECTED"));
  assert.ok(!flags({ otherClaimsOnPolicy: [autoClosed] }).includes("DUPLICATE_SUSPECTED"));

  // TOTAL_LOSS_CANDIDATE: gross > 75% of IDV, not theft
  assert.ok(flags({ claim: claim({ claim_type: "accident" }), grossEstimateInr: 585001 }).includes("TOTAL_LOSS_CANDIDATE"));
  assert.ok(!flags({ claim: claim({ claim_type: "accident" }), grossEstimateInr: 585000 }).includes("TOTAL_LOSS_CANDIDATE"));
  assert.ok(!flags({ claim: claim({ claim_type: "theft" }), grossEstimateInr: 780001 }).includes("TOTAL_LOSS_CANDIDATE"));

  // HIGH_VALUE: estimated payout more than ₹1,00,000
  assert.ok(flags({ estimatedPayableInr: 100001 }).includes("HIGH_VALUE"));
  assert.ok(!flags({ estimatedPayableInr: 100000 }).includes("HIGH_VALUE"));

  // ZERO_DEP_EXHAUSTED
  assert.ok(flags({ policy: { ...POLICY, zero_dep_addon: true }, approvedThisYear: 2 }).includes("ZERO_DEP_EXHAUSTED"));
  assert.ok(!flags({ policy: { ...POLICY, zero_dep_addon: true }, approvedThisYear: 1 }).includes("ZERO_DEP_EXHAUSTED"));
  assert.ok(!flags({ approvedThisYear: 5 }).includes("ZERO_DEP_EXHAUSTED"));
});

// ------------------------------------------------------------ triage

test("R1: policy inactive → reject recommendation, no early-claim flag", () => {
  const r = triage({ incident_date: "2027-02-01" }); // after end_date
  assert.equal(r.rule, "R1");
  assert.equal(r.status, "REJECT_RECOMMENDED");
  assert.equal(r.estimated_payable_inr, 0);
  assert.ok(r.flags.includes("POLICY_INACTIVE"));
  assert.ok(!r.flags.includes("EARLY_CLAIM"));
  assert.ok(!r.flags.includes("HIGH_VALUE")); // forced ₹0 payout can't be high value
});

test("R2: exclusions beat everything except R1", () => {
  const r = triage({
    declarations: { ...DECLS, cause: "mechanical_breakdown" },
    documents_submitted: [], // would be R3, but R2 wins
  });
  assert.equal(r.rule, "R2");
  assert.equal(r.status, "REJECT_RECOMMENDED");
  assert.equal(r.estimated_payable_inr, 0);
  assert.deepEqual(r.flags, ["EXCLUSION"]);
});

test("R3: missing documents → DOCS_PENDING with the list", () => {
  const r = triage({ documents_submitted: ["RC"] });
  assert.equal(r.rule, "R3");
  assert.equal(r.status, "DOCS_PENDING");
  assert.deepEqual(r.missing_documents, ["DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"]);
});

test("R4: theft, total-loss candidate and high value all go to senior review", () => {
  const theftDocs = ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"];
  assert.equal(triage({ claim_type: "theft", documents_submitted: theftDocs }).rule, "R4");
  assert.equal(triage({ claim_type: "theft", documents_submitted: theftDocs }).status, "SENIOR_REVIEW");
  const tl = triage({
    estimate: [{ item: "body", part_type: "labour", amount_inr: 600000 }],
  });
  assert.equal(tl.rule, "R4");
  assert.ok(tl.flags.includes("TOTAL_LOSS_CANDIDATE"));
  const hv = triage({
    estimate: [{ item: "body", part_type: "labour", amount_inr: 120000 }],
  });
  assert.equal(hv.rule, "R4");
  assert.ok(hv.flags.includes("HIGH_VALUE"));
});

test("R5: early claim, late intimation and duplicates go to manual review", () => {
  const early = triage({ incident_date: "2026-01-10" }, {
    policy: { ...POLICY, ncb_percent: 0 },
  });
  assert.equal(early.rule, "R5");
  assert.ok(early.flags.includes("EARLY_CLAIM"));

  const late = triage({ reported_at: "2026-12-20T10:00:00" });
  assert.equal(late.rule, "R5");
  assert.ok(late.flags.includes("LATE_INTIMATION"));
  assert.ok(late.reason.includes("10 days after the incident"));

  const dup = triage({}, {
    otherClaimsOnPolicy: [{ claim_id: "CL-X", status: "MANUAL_REVIEW", incident_date: "2026-12-12" }],
  });
  assert.equal(dup.rule, "R5");
  assert.ok(dup.flags.includes("DUPLICATE_SUSPECTED"));
  assert.ok(dup.reason.includes("CL-X"));
});

test("R6: NCB advisory only when the payout is strictly less than the NCB at stake", () => {
  // NCB at stake = 25% × 16000 = 4000
  const below = triage({
    estimate: [{ item: "glass", part_type: "glass", amount_inr: 4750 }], // payout 3750 < 4000
  });
  assert.equal(below.rule, "R6");
  assert.equal(below.status, "CUSTOMER_CONFIRMATION_PENDING");
  assert.deepEqual(below.flags, ["NCB_ADVISORY"]);
  assert.equal(below.ncb_at_stake_inr, 4000);

  const equal = triage({
    estimate: [{ item: "glass", part_type: "glass", amount_inr: 5000 }], // payout exactly 4000
  });
  assert.equal(equal.rule, "R7"); // not less than → no advisory

  // After the customer confirms, R6 is skipped
  const confirmed = triageClaim({
    policy: POLICY,
    garage: GARAGE,
    otherClaimsOnPolicy: [],
    approvedThisYear: 0,
    skipNcbAdvisory: true,
    claim: claim({ estimate: [{ item: "glass", part_type: "glass", amount_inr: 4750 }] }),
  });
  assert.equal(confirmed.rule, "R7");
  assert.deepEqual(confirmed.flags, []);
});

test("R7: fast track at or below ₹25,000 in a network garage; R8 otherwise", () => {
  const exact = triage({
    estimate: [{ item: "glass", part_type: "glass", amount_inr: 26000 }], // 26000 − 1000 = 25000
  });
  assert.equal(exact.rule, "R7");
  assert.equal(exact.status, "FAST_TRACK_APPROVED");
  assert.equal(exact.estimated_payable_inr, 25000);
  assert.ok(exact.reason.includes("R7"));

  const over = triage({
    estimate: [{ item: "glass", part_type: "glass", amount_inr: 26001 }], // 25001
  });
  assert.equal(over.rule, "R8");
  assert.equal(over.status, "MANUAL_REVIEW");

  const offNetwork = triageClaim({
    policy: POLICY,
    garage: OFF_GARAGE,
    otherClaimsOnPolicy: [],
    approvedThisYear: 0,
    claim: claim({ estimate: [{ item: "glass", part_type: "glass", amount_inr: 5000 }] }),
  });
  assert.equal(offNetwork.rule, "R8");
  assert.ok(offNetwork.reason.includes("not a network garage"));
});

test("zero-dep availability flips at 2 approved claims (M-5)", () => {
  const estimate = [
    { item: "bumper", part_type: "plastic", amount_inr: 10000 },
    { item: "labour", part_type: "labour", amount_inr: 2000 },
  ];
  const withAddon = { ...POLICY, zero_dep_addon: true };
  const base = { policy: withAddon, garage: GARAGE, otherClaimsOnPolicy: [], claim: claim({ estimate }) };

  assert.equal(triageClaim({ ...base, approvedThisYear: 0 }).estimated_payable_inr, 11000);
  assert.equal(triageClaim({ ...base, approvedThisYear: 1 }).estimated_payable_inr, 11000);
  const third = triageClaim({ ...base, approvedThisYear: 2 });
  assert.equal(third.estimated_payable_inr, 6000);
  assert.ok(third.flags.includes("ZERO_DEP_EXHAUSTED"));
  assert.equal(third.rule, "R7"); // the flag alone doesn't force manual review
});

test("NCB at stake (M-9) and policy window (M-7)", () => {
  assert.equal(ncbAtStake(POLICY), 4000);
  assert.equal(ncbAtStake({ ...POLICY, ncb_percent: 0 }), 0);
  assert.equal(policyActiveOn(POLICY, "2026-01-05"), true);
  assert.equal(policyActiveOn(POLICY, "2027-01-04"), true);
  assert.equal(policyActiveOn(POLICY, "2027-01-05"), false);
  assert.equal(policyActiveOn(POLICY, "2026-01-04"), false);
});

test("required documents by claim type (B1)", () => {
  assert.deepEqual(missingDocuments("accident", ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"]), []);
  assert.deepEqual(missingDocuments("theft", []), ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"]);
  assert.deepEqual(missingDocuments("flood", ["REPAIR_ESTIMATE"]), ["RC", "PHOTOS"]);
  assert.deepEqual(missingDocuments("glass", ["RC", "PHOTOS"]), ["REPAIR_ESTIMATE"]);
});
