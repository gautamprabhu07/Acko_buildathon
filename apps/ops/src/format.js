// Formatting + SLA/urgency helpers. API timestamps are IST without a timezone
// suffix; we treat them as wall-clock strings and compute ages against them.

const inr = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

export const formatINR = (v) =>
  v === null || v === undefined ? "—" : `₹${inr.format(v)}`;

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

// SLA policy (ops-facing, from the contract's B-rules framing):
// an open claim should be touched within 24h, resolved within 72h.
const OPEN_STATUSES = new Set([
  "DOCS_PENDING",
  "MANUAL_REVIEW",
  "SENIOR_REVIEW",
  "CUSTOMER_CONFIRMATION_PENDING",
  "REJECT_RECOMMENDED",
]);

export const isOpen = (status) => OPEN_STATUSES.has(status);

/** "breach" | "warn" | "ok" | "closed" for a queue row. */
export function slaState(claim) {
  if (!isOpen(claim.status)) return "closed";
  const since = hoursSince(claim.status_updated_at) ?? 0;
  const waitingOnCustomer = claim.status === "DOCS_PENDING" || claim.status === "CUSTOMER_CONFIRMATION_PENDING";
  // Clock runs from the last status change; customer-pending claims get more slack.
  const warnH = waitingOnCustomer ? 72 : 24;
  const breachH = waitingOnCustomer ? 240 : 72;
  if (since >= breachH) return "breach";
  if (since >= warnH) return "warn";
  return "ok";
}

export const SLA_LABEL = {
  breach: "SLA breach",
  warn: "At risk",
  ok: "On track",
  closed: "Closed",
};

/**
 * Urgency score for client-side sorting: work older claims first, and pull
 * flagged / docs-missing / high-value claims up. Higher = more urgent.
 */
export function urgencyScore(claim) {
  if (!isOpen(claim.status)) return -1;
  const h = hoursSince(claim.status_updated_at) ?? 0;
  let score = h / 24;
  const flags = claim.flags ?? [];
  score += flags.length * 1.5;
  if ((claim.missing_documents ?? []).length) score += 1;
  if (flags.includes("POLICY_INACTIVE") || flags.includes("EXCLUSION")) score += 2;
  if ((claim.estimated_payable_inr ?? 0) > 100000) score += 1;
  if (slaState(claim) === "breach") score += 3;
  return score;
}
