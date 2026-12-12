const INR = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

/** Indian-grouped rupees. Unknown money is a dash, never ₹0. */
export const inr = (v) => (v === null || v === undefined ? "—" : `₹${INR.format(v)}`);

const toDate = (v) => {
  const [y, m, d] = String(v ?? "").split("T")[0].split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
};
export function formatDate(v) {
  const d = toDate(v);
  return d ? new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" }).format(d) : "—";
}
export function formatDateTime(v) {
  const time = String(v ?? "").split("T")[1]?.slice(0, 5);
  return time ? `${formatDate(v)}, ${time}` : formatDate(v);
}
/** The demo's fixed "today" comes from the contract; the server rejects later dates. */
export const TODAY = "2026-12-12";

export const TYPES = {
  accident: { label: "Accident", hint: "Collision or impact" },
  theft: { label: "Theft", hint: "The car was stolen" },
  flood: { label: "Flood", hint: "Water damage" },
  glass: { label: "Broken glass", hint: "Windscreen or window" },
};

export const CAUSES = [
  ["collision", "A collision or impact"],
  ["mechanical_breakdown", "Mechanical breakdown"],
  ["electrical_breakdown", "Electrical breakdown"],
  ["wear_and_tear", "Wear and tear"],
  ["fire", "Fire"],
  ["other", "Something else"],
];
export const FIXED_CAUSE = { theft: "theft", flood: "flood", glass: "glass_damage" };

export const QUESTIONS = [
  ["driver_had_valid_licence", "Did the person driving hold a valid licence?", "Valid licence"],
  ["alcohol_involved", "Had the driver had alcohol or drugs?", "Alcohol or drugs"],
  ["commercial_use", "Was the car being used for hire or business?", "Hire or business use"],
];

const DOCS = {
  RC: ["Registration certificate (RC)", "The registration certificate for your car."],
  DRIVING_LICENCE: ["Driving licence", "The licence of the person who was driving."],
  PHOTOS: ["Photos of the damage", "A few clear photos from different angles."],
  FIR: ["Police FIR", "The police complaint or FIR copy."],
  BOTH_KEYS: ["Photo of both car keys", "Both keys side by side. A claims officer may still ask to see the keys themselves."],
};
export const docLabel = (code, meta) => DOCS[code]?.[0] ?? meta?.document_labels?.[code] ?? code;
export const docHint = (code) => DOCS[code]?.[1] ?? "";

export const STATUS = {
  DOCS_PENDING: ["Documents needed", "amber"],
  CUSTOMER_CONFIRMATION_PENDING: ["Your decision needed", "amber"],
  GARAGE_ASSESSMENT_PENDING: ["With the garage", "amber"],
  MANUAL_REVIEW: ["In review", "blue"],
  SENIOR_REVIEW: ["Senior review", "blue"],
  REJECT_RECOMMENDED: ["Final checks", "blue"],
  FAST_TRACK_APPROVED: ["Approved", "green"],
  APPROVED: ["Approved", "green"],
  SETTLED: ["Settled", "green"],
  REJECTED: ["Not approved", "red"],
  AUTO_CLOSED: ["Closed", "grey"],
};
export const TERMINAL = ["APPROVED", "SETTLED", "REJECTED", "AUTO_CLOSED"];
export const GARAGE_PROMISE =
  "Your garage will inspect the vehicle and provide an estimate. Your insurance payout will be calculated after the assessment.";
