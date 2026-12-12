import { pool, query, retryOnDeadlock, runWriteTransaction, WRITE_LOCK_KEY } from "../db.js";
import { istNow } from "../lib/time.js";
import { missingDocuments, labelDocuments } from "../lib/rules/documents.js";
import {
  triageClaim,
  ncbAtStake,
  policyActiveOn,
  buildNotifications,
  notificationTemplates,
} from "../lib/rules/engine.js";
import { calculatePayout } from "../lib/rules/payout.js";
import { APPROVED_STATUSES, CLAIM_TYPES, STATUSES } from "../lib/constants.js";

// ---------------------------------------------------------------- errors

class ValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------- reads

export async function getPolicy(policyNo) {
  const { rows } = await query("select * from policies where policy_no = $1", [policyNo]);
  return rows[0] ?? null;
}

export async function getGarage(garageId) {
  const { rows } = await query("select * from garages where garage_id = $1", [garageId]);
  return rows[0] ?? null;
}

export async function listGarages() {
  const { rows } = await query("select * from garages order by garage_id");
  return rows;
}

export async function listPolicies() {
  const { rows } = await query("select * from policies order by policy_no");
  return rows;
}

const CLAIM_SELECT = `
  select c.*,
         p.holder_first_name, p.city as policy_city, p.vehicle_make_model,
         p.vehicle_reg_no, p.idv_inr, p.start_date, p.end_date, p.zero_dep_addon,
         p.ncb_percent, p.base_od_premium_inr,
         g.name as garage_name, g.city as garage_city, g.network as garage_network
  from claims c
  join policies p on p.policy_no = c.policy_no
  left join garages g on g.garage_id = c.garage_id`;

/** Assemble one claim with its child rows and customer/ops views. */
export async function getClaimBundle(claimId) {
  const { rows } = await query(`${CLAIM_SELECT} where c.claim_id = $1`, [claimId]);
  const claim = rows[0];
  if (!claim) return null;

  const [docs, estimate, history, notifications] = await Promise.all([
    query("select doc_type from claim_documents where claim_id = $1 order by doc_type", [claimId]),
    query(
      `select line_no, item, part_type, amount_inr from claim_estimate_lines
       where claim_id = $1 order by line_no`,
      [claimId]
    ),
    query(
      `select id, occurred_at, actor, action, from_status, to_status, note, details
       from claim_history where claim_id = $1 order by occurred_at asc, id asc`,
      [claimId]
    ),
    query(
      `select id, recipient, template, message, created_at, meta
       from notifications where claim_id = $1 order by id asc`,
      [claimId]
    ),
  ]);

  return {
    claim,
    documents: docs.rows.map((r) => r.doc_type),
    estimate: estimate.rows,
    history: history.rows,
    notifications: notifications.rows,
  };
}

export async function listClaims(filters = {}) {
  const where = [];
  const params = [];
  const add = (sql, value) => {
    params.push(value);
    where.push(sql.replace("?", `$${params.length}`));
  };

  if (filters.status) add("c.status = ?", filters.status);
  if (filters.policy_no) add("c.policy_no = ?", filters.policy_no);
  if (filters.claim_type) add("c.claim_type = ?", filters.claim_type);
  if (filters.garage_id) add("c.garage_id = ?", filters.garage_id);
  if (filters.flag) add("c.flags @> ?::jsonb", JSON.stringify([filters.flag]));
  if (filters.docs_missing === "true" || filters.docs_missing === true)
    where.push("jsonb_array_length(c.missing_documents) > 0");
  if (filters.q) {
    params.push(`%${filters.q}%`);
    const n = `$${params.length}`;
    where.push(`(c.claim_id ilike ${n} or c.description ilike ${n} or p.vehicle_reg_no ilike ${n} or p.holder_first_name ilike ${n})`);
  }

  const sortCol = {
    status_updated_at: "c.status_updated_at",
    reported_at: "c.reported_at",
    created_at: "c.created_at",
    estimated_payable_inr: "c.estimated_payable_inr",
    claim_id: "c.claim_id",
  }[filters.sort] ?? "c.status_updated_at";
  const order = filters.order === "asc" ? "asc" : "desc";

  const sql = `${CLAIM_SELECT}
    ${where.length ? `where ${where.join(" and ")}` : ""}
    order by ${sortCol} ${order} nulls last, c.claim_id asc`;
  const { rows } = await query(sql, params);
  return rows;
}

