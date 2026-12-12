import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const DATA = path.join(ROOT, "data");

const { default: app } = await import("../src/app.js");
const { migrate } = await import("../src/migrate.js");
const { resetToSeed } = await import("../src/reset.js");
const { pool } = await import("../src/db.js");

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
const reset = () => post("/api/admin/reset", {});

const practiceClaims = JSON.parse(fs.readFileSync(path.join(DATA, "practice_claims.json"), "utf8")).claims;
const practice = (id) => practiceClaims.find((c) => c.claim_id === id);

// Session 2's report: after answering the NCB advisory the tracker still told
// the customer to confirm their choice. The recorded decision must drive the
// copy, not the unchanged status code.
test("withdrawing the NCB claim replaces the stale confirm prompt", async () => {
  await reset();
  const filed = await post("/api/claims", practice("PC-7"));
  assert.equal(filed.status, 201);
  assert.equal(filed.body.status, "CUSTOMER_CONFIRMATION_PENDING");

  const withdraw = await post("/api/claims/PC-7/ncb-decision", { confirm: false });
  assert.equal(withdraw.status, 200);
  assert.equal(withdraw.body.status, "CUSTOMER_CONFIRMATION_PENDING"); // no invented status

  const detail = await get("/api/claims/PC-7");
  const steps = detail.body.next_steps.join(" ");
  assert.doesNotMatch(steps, /confirm whether you want to go ahead/i);
  assert.match(steps, /keep your no-claim bonus/i);
  assert.match(steps, /no payout/i);
  assert.ok(detail.body.timeline.some((h) => h.action === "NCB_DECISION"));
});

test("a recorded NCB decision cannot be overwritten", async () => {
  await reset();
  await post("/api/claims", practice("PC-7"));
  const first = await post("/api/claims/PC-7/ncb-decision", { confirm: false });
  assert.equal(first.status, 200);

  const again = await post("/api/claims/PC-7/ncb-decision", { confirm: true });
  assert.equal(again.status, 409);
  const detail = await get("/api/claims/PC-7");
  assert.match(detail.body.next_steps.join(" "), /keep your no-claim bonus/i);
});

test("confirming the NCB advisory still continues the claim", async () => {
  await reset();
  await post("/api/claims", practice("PC-7"));
  const decision = await post("/api/claims/PC-7/ncb-decision", { confirm: true });
  assert.equal(decision.status, 200);
  assert.equal(decision.body.status, "FAST_TRACK_APPROVED");

  const detail = await get("/api/claims/PC-7");
  assert.doesNotMatch(detail.body.next_steps.join(" "), /confirm whether/i);
  assert.ok(detail.body.payout.breakdown, "the confirmed claim has an itemised payout");
});

test("rejected claims explain the outcome and never ask for documents", async () => {
  await reset();
  const detail = await get("/api/claims/CL-0105");
  assert.equal(detail.body.status, "REJECTED");
  assert.deepEqual(detail.body.documents.missing, []);
  assert.deepEqual(detail.body.documents.missing_labels, []);
  assert.equal(detail.body.documents.action_required, false);
  assert.match(detail.body.next_steps.join(" "), /rejected because the driver had no valid licence/i);

  const submit = await post("/api/claims/CL-0105/documents", { documents: ["DRIVING_LICENCE"] });
  assert.equal(submit.status, 409);
  const after = await get("/api/claims/CL-0105");
  assert.deepEqual(after.body.documents.missing, []);
});

test("an ops rejection note becomes the customer-facing reason", async () => {
  await reset();
  const change = await post("/api/ops/claims/CL-0110/status", {
    status: "REJECTED",
    note: "The damage predates this policy.",
  });
  assert.equal(change.status, 200);
  const detail = await get("/api/claims/CL-0110");
  assert.equal(detail.body.status, "REJECTED");
  assert.match(detail.body.next_steps.join(" "), /The damage predates this policy\./);
});

test("historical approved claims keep a null breakdown instead of a made-up one", async () => {
  await reset();
  const detail = await get("/api/claims/CL-0110");
  assert.equal(detail.body.status, "FAST_TRACK_APPROVED");
  assert.equal(detail.body.payout.approved_amount_inr, 9800);
  assert.equal(detail.body.payout.breakdown, null);
});

test("document submission still moves a docs-pending claim forward", async () => {
  await reset();
  const filed = await post("/api/claims", practice("PC-2"));
  assert.equal(filed.status, 201);
  assert.equal(filed.body.status, "DOCS_PENDING");

  const before = await get("/api/claims/PC-2");
  assert.deepEqual(before.body.documents.missing, ["REPAIR_ESTIMATE"]);
  assert.equal(before.body.documents.action_required, true);

  const submit = await post("/api/claims/PC-2/documents", { documents: ["REPAIR_ESTIMATE"] });
  assert.equal(submit.status, 200);
  assert.equal(submit.body.status, "FAST_TRACK_APPROVED");

  const after = await get("/api/claims/PC-2");
  assert.deepEqual(after.body.documents.missing, []);
  assert.equal(after.body.documents.action_required, false);
});
