import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = path.join(ROOT, "data");

// The app under test, in-process on an ephemeral port.
const { default: app } = await import("../src/app.js");
const { migrate } = await import("../src/migrate.js");
const { resetToSeed } = await import("../src/reset.js");
const { pool, query } = await import("../src/db.js");

let server;
let base;

before(async () => {
  await migrate();
  await resetToSeed();
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

after(async () => {
  await resetToSeed(); // leave the DB in seed state for the running app
  server.close();
  await pool.end();
});

const post = async (p, body) => {
  const r = await fetch(base + p, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  return { status: r.status, body: await r.json() };
};
const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, body: await r.json() };
};

const seedClaims = JSON.parse(fs.readFileSync(path.join(DATA, "seed_claims.json"), "utf8")).claims;

test("reset restores the exact seed data", async () => {
  const { body } = await post("/api/admin/reset");
  assert.equal(body.ok, true);
  assert.equal(body.claims, 13);
  assert.equal(body.policies, 12);
  assert.equal(body.garages, 11);

  const counts = await query(
    `select
       (select count(*) from claims)::int as claims,
       (select count(*) from claim_documents)::int as docs,
       (select count(*) from claim_estimate_lines)::int as lines,
       (select count(*) from claim_history)::int as history,
       (select count(*) from notifications)::int as notifications`
  );
  const c = counts.rows[0];
  assert.equal(c.claims, 13);
  assert.equal(c.notifications, 0, "reset must clear the outbox");

  // A seed claim round-trips byte-for-byte on the fields the kit defines.
  const cl0101 = seedClaims.find((x) => x.claim_id === "CL-0101");
  const row = (await query("select * from claims where claim_id = 'CL-0101'")).rows[0];
  for (const key of [
    "policy_no",
    "claim_type",
    "incident_date",
    "reported_at",
    "garage_id",
    "description",
    "status",
    "status_updated_at",
    "reminders_sent",
    "last_reminder_at",
    "approved_amount_inr",
  ]) {
    const expected = key === "incident_date" ? cl0101.incident_date : cl0101[key];
    assert.deepEqual(row[key], expected, `CL-0101.${key}`);
  }
  const docs = (await query("select doc_type from claim_documents where claim_id='CL-0101' order by doc_type"))
    .rows.map((r) => r.doc_type);
  assert.deepEqual(docs, [...cl0101.documents_submitted].sort());
  const lines = (await query("select * from claim_estimate_lines where claim_id='CL-0101' order by line_no")).rows;
  assert.equal(lines.length, cl0101.estimate.length);
  assert.deepEqual(
    lines.map((l) => [l.item, l.part_type, l.amount_inr]),
    cl0101.estimate.map((l) => [l.item, l.part_type, l.amount_inr])
  );
  assert.equal(c.history >= 13, true, "each seed claim has audit history");
});

test("reset is idempotent and wipes non-seed state", async () => {
  await post("/api/claims", JSON.parse(fs.readFileSync(path.join(DATA, "practice_claims.json"), "utf8")).claims[0]);
  const before = (await query("select count(*)::int as n from claims")).rows[0].n;
  assert.equal(before, 14);
  await post("/api/admin/reset", {});
  const after = (await query("select count(*)::int as n from claims")).rows[0].n;
  assert.equal(after, 13);
  const outbox = (await query("select count(*)::int as n from notifications")).rows[0].n;
  assert.equal(outbox, 0);
});

test("POST /api/claims returns the Part C contract shape", async () => {
  await post("/api/admin/reset", {});
  const pc = JSON.parse(fs.readFileSync(path.join(DATA, "practice_claims.json"), "utf8")).claims[0];
  const { status, body } = await post("/api/claims", pc);
  assert.equal(status, 201);
  assert.deepEqual(Object.keys(body).sort(), [
    "claim_id",
    "estimated_payable_inr",
    "flags",
    "missing_documents",
    "notifications",
    "status",
  ]);
  assert.equal(body.claim_id, pc.claim_id);
  assert.deepEqual(body.notifications[0], "ACK");
  // PC-1 has all documents: no DOCS_MISSING, no missing docs.
  assert.deepEqual(body.missing_documents, []);
});

test("a filed claim appears in the ops queue and ops actions reach the customer", async () => {
  await post("/api/admin/reset", {});
  const pc = JSON.parse(fs.readFileSync(path.join(DATA, "practice_claims.json"), "utf8")).claims[0];
  await post("/api/claims", pc);

  // PC-1: full docs, payout ₹6,750 ≤ ₹25,000, network garage → R7 fast track
  const queue = await get("/api/ops/claims?status=FAST_TRACK_APPROVED");
  const ids = queue.body.claims.map((c) => c.claim_id);
  assert.ok(ids.includes(pc.claim_id), "filed claim must show in the ops queue");

  const detail = await get(`/api/ops/claims/${pc.claim_id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.policy.policy_no, pc.policy_no);
  assert.equal(detail.body.policy.vehicle_reg_no, "KA-03-LM-4321");
  assert.ok(detail.body.history.some((h) => h.action === "CLAIM_FILED"));
  assert.ok(detail.body.history.some((h) => h.action === "TRIAGE_DECISION"), "ops sees why the engine routed this");

  const change = await post(`/api/ops/claims/${pc.claim_id}/status`, {
    status: "APPROVED",
    note: "Estimate verified with garage",
    approved_amount_inr: 6750,
  });
  assert.equal(change.status, 200);
  assert.equal(change.body.to, "APPROVED");

  const customer = await get(`/api/claims/${pc.claim_id}`);
  assert.equal(customer.body.status, "APPROVED");
  assert.ok(customer.body.timeline.some((h) => h.action === "STATUS_CHANGED"));
  assert.ok(customer.body.next_steps.length > 0, "customer gets plain-language next steps");
});

test("customer documents endpoint recomputes missing documents", async () => {
  await post("/api/admin/reset", {});
  // CL-0112 is missing PHOTOS and REPAIR_ESTIMATE (glass claim, only RC submitted)
  const before = await get("/api/claims/CL-0112");
  assert.deepEqual([...before.body.documents.missing].sort(), ["PHOTOS", "REPAIR_ESTIMATE"]);

  const submit = await post("/api/claims/CL-0112/documents", { documents: ["PHOTOS"] });
  assert.deepEqual(submit.body.missing_documents, ["REPAIR_ESTIMATE"]);
  const after = await get("/api/claims/CL-0112");
  assert.deepEqual(after.body.documents.missing, ["REPAIR_ESTIMATE"]);
  assert.ok(after.body.timeline.some((h) => h.action === "DOCUMENTS_SUBMITTED"));
});

test("ops notes are recorded in the audit trail", async () => {
  await post("/api/admin/reset", {});
  const r = await post("/api/ops/claims/CL-0115/notes", { note: "Called customer, will confirm estimate" });
  assert.equal(r.status, 200);
  const detail = await get("/api/ops/claims/CL-0115");
  assert.ok(detail.body.history.some((h) => h.action === "NOTE_ADDED" && h.note?.includes("Called customer")));
});

test("validation: unknown policy, garage, claim type and status", async () => {
  await post("/api/admin/reset", {});
  const pc = JSON.parse(fs.readFileSync(path.join(DATA, "practice_claims.json"), "utf8")).claims[0];

  const badPolicy = await post("/api/claims", { ...pc, policy_no: "MP-9999" });
  assert.equal(badPolicy.status, 404);
  const badGarage = await post("/api/claims", { ...pc, garage_id: "G-99" });
  assert.equal(badGarage.status, 404);
  const badType = await post("/api/claims", { ...pc, claim_type: "meteor" });
  assert.equal(badType.status, 400);
  const badStatus = await post("/api/ops/claims/CL-0115/status", { status: "SOMETHING" });
  assert.equal(badStatus.status, 400);
  const noPolicy = await post("/api/claims", {});
  assert.equal(noPolicy.status, 400);

  // A well-formed but impossible date must be a 400, not an unhandled
  // Postgres 22008 that takes the server down (found live 16:04).
  const before = await get("/api/health");
  assert.equal(before.status, 200);
  const badDate = await post("/api/claims", { ...pc, incident_date: "2026-13-45" });
  assert.equal(badDate.status, 400);
  assert.ok(badDate.body.error.includes("calendar date"));
  const badDate2 = await post("/api/claims", { ...pc, reported_at: "2026-02-30T10:00:00" });
  assert.equal(badDate2.status, 400);
  const after = await get("/api/health");
  assert.equal(after.status, 200, "server must survive invalid dates");
});

test("re-filing the same claim_id does not duplicate or re-notify", async () => {
  await post("/api/admin/reset", {});
  const pc = JSON.parse(fs.readFileSync(path.join(DATA, "practice_claims.json"), "utf8")).claims[0];
  await post("/api/claims", pc);
  const again = await post("/api/claims", pc);
  assert.equal(again.status, 201);
  const n = (await query("select count(*)::int as n from claims where claim_id=$1", [pc.claim_id])).rows[0].n;
  assert.equal(n, 1);
  const acks = (
    await query("select count(*)::int as n from notifications where claim_id=$1 and template='ACK'", [pc.claim_id])
  ).rows[0].n;
  assert.equal(acks, 1);
});

test("policy identification accepts policy number plus vehicle registration", async () => {
  await post("/api/admin/reset", {});
  const ok = await get("/api/policies/MP-1006?reg_no=KA-03-LM-4321");
  assert.equal(ok.status, 200);
  assert.equal(ok.body.policy.holder_first_name, "Neha");
  const mismatch = await get("/api/policies/MP-1006?reg_no=KA-99-XX-0000");
  assert.equal(mismatch.status, 400);
  const missing = await get("/api/policies/MP-9999");
  assert.equal(missing.status, 404);
});

test("run-sla stub answers the Part C shape", async () => {
  await post("/api/admin/reset", {});
  const { body } = await post("/api/admin/run-sla", { now: "2026-12-12T18:00:00" });
  assert.ok(Array.isArray(body.actions));
});
