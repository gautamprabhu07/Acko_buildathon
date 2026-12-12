// Names and tables from the kit's 02-rules (Parts A, B, C). Single source of truth.

export const CLAIM_TYPES = ["accident", "theft", "flood", "glass"];

export const STATUSES = [
  "DOCS_PENDING",
  "SENIOR_REVIEW",
  "MANUAL_REVIEW",
  "CUSTOMER_CONFIRMATION_PENDING",
  "FAST_TRACK_APPROVED",
  "APPROVED",
  "SETTLED",
  "REJECT_RECOMMENDED",
  "REJECTED",
  "AUTO_CLOSED",
];

// M-5: zero-dep applies to the first 2 approved claims in a policy year.
export const APPROVED_STATUSES = ["FAST_TRACK_APPROVED", "APPROVED", "SETTLED"];

// B1. Documents required by claim type.
export const REQUIRED_DOCUMENTS = {
  accident: ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
  theft: ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"],
  flood: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
  glass: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
};

// B2. What each flag means, shown to ops next to the flag name.
export const FLAG_MEANINGS = {
  EARLY_CLAIM: "Incident is less than 15 days after the policy start date",
  LATE_INTIMATION: "Reported more than 7 days after the incident",
  DUPLICATE_SUSPECTED: "Another live claim on this policy has an incident date within 3 days",
  TOTAL_LOSS_CANDIDATE: "Gross estimate is more than 75% of the IDV (not theft)",
  HIGH_VALUE: "Estimated payout is more than ₹1,00,000",
  ZERO_DEP_EXHAUSTED: "Zero-dep add-on already used by 2 approved claims this policy year",
  NCB_ADVISORY: "The NCB at stake exceeds the payout; the customer should decide (R6)",
  POLICY_INACTIVE: "Policy was not active on the incident date (M-7)",
  EXCLUSION: "An exclusion applies (M-6): no valid licence, alcohol/drugs, commercial use, or mechanical/electrical breakdown or wear and tear",
};

export const DOC_LABELS = {
  RC: "Registration certificate (RC)",
  DRIVING_LICENCE: "Driving licence",
  REPAIR_ESTIMATE: "Garage repair estimate",
  PHOTOS: "Photos of the damage",
  FIR: "Police FIR",
  BOTH_KEYS: "Both car keys",
};

export const PART_TYPES = ["plastic", "rubber", "fibreglass", "glass", "paint", "labour", "metal", "total"];

// M-4. Depreciation by part type; metal depends on car age (see rules/payout.js).
export const DEPRECIATION_BY_PART = {
  plastic: 0.5,
  rubber: 0.5,
  fibreglass: 0.3,
  glass: 0,
  paint: 0.25,
  labour: 0,
};

export const COMPULSORY_DEDUCTIBLE_INR = 1000; // M-3

export const NOTIFICATION_TEMPLATES = [
  "ACK",
  "DOCS_MISSING",
  "APPROVED",
  "NCB_ADVISORY",
  "REMINDER",
  "AUTO_CLOSED",
  "SLA_BREACH",
];
