// Formatting + SLA/urgency helpers. API timestamps are IST without a timezone
// suffix; we treat them as wall-clock strings and compute ages against them.

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export const formatINR = (v) =>
  v === null || v === undefined ? "—" : `₹${inr.format(v)}`;

/** Compact payout for table cells: distinguishes zero (₹0) from not-yet-computed. */
export function payoutCell(value) {
  if (value === null || value === undefined) return null; // caller renders "Pending"
  return `₹${inr.format(value)}`;
}

export function parseIST(s) {
  if (!s) return null;
  return new Date(s.length <= 10 ? `${s}T00:00:00` : s);
}

export function formatDateTime(s) {
  const d = parseIST(s);
  if (!d || isNaN(d)) return "—";
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getDate())} ${d.toLocaleString("en-IN", { month: "short" })}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatDate(s) {
  const d = parseIST(s);
  if (!d || isNaN(d)) return "—";
  return `${String(d.getDate()).padStart(2, "0")} ${d.toLocaleString("en-IN", { month: "short" })} ${d.getFullYear()}`;
}

/** Hours elapsed since an IST wall-clock timestamp (approximate; fine for aging). */
export function hoursSince(s) {
  const d = parseIST(s);
  if (!d || isNaN(d)) return null;
  return Math.max(0, (Date.now() - d.getTime()) / 36e5);
}

export function ageLabel(s) {
  const h = hoursSince(s);
  if (h === null) return "—";
  if (h < 1) return "<1h";
  if (h < 48) return `${Math.floor(h)}h`;
  return `${Math.floor(h / 24)}d ${Math.floor(h % 24)}h`;
}

// ---------------------------------------------------------------- SLA (B5)
// Mirrors server/src/repo/sla.js exactly — the B5 job's real rules:
//   S1  DOCS_PENDING, <3 reminders: reminder due 72h after the last reminder
//       (or status_updated_at when none sent)
//   S2  DOCS_PENDING, 3 reminders: auto-close 15 days after status_updated_at
//   S3  MANUAL_REVIEW / SENIOR_REVIEW: breach after 48h in the status
// States B5 doesn't act on (CUSTOMER_CONFIRMATION_PENDING, REJECT_RECOMMENDED)
// are shown as "monitoring" rather than given invented thresholds.

export const words = (s) => String(s ?? "").replaceAll("_", " ").toLowerCase();
export const sentence = (s) => words(s).replace(/^./, (c) => c.toUpperCase());

// Contract colour language: amber = waiting on someone, blue = in review,
// green = approved, red = rejected, grey = closed.
export const STATUS_TONE = {
  DOCS_PENDING: "st-open",
  GARAGE_ASSESSMENT_PENDING: "st-open",
  CUSTOMER_CONFIRMATION_PENDING: "st-open",
  MANUAL_REVIEW: "st-review",
  SENIOR_REVIEW: "st-review",
  REJECT_RECOMMENDED: "st-bad",
  FAST_TRACK_APPROVED: "st-good",
  APPROVED: "st-good",
  SETTLED: "st-good",
  REJECTED: "st-bad",
  AUTO_CLOSED: "st-closed",
};

export const ASSESSMENT_LABEL = {
  NOT_REQUIRED: "Not required",
  NOT_REQUESTED: "Not requested",
  REQUESTED: "Requested",
  IN_PROGRESS: "Garage inspecting",
  DECLINED: "Garage declined",
  SUBMITTED: "Returned for review",
  REVISION_REQUESTED: "Revision requested",
  ACCEPTED: "Accepted",
};

// ------------------------------------------------------------- lifecycle
// Each claim sits in exactly one stage, derived from backend fields only.
export const STAGES = [
  ["initial", "Initial review"],
  ["garage", "With garage"],
  ["returned", "Assessment returned"],
  ["documents", "Documents"],
  ["review", "Manual / senior review"],
  ["customer", "Other open"],
  ["decided", "Decided or closed"],
];

export function stageOf(c) {
  if (!isOpen(c.status)) return "decided";
  if (c.status === "DOCS_PENDING" || c.document_request_status === "SUBMITTED") return "documents";
  if (c.status === "GARAGE_ASSESSMENT_PENDING") return "garage";
  if (c.status === "CUSTOMER_CONFIRMATION_PENDING" || c.status === "REJECT_RECOMMENDED") return "customer";
  if (c.intake_version === 2 && c.assessment_state === "SUBMITTED") return "returned";
  if (c.intake_version === 2 && ["NOT_REQUESTED", "DECLINED"].includes(c.assessment_state)) return "initial";
  return "review";
}

export function nextOwner(c) {
  if (!isOpen(c.status)) return "No further action";
  if (c.status === "CUSTOMER_CONFIRMATION_PENDING") return "Customer: no-claim bonus choice";
  if (c.status === "DOCS_PENDING") return "Customer: send documents";
  if (c.document_request_status === "SUBMITTED") return "Officer: check documents";
  if (c.status === "GARAGE_ASSESSMENT_PENDING") {
    if (c.assessment_state === "IN_PROGRESS") return "Garage: submit assessment";
    if (c.assessment_state === "REVISION_REQUESTED") return "Garage: revise assessment";
    return "Garage: accept or decline";
  }
  if (c.intake_version === 2 && c.assessment_state === "SUBMITTED") return "Officer: review assessment";
  if (c.intake_version === 2 && c.assessment_state === "DECLINED") return "Officer: reassign garage";
  if (c.intake_version === 2 && c.assessment_state === "NOT_REQUESTED") return "Officer: assign garage";
  return "Officer: decide";
}