export async function getClaim(claimId) {
  const { rows } = await query("select * from claims where claim_id = $1", [claimId]);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------- writes

/** Audit row. `clientOrPool` may be a transaction client or the pool itself. */
export async function addHistory(
  clientOrPool,
  { claimId, occurredAt, actor, action, fromStatus, toStatus, note, details }
) {
  await clientOrPool.query(
    `insert into claim_history
       (claim_id, occurred_at, actor, action, from_status, to_status, note, details)
     values ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [claimId, occurredAt, actor, action, fromStatus ?? null, toStatus ?? null, note ?? null, details ?? null]
  );
}

export async function addNotification(client, { claimId, recipient, template, message, createdAt, meta }) {
  await client.query(
    `insert into notifications (claim_id, recipient, template, message, created_at, meta)
     values ($1,$2,$3,$4,$5,$6)`,
    [claimId, recipient, template, message, createdAt, meta ?? null]
  );
}

/** Generated claim id from a sequence: safe under concurrency, above the seed range. */
async function nextClaimId(client) {
  const { rows } = await client.query(
    `select 'CL-' || lpad(nextval('claim_claim_id_seq')::text, 4, '0') as id`
  );
  return rows[0].id;
}

/** Part C response rebuilt from a stored row (used for idempotent re-files). */
async function contractFromStored(row) {
  const { rows } = await query(
    `select template from notifications where claim_id = $1 and recipient = 'CUSTOMER' order by id`,
    [row.claim_id]
  );
  const seen = new Set();
  const templates = [];
  for (const r of rows) {
    if (!seen.has(r.template)) {
      seen.add(r.template);
      templates.push(r.template);
    }
  }
  return {
    claim_id: row.claim_id,
    status: row.status,
    flags: row.flags,
    estimated_payable_inr: row.estimated_payable_inr,
    missing_documents: row.missing_documents,
    notifications: templates,
  };
}

export function approvedInYear(others, policy) {
  return others.filter(
    (o) =>
      APPROVED_STATUSES.includes(o.status) &&
      o.incident_date >= policy.start_date &&
      o.incident_date <= policy.end_date
  ).length;
}

function validateClaimInput(input) {
  const policyNo = input?.policy_no;
  const garageId = input?.garage_id;
  const claimType = input?.claim_type;
  const incidentDate = input?.incident_date;
  if (!policyNo) throw new ValidationError("policy_no is required");
  if (!garageId) throw new ValidationError("garage_id is required");
  if (!claimType) throw new ValidationError("claim_type is required");
  if (!incidentDate) throw new ValidationError("incident_date is required");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(incidentDate))
    throw new ValidationError("incident_date must be YYYY-MM-DD");
  if (Number.isNaN(Date.parse(incidentDate))) throw new ValidationError("incident_date is not a real date");
  if (input.reported_at && !/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2})?$/.test(input.reported_at))
    throw new ValidationError("reported_at must be YYYY-MM-DD or YYYY-MM-DDTHH:mm:ss");
  return { policyNo, garageId, claimType, incidentDate };
}

/**
 * File a claim (customer app and the judges' POST /api/claims share this path).
 *
 * The policy row is locked FOR UPDATE for the whole transaction, so concurrent
 * claims on the same policy serialize: the zero-dep remaining-benefit count and
 * the duplicate check always see every claim committed before them. Claim,
 * documents, estimate, audit history and outbox writes commit atomically.
 * Re-filing an existing claim_id is a no-op: no duplicate row, no new notifications.
 */
export async function fileClaim(input) {
  return retryOnDeadlock(() => fileClaimOnce(input));
}

async function fileClaimOnce(input) {
  const { policyNo, garageId, claimType, incidentDate } = validateClaimInput(input);

  if (input.claim_id) {
    const existing = await getClaim(input.claim_id);
    if (existing) return contractFromStored(existing);
  }

  if (!CLAIM_TYPES.includes(claimType))
    throw new ValidationError(`claim_type must be one of ${CLAIM_TYPES.join(", ")}`);

  const documents = [...new Set(Array.isArray(input.documents_submitted) ? input.documents_submitted : [])];
  const estimate = Array.isArray(input.estimate) ? input.estimate : [];
  for (const line of estimate) {
    if (!line?.item || !line?.part_type || !Number.isFinite(Number(line.amount_inr)) || Number(line.amount_inr) < 0 || Number(line.amount_inr) > 10_000_000)
      throw new ValidationError("each estimate line needs item, part_type and amount_inr");
  }

  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [WRITE_LOCK_KEY]);

    const policy = (
      await client.query("select * from policies where policy_no = $1 for update", [policyNo])
    ).rows[0];
    if (!policy) throw new ValidationError(`Unknown policy_no "${policyNo}"`, 404);
    const garage = (await client.query("select * from garages where garage_id = $1", [garageId])).rows[0];
    if (!garage) throw new ValidationError(`Unknown garage_id "${garageId}"`, 404);

    const { rows: others } = await client.query(
      `select claim_id, status, incident_date from claims
       where policy_no = $1 and claim_id <> coalesce($2, '')`,
      [policyNo, input.claim_id ?? null]
    );
    const approvedThisYear = approvedInYear(others, policy);

    const triage = triageClaim({
      policy,
      garage,
      otherClaimsOnPolicy: others,
      approvedThisYear,
      claim: {
        claim_type: claimType,
        incident_date: incidentDate,
        reported_at: input.reported_at ?? istNow(),
        declarations: input.declarations ?? {},
        documents_submitted: documents,
        estimate,
      },
    });

    const claimId = input.claim_id ?? (await nextClaimId(client));
    const now = istNow();

    await client.query(
      `insert into claims (claim_id, policy_no, claim_type, incident_date, reported_at,
           garage_id, description, declarations, status, status_updated_at,
           estimated_payable_inr, flags, missing_documents, triage_rule, triage_reason,
           payout_breakdown, approved_amount_inr, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
      [
        claimId,
        policyNo,
        claimType,
        incidentDate,
        input.reported_at ?? now,
        garageId,
        input.description ?? "",
        input.declarations ?? {},
        triage.status,
        now,
        triage.estimated_payable_inr,
        JSON.stringify(triage.flags),
        JSON.stringify(triage.missing_documents),
        triage.rule,
        triage.reason,
        JSON.stringify(triage.breakdown),
        triage.status === "FAST_TRACK_APPROVED" ? triage.estimated_payable_inr : null,
        now,
      ]
    );

    for (const doc of documents) {
      await client.query(`insert into claim_documents (claim_id, doc_type) values ($1,$2)`, [claimId, doc]);
    }
    for (const [i, line] of estimate.entries()) {
      await client.query(
        `insert into claim_estimate_lines (claim_id, line_no, item, part_type, amount_inr)
         values ($1,$2,$3,$4,$5)`,
        [claimId, i + 1, line.item, line.part_type, Math.round(Number(line.amount_inr))]
      );
    }

    await addHistory(client, {
      claimId,
      occurredAt: now,
      actor: "CUSTOMER",
      action: "CLAIM_FILED",
      fromStatus: null,
      toStatus: triage.status,
      note: "Claim filed",
      details: { claim_type: claimType, incident_date: incidentDate, garage_id: garageId },
    });

    await addHistory(client, {
      claimId,
      occurredAt: now,
      actor: "ENGINE",
      action: "TRIAGE_DECISION",
      fromStatus: null,
      toStatus: triage.status,
      note: triage.reason,
      details: {
        rule: triage.rule,
        flags: triage.flags,
        missing_documents: triage.missing_documents,
        estimated_payable_inr: triage.estimated_payable_inr,
        zero_dep_applied: triage.zero_dep_applied,
        ncb_at_stake_inr: triage.ncb_at_stake_inr,
      },
    });

    const notes = buildNotifications({ claimId, triage, garage, includeAck: true });
    for (const n of notes) {
      await addNotification(client, {
        claimId,
        recipient: n.recipient,
        template: n.template,
        message: n.message,
        createdAt: now,
        meta: n.meta,
      });
    }

    await client.query("commit");
    return {
      claim_id: claimId,
      status: triage.status,
      flags: triage.flags,
      estimated_payable_inr: triage.estimated_payable_inr,
      missing_documents: triage.missing_documents,
      notifications: notificationTemplates(notes),
    };
  } catch (err) {
    await client.query("rollback");
    // Lost a race to the same explicit claim_id: treat as the documented no-op re-file.
    if (err.code === "23505" && input.claim_id) {
      const existing = await getClaim(input.claim_id);
      if (existing) return contractFromStored(existing);
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Re-run triage for an existing claim, inside a transaction that already holds
 * the claim row. Locks the policy row so the zero-dep count can't race with a
 * concurrent filing. Used when the customer completes documents (R3 → onward)
 * and when they confirm the NCB advisory (R6 → onward).
 */
async function retriageLocked(client, claimRow, now, { skipNcbAdvisory = false } = {}) {
  const policy = (
    await client.query("select * from policies where policy_no = $1 for update", [claimRow.policy_no])
  ).rows[0];
  const garage = (await client.query("select * from garages where garage_id = $1", [claimRow.garage_id]))
    .rows[0];
  const { rows: others } = await client.query(
    `select claim_id, status, incident_date from claims
     where policy_no = $1 and claim_id <> $2`,
    [claimRow.policy_no, claimRow.claim_id]
  );
  const docs = (await client.query("select doc_type from claim_documents where claim_id = $1", [
    claimRow.claim_id,
  ])).rows.map((r) => r.doc_type);
  const estimate = (
    await client.query(
      `select item, part_type, amount_inr from claim_estimate_lines
       where claim_id = $1 order by line_no`,
      [claimRow.claim_id]
    )
  ).rows;

  const triage = triageClaim({
    policy,
    garage,
    otherClaimsOnPolicy: others,
    approvedThisYear: approvedInYear(others, policy),
    skipNcbAdvisory,
    claim: {
      claim_type: claimRow.claim_type,
      incident_date: claimRow.incident_date,
      reported_at: claimRow.reported_at,
      declarations: claimRow.declarations,
      documents_submitted: docs,
      estimate,
    },
  });

  await client.query(
    `update claims set status = $2, status_updated_at = $3, flags = $4,
        missing_documents = $5, estimated_payable_inr = $6, triage_rule = $7,
        triage_reason = $8, payout_breakdown = $9,
        approved_amount_inr = case when $2 = 'FAST_TRACK_APPROVED'
                                   then coalesce(approved_amount_inr, $6)
                                   else approved_amount_inr end
     where claim_id = $1`,
    [
      claimRow.claim_id,
      triage.status,
      now,
      JSON.stringify(triage.flags),
      JSON.stringify(triage.missing_documents),
      triage.estimated_payable_inr,
      triage.rule,
      triage.reason,
      JSON.stringify(triage.breakdown),
    ]
  );

  await addHistory(client, {
    claimId: claimRow.claim_id,
    occurredAt: now,
    actor: "ENGINE",
    action: "TRIAGE_DECISION",
    fromStatus: claimRow.status,
    toStatus: triage.status,
    note: triage.reason,
    details: {
      rule: triage.rule,
      flags: triage.flags,
      estimated_payable_inr: triage.estimated_payable_inr,
      retriage: true,
    },
  });

  // No ACK on re-triage: the claim isn't new. Rejections stay silent (B4).
  const notes = buildNotifications({ claimId: claimRow.claim_id, triage, garage, includeAck: false });
  for (const n of notes) {
    await addNotification(client, {
      claimId: claimRow.claim_id,
      recipient: n.recipient,
      template: n.template,
      message: n.message,
      createdAt: now,
      meta: n.meta,
    });
  }

  return { status: triage.status, notifications: notificationTemplates(notes), triage };
}

/** Customer submits more documents; recompute the missing list and re-triage when complete. */
export async function submitDocuments(claimId, documents, note) {
  return retryOnDeadlock(() => submitDocumentsOnce(claimId, documents, note));
}

async function submitDocumentsOnce(claimId, documents, note) {
  const claim = await getClaim(claimId);
  if (!claim) throw new ValidationError(`Unknown claim "${claimId}"`, 404);
  const docs = Array.isArray(documents) ? documents : [];
  if (docs.length === 0) throw new ValidationError("documents must be a non-empty array");

  const now = istNow();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [WRITE_LOCK_KEY]);

    const existing = new Set(
      (await client.query("select doc_type from claim_documents where claim_id = $1", [claimId])).rows.map(
        (r) => r.doc_type
      )
    );
    const added = [];
    for (const doc of docs) {
      if (!existing.has(doc)) {
        await client.query(`insert into claim_documents (claim_id, doc_type) values ($1,$2)`, [claimId, doc]);
        existing.add(doc);
        added.push(doc);
      }
    }
    const missing = missingDocuments(claim.claim_type, [...existing]);
    await client.query(`update claims set missing_documents = $2 where claim_id = $1`, [
      claimId,
      JSON.stringify(missing),
    ]);
    await addHistory(client, {
      claimId,
      occurredAt: now,
      actor: "CUSTOMER",
      action: "DOCUMENTS_SUBMITTED",
      fromStatus: claim.status,
      toStatus: claim.status,
      note: note ?? `Customer submitted: ${added.length ? added.join(", ") : "(duplicates ignored)"}`,
      details: { submitted: added, missing_after: missing },
    });

    // All documents in: the claim leaves R3 and triage runs again (R4–R8).
    let retriage = null;
    if (missing.length === 0 && claim.status === "DOCS_PENDING") {
      retriage = await retriageLocked(client, claim, now);
    }

    await client.query("commit");
    return {
      added,
      missing_documents: missing,
      status: retriage?.status ?? claim.status,
      notifications: retriage?.notifications ?? [],
    };
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

/** Customer answers the NCB advisory (R6): confirm and continue, or withdraw for ops to close. */
export async function ncbDecision(claimId, confirm) {
  return retryOnDeadlock(() => ncbDecisionOnce(claimId, confirm));
}

async function ncbDecisionOnce(claimId, confirm) {
  const claim = await getClaim(claimId);
  if (!claim) throw new ValidationError(`Unknown claim "${claimId}"`, 404);
  if (typeof confirm !== "boolean") throw new ValidationError("confirm must be true or false");

  const now = istNow();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query("select pg_advisory_xact_lock($1)", [WRITE_LOCK_KEY]);
    await addHistory(client, {
      claimId,
      occurredAt: now,
      actor: "CUSTOMER",
      action: "NCB_DECISION",
      fromStatus: claim.status,
      toStatus: claim.status,
      note: confirm
        ? "Customer confirmed: proceed with the claim despite the NCB impact."
        : "Customer withdrew the claim to keep the NCB discount.",
      details: { confirm },
    });

    let result = null;
    if (confirm && claim.status === "CUSTOMER_CONFIRMATION_PENDING") {
      result = await retriageLocked(client, claim, now, { skipNcbAdvisory: true });
    }

    await client.query("commit");
    return {
      claim_id: claimId,
      confirm,
      recorded_at: now,
      status: result?.status ?? claim.status,
      notifications: result?.notifications ?? [],
    };
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Ops changes the status; every change lands in the audit trail. Approving a
 * claim re-checks zero-dep eligibility at approval time (M-5): the policy row is
 * locked, other already-approved claims in the policy year are counted, and if
 * the two-claim limit is taken the payout is recomputed without the benefit —
 * so concurrent approvals can't share it either.
 */
export async function opsChangeStatus(claimId, status, note, approvedAmountInr, overrideWithdrawal) {
  return retryOnDeadlock(() =>
    opsChangeStatusOnce(claimId, status, note, approvedAmountInr, overrideWithdrawal)
  );
}

async function opsChangeStatusOnce(claimId, status, note, approvedAmountInr, overrideWithdrawal) {
  const claim = await getClaim(claimId);
  if (!claim) throw new ValidationError(`Unknown claim "${claimId}"`, 404);
  if (!STATUSES.includes(status))
    throw new ValidationError(`status must be one of: ${STATUSES.join(", ")}`);

  return runWriteTransaction((client) =>
    changeStatusLocked(client, claimId, status, note, approvedAmountInr, overrideWithdrawal)
  );
}

/** Status change inside a transaction that already holds the write lock. */
export async function changeStatusLocked(client, claimId, status, note, approvedAmountInr, overrideWithdrawal) {
    const now = istNow();
    // Serialize on the claim, then on the policy, so two simultaneous approvals
    // on one policy can't both see the same approved-claim count.
    const locked = (
      await client.query("select * from claims where claim_id = $1 for update", [claimId])
    ).rows[0];

    // The customer chose to withdraw this claim to keep their no-claim bonus
    // (R6 answered with confirm:false): approval needs an explicit human
    // override, so a routine approve can't accidentally pay out a withdrawn claim.
    if (APPROVED_STATUSES.includes(status) && !overrideWithdrawal) {
      const { rows: decisions } = await client.query(
        `select details from claim_history
         where claim_id = $1 and action = 'NCB_DECISION'
         order by occurred_at desc, id desc limit 1`,
        [claimId]
      );
      const lastDecision = decisions[0]?.details;
      if (lastDecision && lastDecision.confirm === false) {
        throw new ValidationError(
          "The customer withdrew this claim to keep their no-claim bonus. " +
            "To approve it anyway, send override_withdrawal: true — the override is recorded in the audit trail.",
          409
        );
      }
    }

    const final = ["REJECTED", "SETTLED", "AUTO_CLOSED"].includes(locked.status);
    if (final || (locked.status === "APPROVED" && !["APPROVED", "SETTLED"].includes(status)))
      throw new ValidationError(`A ${locked.status} claim can't move to ${status}`, 409);
    if (APPROVED_STATUSES.includes(status) && locked.status === "DOCS_PENDING")
      throw new ValidationError("Documents are still outstanding", 409);
    if (approvedAmountInr != null && (!Number.isInteger(approvedAmountInr) || approvedAmountInr < 0))
      throw new ValidationError("approved_amount_inr must be a whole number of rupees");

    let payoutAdjustment = null;
    let payable = locked.estimated_payable_inr;
    let breakdown = locked.payout_breakdown;
    let flags = locked.flags ?? [];

    if (APPROVED_STATUSES.includes(status) && locked.policy_no) {
      const policy = (
        await client.query("select * from policies where policy_no = $1 for update", [
          locked.policy_no,
        ])
      ).rows[0];
      if (policy?.zero_dep_addon) {
        const { rows: others } = await client.query(
          `select claim_id, status, incident_date from claims
           where policy_no = $1 and claim_id <> $2`,
          [locked.policy_no, claimId]
        );
        const otherApproved = approvedInYear(others, policy);
        const zeroDepAvailable = otherApproved < 2; // M-5 at approval time

        const estimate = (
          await client.query(
            `select item, part_type, amount_inr from claim_estimate_lines
             where claim_id = $1 order by line_no`,
            [claimId]
          )
        ).rows;
        const recomputed = calculatePayout({
          policy,
          claim: {
            claim_type: locked.claim_type,
            incident_date: locked.incident_date,
            estimate,
          },
          zeroDepAvailable,
        });

        if (recomputed.estimated_payable_inr !== locked.estimated_payable_inr) {
          payable = recomputed.estimated_payable_inr;
          breakdown = recomputed.breakdown;
          if (!zeroDepAvailable && !flags.includes("ZERO_DEP_EXHAUSTED"))
            flags = [...flags, "ZERO_DEP_EXHAUSTED"];
          payoutAdjustment = {
            from_inr: locked.estimated_payable_inr,
            to_inr: payable,
            reason: `Zero-dep benefit unavailable at approval: ${otherApproved} claims already approved in this policy year (M-5)`,
          };
          await addHistory(client, {
            claimId,
            occurredAt: now,
            actor: "ENGINE",
            action: "PAYOUT_RECOMPUTED",
            fromStatus: locked.status,
            toStatus: locked.status,
            note: `Payout recomputed at approval: ₹${payoutAdjustment.from_inr} → ₹${payoutAdjustment.to_inr}. ${payoutAdjustment.reason}`,
            details: payoutAdjustment,
          });
          await client.query(
            `update claims set estimated_payable_inr = $2, payout_breakdown = $3, flags = $4
             where claim_id = $1`,
            [claimId, payable, JSON.stringify(breakdown), JSON.stringify(flags)]
          );
        }
      }
    }

    // A recompute wins over an older, higher figure sent by the screen.
    if (payoutAdjustment && approvedAmountInr != null) approvedAmountInr = Math.min(approvedAmountInr, payable);
    if (approvedAmountInr != null) {
      // Seed claims carry no computed payout; the IDV is then the ceiling (M-2).
      const cap = payable ?? (await client.query("select idv_inr from policies where policy_no = $1", [locked.policy_no])).rows[0].idv_inr;
      if (approvedAmountInr > cap) throw new ValidationError(`approved_amount_inr can't exceed ${cap}`);
    }

    await client.query(
      `update claims set status = $2, status_updated_at = $3,
           approved_amount_inr = coalesce($4, case when $5 then $6 else approved_amount_inr end)
       where claim_id = $1`,
      [claimId, status, now, approvedAmountInr ?? null, payoutAdjustment ? true : false, payable]
    );
    await addHistory(client, {
      claimId,
      occurredAt: now,
      actor: "OPS",
      action: "STATUS_CHANGED",
      fromStatus: locked.status,
      toStatus: status,
      note: note ?? null,
      details: {
        ...(approvedAmountInr != null ? { approved_amount_inr: approvedAmountInr } : {}),
        ...(overrideWithdrawal ? { ncb_withdrawal_overridden: true } : {}),
        ...(payoutAdjustment ?? {}),
      },
    });
    return {
      from: locked.status,
      to: status,
      status_updated_at: now,
      ...(payoutAdjustment ? { payout_recomputed: payoutAdjustment } : {}),
    };
}

/** Ops adds a note without a status change. */
export async function opsAddNote(claimId, note) {
  const claim = await getClaim(claimId);
  if (!claim) throw new ValidationError(`Unknown claim "${claimId}"`, 404);
  if (!note || typeof note !== "string") throw new ValidationError("note is required");
  const now = istNow();
  await addHistory(pool, { claimId, occurredAt: now, actor: "OPS", action: "NOTE_ADDED", note });
  return { occurred_at: now };
}

export { ValidationError, ncbAtStake, policyActiveOn, labelDocuments };
