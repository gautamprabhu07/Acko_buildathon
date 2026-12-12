import { labelDocuments } from "./documents.js";

const inr = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

/**
 * B4 notifications for a triage outcome. Order matters for the API contract:
 * ACK is always first (only sent when a claim is newly filed).
 * REJECT_RECOMMENDED never gets an automatic message — a human must confirm.
 *
 * @returns {{ recipient, template, message, meta }[]}
 */
export function buildNotifications({ claimId, triage, garage, includeAck = true }) {
  const out = [];
  if (includeAck) {
    out.push({
      recipient: "CUSTOMER",
      template: "ACK",
      message: `We've received your claim ${claimId}. Our team has started on it — every update will show up here.`,
      meta: null,
    });
  }

  if (triage.status === "DOCS_PENDING") {
    const labels = labelDocuments(triage.missing_documents).join(", ");
    out.push({
      recipient: "CUSTOMER",
      template: "DOCS_MISSING",
      message: `To move your claim forward, please share: ${labels}.`,
      meta: { missing_documents: triage.missing_documents },
    });
  }

  if (triage.status === "FAST_TRACK_APPROVED") {
    out.push({
      recipient: "CUSTOMER",
      template: "APPROVED",
      message: `Good news — claim ${claimId} is approved for ${inr(triage.estimated_payable_inr)}. Cashless repair is available at ${garage.name}.`,
      meta: { amount_inr: triage.estimated_payable_inr },
    });
  }

  if (triage.status === "CUSTOMER_CONFIRMATION_PENDING") {
    out.push({
      recipient: "CUSTOMER",
      template: "NCB_ADVISORY",
      message: `Before we go ahead: this claim would pay ${inr(triage.estimated_payable_inr)}, but claiming would reset your no-claim bonus, worth ${inr(triage.ncb_at_stake_inr)} at renewal. Confirm here if you'd still like to claim.`,
      meta: {
        payout_inr: triage.estimated_payable_inr,
        ncb_at_stake_inr: triage.ncb_at_stake_inr,
      },
    });
  }

  return out;
}

/** Template names in send order — the Part C `notifications` array. */
export function notificationTemplates(notes) {
  return notes.map((n) => n.template);
}
