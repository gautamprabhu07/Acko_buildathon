import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runWriteTransaction } from "./db.js";
import { missingDocuments } from "./lib/rules/documents.js";
import { clearUploads } from "./v2/files.js";

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "data");

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), "utf8"));
}

export function loadKitData() {
  return {
    policies: readJson("policies.json").policies,
    garages: readJson("garages.json").garages,
    seedClaims: readJson("seed_claims.json").claims,
  };
}

/**
 * Reset the database to exactly the kit seed data, inside one transaction:
 * either everything is restored or nothing changes. The outbox is cleared;
 * seed claims get one CLAIM_FILED history row each so timelines are never empty.
 */
export async function resetToSeed() {
  const { policies, garages, seedClaims } = loadKitData();
  const counts = await runWriteTransaction(async (client) => {
    await client.query(
      `truncate table claim_history, notifications, claim_documents, claim_estimate_lines,
                  claims, policies, garages, sessions, attachments restart identity cascade`
    );

    for (const p of policies) {
      await client.query(
        `insert into policies (policy_no, holder_first_name, city, vehicle_make_model,
             vehicle_reg_no, first_registration_date, idv_inr, start_date, end_date,
             zero_dep_addon, ncb_percent, base_od_premium_inr)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          p.policy_no,
          p.holder_first_name,
          p.city,
          p.vehicle.make_model,
          p.vehicle.reg_no,
          p.vehicle.first_registration_date,
          p.idv_inr,
          p.start_date,
          p.end_date,
          p.zero_dep_addon,
          p.ncb_percent,
          p.base_od_premium_inr,
        ]
      );
    }

    for (const g of garages) {
      await client.query(
        `insert into garages (garage_id, name, city, network) values ($1,$2,$3,$4)`,
        [g.garage_id, g.name, g.city, g.network]
      );
    }

    for (const c of seedClaims) {
      // B1: derive the pending-documents list so seed DOCS_PENDING claims show
      // what's missing, exactly like newly filed claims do.
      const missing = missingDocuments(c.claim_type, c.documents_submitted);
      await client.query(
        `insert into claims (claim_id, policy_no, claim_type, incident_date, reported_at,
             garage_id, description, declarations, status, status_updated_at,
             reminders_sent, last_reminder_at, approved_amount_inr,
             estimated_payable_inr, flags, missing_documents, triage_rule, triage_reason, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'[]',$15,null,null,$5)`,
        [
          c.claim_id,
          c.policy_no,
          c.claim_type,
          c.incident_date,
          c.reported_at,
          c.garage_id,
          c.description,
          c.declarations,
          c.status,
          c.status_updated_at,
          c.reminders_sent,
          c.last_reminder_at,
          c.approved_amount_inr,
          c.approved_amount_inr ?? null,
          JSON.stringify(missing),
        ]
      );

      for (const doc of c.documents_submitted) {
        await client.query(
          `insert into claim_documents (claim_id, doc_type) values ($1,$2)`,
          [c.claim_id, doc]
        );
      }
      for (const [i, line] of c.estimate.entries()) {
        await client.query(
          `insert into claim_estimate_lines (claim_id, line_no, item, part_type, amount_inr)
           values ($1,$2,$3,$4,$5)`,
          [c.claim_id, i + 1, line.item, line.part_type, line.amount_inr]
        );
      }

      await client.query(
        `insert into claim_history (claim_id, occurred_at, actor, action, from_status, to_status, note, details)
         values ($1,$2,'SYSTEM','CLAIM_FILED',null,$3,$4,null)`,
        [c.claim_id, c.reported_at, c.status, "Claim imported from seed data"]
      );
    }

    // Outbox intentionally left empty: reset must clear it.

    return { policies: policies.length, garages: garages.length, claims: seedClaims.length };
  });
  await clearUploads(); // evidence belongs to the claims just removed
  return counts;
}
