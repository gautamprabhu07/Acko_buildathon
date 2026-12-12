// All timestamps in ClaimDesk are IST with no timezone suffix (kit Part C).
// We treat them as plain local strings and never convert through the DB clock.

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** Current moment as an IST string: "YYYY-MM-DDTHH:mm:ss". */
export function istNow() {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 19);
}

export function istToday() {
  return istNow().slice(0, 10);
}

/** Parse "YYYY-MM-DD" or "YYYY-MM-DDTHH:mm:ss" into a UTC-anchored Date for math only. */
export function parseIST(str) {
  if (!str || typeof str !== "string") return null;
  const iso = str.length === 10 ? `${str}T00:00:00` : str;
  const d = new Date(`${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function hoursBetween(fromStr, toStr) {
  const a = parseIST(fromStr);
  const b = parseIST(toStr);
  if (!a || !b) return null;
  return (b.getTime() - a.getTime()) / (60 * 60 * 1000);
}

export function daysBetween(fromStr, toStr) {
  const h = hoursBetween(fromStr, toStr);
  return h === null ? null : h / 24;
}

/**
 * Car age in completed months from first_registration_date to incident_date.
 * A month counts as complete only when the day of the month has been reached (M-4).
 */
export function completedMonths(fromDateStr, toDateStr) {
  const from = parseIST(fromDateStr);
  const to = parseIST(toDateStr);
  if (!from || !to || to < from) return 0;
  let months =
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (to.getUTCMonth() - from.getUTCMonth());
  if (to.getUTCDate() < from.getUTCDate()) months -= 1;
  return Math.max(months, 0);
}

/** Round half up, once, at the end (money in whole rupees). */
export function roundHalfUp(value) {
  return Math.sign(value) * Math.round(Math.abs(value) + Number.EPSILON);
}