const B5_REVIEW_STATUSES = new Set(["MANUAL_REVIEW", "SENIOR_REVIEW"]);
const B5_UNTRACKED = new Set(["CUSTOMER_CONFIRMATION_PENDING", "REJECT_RECOMMENDED"]);

export const isOpen = (status) =>
  !["FAST_TRACK_APPROVED", "APPROVED", "SETTLED", "REJECTED", "AUTO_CLOSED"].includes(status);

/**
 * "breach" (B5 action due/overdue) | "warn" (within 12h of the B5 limit) |
 * "ok" | "monitoring" (open, no B5 rule) | "closed".
 */
const statusSince = (c) => c.status_updated_at ?? c.updated_at;

export function slaState(claim) {
  const { status } = claim;
  if (!isOpen(status)) return "closed";
  if (status === "DOCS_PENDING") {
    if (claim.document_request_status !== "OPEN" && (claim.reminders_sent ?? 0) >= 3) {
      const days = (hoursSince(statusSince(claim)) ?? 0) / 24;
      return days >= 15 ? "breach" : days >= 13 ? "warn" : "ok";
    }
    const since = claim.last_reminder_at ?? statusSince(claim);
    const h = hoursSince(since) ?? 0;
    return h >= 72 ? "breach" : h >= 60 ? "warn" : "ok";
  }
  if (B5_REVIEW_STATUSES.has(status)) {
    const h = hoursSince(statusSince(claim)) ?? 0;
    return h > 48 ? "breach" : h >= 36 ? "warn" : "ok";
  }
  return "monitoring";
}

export const SLA_LABEL = {
  breach: "B5 breach",
  warn: "Due soon",
  ok: "On track",
  monitoring: "Monitoring",
  closed: "Closed",
};

/** One-line, human-readable reason for the SLA state (data-source: B5 clock). */
export function slaReason(claim) {
  const { status } = claim;
  if (!isOpen(status)) return "Closed — no SLA clock";
  if (status === "DOCS_PENDING") {
    if (claim.document_request_status !== "OPEN" && (claim.reminders_sent ?? 0) >= 3) {
      const d = Math.floor((hoursSince(statusSince(claim)) ?? 0) / 24);
      return `Auto-close at 15 days · ${d}d since filing, 3 reminders sent`;
    }
    const since = claim.last_reminder_at ?? statusSince(claim);
    const h = Math.floor(hoursSince(since) ?? 0);
    return `Reminder due at 72h · ${h}h since ${claim.last_reminder_at ? "last reminder" : "filing"} (${claim.reminders_sent ?? 0}/3 sent)`;
  }
  if (B5_REVIEW_STATUSES.has(status)) {
    const h = Math.floor(hoursSince(statusSince(claim)) ?? 0);
    return `Breach at 48h in review · ${h}h in ${status.replaceAll("_", " ")}`;
  }
  if (status === "GARAGE_ASSESSMENT_PENDING") return "No B5 clock while the garage has the claim";
  return "Open — B5 acts only on docs-pending and review states";
}

// ---------------------------------------------------------------- urgency
// Transparent ranking: every point of the score comes with a stated reason.
// Weights: 1pt per 24h waiting; +3 B5 breach; +1 due-soon; +1 per flag;
// +2 docs missing; +1 high value (est. payout > ₹1,00,000).
const HIGH_VALUE_INR = 100000;

export function urgencyScore(claim) {
  const reasons = [];
  let score = 0;
  if (!isOpen(claim.status)) return { score: -1, reasons: ["Closed"] };

  const h = hoursSince(statusSince(claim)) ?? 0;
  const waitPts = Math.min(10, h / 24);
  if (waitPts >= 1) {
    score += waitPts;
    reasons.push(`${Math.floor(h)}h in ${claim.status.replaceAll("_", " ").toLowerCase()}`);
  }

  const sla = slaState(claim);
  if (sla === "breach") {
    score += 3;
    reasons.push("B5 SLA breach");
  } else if (sla === "warn") {
    score += 1;
    reasons.push("B5 limit due soon");
  }

  const flags = claim.flags ?? [];
  if (flags.length) {
    score += flags.length;
    reasons.push(`${flags.length} flag${flags.length > 1 ? "s" : ""}: ${flags.join(", ")}`);
  }

  const missing = claim.missing_documents ?? [];
  if (missing.length) {
    score += 2;
    reasons.push(`${missing.length} document${missing.length > 1 ? "s" : ""} missing`);
  }

  if ((claim.estimated_payable_inr ?? 0) > HIGH_VALUE_INR) {
    score += 1;
    reasons.push(`high value · est. ${formatINR(claim.estimated_payable_inr)}`);
  }

  return { score, reasons };
}
