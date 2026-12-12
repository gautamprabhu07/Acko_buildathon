import { pool, query, retryOnDeadlock, WRITE_LOCK_KEY } from "../db.js";
import { istNow, hoursBetween, daysBetween } from "../lib/time.js";
import { labelDocuments } from "../lib/rules/documents.js";
import { addHistory, addNotification } from "./claims.js";

/**
 * B5 SLA job. Runs on demand with a given `now` (Part C) and on a schedule
 * from index.js. Each claim's action is its own transaction: an update, its
 * audit row and its outbox row commit together or not at all.
 *
 * S1  DOCS_PENDING, < 3 reminders, ≥ 72h since last reminder
 *     (or since status_updated_at when none sent) → REMINDER_SENT
 * S2  DOCS_PENDING, 3 reminders, ≥ 15 days since status_updated_at → AUTO_CLOSED
 * S3  MANUAL_REVIEW / SENIOR_REVIEW, > 48h since status_updated_at → SLA_BREACH,
 *     at most once per status period (a new status resets the clock).
 */
export async function runSlaJob(now) {
  const moment = now ?? istNow();
  const { rows: candidates } = await query(
    `select claim_id, status, status_updated_at, reminders_sent, last_reminder_at, missing_documents
     from claims
     where status in ('DOCS_PENDING', 'MANUAL_REVIEW', 'SENIOR_REVIEW')
     order by claim_id`
  );

  const actions = [];
  for (const c of candidates) {
    const action = await processCandidate(c.claim_id, moment);
    if (action) actions.push(action);
  }
  return actions;
}

async function processCandidate(claimId, now) {
  // Each attempt is a self-contained transaction, so a deadlock (40P01)
  // discards it cleanly and the whole claim is simply retried.
  return retryOnDeadlock(() => processCandidateOnce(claimId, now));
}

async function processCandidateOnce(claimId, now) {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [WRITE_LOCK_KEY]);

    // Re-read under lock: ops may have changed the claim since we listed it.
    const { rows } = await client.query(
      `select claim_id, status, status_updated_at, reminders_sent, last_reminder_at, missing_documents
       from claims where claim_id = $1 for update`,
      [claimId]
    );
    const claim = rows[0];

    let action = null;
    if (claim?.status === "DOCS_PENDING") {
      // V2: officer-requested documents are reminded about but never auto-close.
      const { rowCount: requested } = await client.query(
        "select 1 from document_requests where claim_id = $1 and status = 'OPEN'", [claimId]);
      if (claim.reminders_sent >= 3 && !requested) {
        // S2: at least 15 days since status_updated_at
        if (daysBetween(claim.status_updated_at, now) >= 15) {
          action = await autoClose(client, claim, now);
        }
      } else if (claim.reminders_sent < 3) {
        // S1: at least 72h since the last reminder, or since status_updated_at
        const since = claim.last_reminder_at ?? claim.status_updated_at;
        if (hoursBetween(since, now) >= 72) {
          action = await sendReminder(client, claim, now);
        }
      }
    } else if (claim && ["MANUAL_REVIEW", "SENIOR_REVIEW"].includes(claim.status)) {
      // S3: more than 48h, once per status period
      if (hoursBetween(claim.status_updated_at, now) > 48) {
        const { rows: sent } = await client.query(
          `select 1 from notifications
           where claim_id = $1 and template = 'SLA_BREACH' and created_at >= $2
           limit 1`,
          [claimId, claim.status_updated_at]
        );
        if (!sent.length) {
          action = await sendBreach(client, claim, now);
        }
      }
    }

    if (action) await client.query("commit");
    else await client.query("rollback");
    return action;
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

async function sendReminder(client, claim, now) {
  const reminderNo = claim.reminders_sent + 1;
  const labels = labelDocuments(claim.missing_documents ?? []).join(", ");
  // S1 touches reminders_sent and last_reminder_at only — status_updated_at stays.
  await client.query(
    `update claims set reminders_sent = $2, last_reminder_at = $3
     where claim_id = $1 and status = 'DOCS_PENDING'`,
    [claim.claim_id, reminderNo, now]
  );
  await addHistory(client, {
    claimId: claim.claim_id,
    occurredAt: now,
    actor: "SYSTEM",
    action: "REMINDER_SENT",
    fromStatus: "DOCS_PENDING",
    toStatus: "DOCS_PENDING",
    note: `Reminder ${reminderNo}: still waiting for ${labels}`,
    details: { reminder_no: reminderNo, missing_documents: claim.missing_documents },
  });
  await addNotification(client, {
    claimId: claim.claim_id,
    recipient: "CUSTOMER",
    template: "REMINDER",
    message: `Reminder ${reminderNo} of 3: we still need ${labels} for claim ${claim.claim_id}. Share them here to keep your claim moving — after 3 reminders and 15 days, claims close automatically.`,
    createdAt: now,
    meta: { reminder_no: reminderNo, missing_documents: claim.missing_documents },
  });
  return { claim_id: claim.claim_id, action: "REMINDER_SENT" };
}

async function autoClose(client, claim, now) {
  const { rowCount } = await client.query(
    `update claims set status = 'AUTO_CLOSED', status_updated_at = $2
     where claim_id = $1 and status = 'DOCS_PENDING'`,
    [claim.claim_id, now]
  );
  if (!rowCount) return null; // ops raced us; their change stands
  await addHistory(client, {
    claimId: claim.claim_id,
    occurredAt: now,
    actor: "SYSTEM",
    action: "AUTO_CLOSED",
    fromStatus: "DOCS_PENDING",
    toStatus: "AUTO_CLOSED",
    note: "Auto-closed: 3 reminders sent and documents still missing 15 days after filing",
    details: null,
  });
  await addNotification(client, {
    claimId: claim.claim_id,
    recipient: "CUSTOMER",
    template: "AUTO_CLOSED",
    message: `We've closed claim ${claim.claim_id} automatically because we didn't receive the missing documents. Reply here if you'd like to reopen it.`,
    createdAt: now,
    meta: null,
  });
  return { claim_id: claim.claim_id, action: "AUTO_CLOSED" };
}

async function sendBreach(client, claim, now) {
  await addNotification(client, {
    claimId: claim.claim_id,
    recipient: "OPS_LEAD",
    template: "SLA_BREACH",
    message: `SLA breach: claim ${claim.claim_id} has been in ${claim.status} for more than 48 hours (since ${claim.status_updated_at}).`,
    createdAt: now,
    meta: { status: claim.status, status_updated_at: claim.status_updated_at },
  });
  await addHistory(client, {
    claimId: claim.claim_id,
    occurredAt: now,
    actor: "SYSTEM",
    action: "SLA_BREACH",
    fromStatus: claim.status,
    toStatus: claim.status,
    note: `SLA breach: in ${claim.status} for more than 48 hours`,
    details: null,
  });
  return { claim_id: claim.claim_id, action: "SLA_BREACH" };
}
