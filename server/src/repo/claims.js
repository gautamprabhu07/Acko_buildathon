import { pool, query } from "../db.js";
import { istNow } from "../lib/time.js";
import { missingDocuments } from "../lib/rules/documents.js";
import { triageClaim, ncbAtStake, policyActiveOn } from "../lib/rules/engine.js";
import { APPROVED_STATUSES, CLAIM_TYPES, STATUSES } from "../lib/constants.js";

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
  join garages g on g.garage_id = c.garage_id`;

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

/** Next claim id: CL-XXXX, above the seed range (seed tops out at CL-0116). */
export async function nextClaimId() {
  const { rows } = await query(
    `select coalesce(max(substring(claim_id from 4)::int), 100) + 1 as n
     from claims where claim_id like 'CL-%'`
  );
  const n = Math.max(rows[0].n, 200);
  return `CL-${String(n).padStart(4, "0")}`;
}

/** Approved claims on a policy whose incident date falls in the same policy year (M-5). */
export async function approvedClaimsThisPolicyYear(policy, incidentDate) {
  if (!policy) return 0;
  const { rows } = await query(
    `select count(*)::int as n from claims
     where policy_no = $1 and status = any($2)
       and incident_date between $3 and $4`,
    [policy.policy_no, APPROVED_STATUSES, policy.start_date, policy.end_date]
  );
  return rows[0].n;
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
  return { policyNo, garageId, claimType, incidentDate };
}

/**
 * File a claim (customer app and judges' POST /api/claims share this path).
 * Re-filing an existing claim_id is a no-op: no duplicate row, no new notifications.
 * Returns the Part C contract shape.
 */
export async function fileClaim(input) {
  const { policyNo, garageId, claimType, incidentDate } = validateClaimInput(input);

  const policy = await getPolicy(policyNo);
  if (!policy) throw new ValidationError(`Unknown policy_no "${policyNo}"`, 404);
  const garage = await getGarage(garageId);
  if (!garage) throw new ValidationError(`Unknown garage_id "${garageId}"`, 404);

  if (input.claim_id) {
    const existing = await getClaim(input.claim_id);
    if (existing) return claimContractResponse(existing, []);
  }

  if (!CLAIM_TYPES.includes(claimType))
    throw new ValidationError(`claim_type must be one of ${CLAIM_TYPES.join(", ")}`);

  const documents = Array.isArray(input.documents_submitted) ? input.documents_submitted : [];
  const estimate = Array.isArray(input.estimate) ? input.estimate : [];

  const context = { approvedClaimsThisPolicyYear: await approvedClaimsThisPolicyYear(policy, incidentDate) };
  const triage = triageClaim(
    {
      ...input,
      claim_type: claimType,
      incident_date: incidentDate,
      documents_submitted: documents,
    },
    context
  );

  const claimId = input.claim_id ?? (await nextClaimId());
  const now = istNow();
  const notifications = ["ACK"]; // ACK always first (B4)

  const client = await pool.connect();
  try {
    await client.query("begin");

    await client.query(
      `insert into claims (claim_id, policy_no, claim_type, incident_date, reported_at,
           garage_id, description, declarations, status, status_updated_at,
           estimated_payable_inr, flags, missing_documents, triage_rule, triage_reason, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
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
        [claimId, i + 1, line.item, line.part_type, line.amount_inr]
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
      },
    });

    await addNotification(client, {
      claimId,
      recipient: "CUSTOMER",
      template: "ACK",
      message: `We've received your claim ${claimId}. We'll keep you updated here.`,
      createdAt: now,
    });

    if (triage.status === "DOCS_PENDING" && triage.missing_documents.length > 0) {
      notifications.push("DOCS_MISSING");
      await addNotification(client, {
        claimId,
        recipient: "CUSTOMER",
        template: "DOCS_MISSING",
        message: `To move your claim forward, please share: ${triage.missing_documents.join(", ")}.`,
        createdAt: now,
        meta: { missing_documents: triage.missing_documents },
      });
    }

    await client.query("commit");
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }

  return {
    claim_id: claimId,
    status: triage.status,
    flags: triage.flags,
    estimated_payable_inr: triage.estimated_payable_inr,
    missing_documents: triage.missing_documents,
    notifications,
  };
}

/** Part C response shape, rebuilt from a stored row (used for idempotent re-files). */
export function claimContractResponse(claimRow, notifications) {
  return {
    claim_id: claimRow.claim_id,
    status: claimRow.status,
    flags: claimRow.flags,
    estimated_payable_inr: claimRow.estimated_payable_inr,
    missing_documents: claimRow.missing_documents,
    notifications,
  };
}

/** Customer submits more documents; recompute the missing list (B1). */
export async function submitDocuments(claimId, documents, note) {
  const claim = await getClaim(claimId);
  if (!claim) throw new ValidationError(`Unknown claim "${claimId}"`, 404);
  const docs = Array.isArray(documents) ? documents : [];
  if (docs.length === 0) throw new ValidationError("documents must be a non-empty array");

  const now = istNow();
  const client = await pool.connect();
  try {
    await client.query("begin");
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
    await client.query("commit");
    return { added, missing_documents: missing };
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

/** Ops changes the status; every change lands in the audit trail. */
export async function opsChangeStatus(claimId, status, note, approvedAmountInr) {
  const claim = await getClaim(claimId);
  if (!claim) throw new ValidationError(`Unknown claim "${claimId}"`, 404);
  if (!STATUSES.includes(status))
    throw new ValidationError(`status must be one of: ${STATUSES.join(", ")}`);

  const now = istNow();
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      `update claims set status = $2, status_updated_at = $3,
           approved_amount_inr = coalesce($4, approved_amount_inr)
       where claim_id = $1`,
      [claimId, status, now, approvedAmountInr ?? null]
    );
    await addHistory(client, {
      claimId,
      occurredAt: now,
      actor: "OPS",
      action: "STATUS_CHANGED",
      fromStatus: claim.status,
      toStatus: status,
      note: note ?? null,
      details: approvedAmountInr != null ? { approved_amount_inr: approvedAmountInr } : null,
    });
    await client.query("commit");
    return { from: claim.status, to: status, status_updated_at: now };
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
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

export { ValidationError, ncbAtStake, policyActiveOn };
