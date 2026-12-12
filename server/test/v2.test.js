// End-to-end V2 journeys. Resets the database: run only against a dev branch.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

process.env.STORAGE_DIR = path.join(os.tmpdir(), `claimdesk-test-${process.pid}`);
process.env.DEMO_SECRET ??= "test-only-secret-0123456789";

const { default: app } = await import("../src/app.js");
const { migrate } = await import("../src/migrate.js");
const { resetToSeed } = await import("../src/reset.js");
const { pool, query } = await import("../src/db.js");
const { passcodeFor } = await import("../src/v2/auth.js");
const { runSlaJob } = await import("../src/repo/sla.js");
const { runIntakeAgent, runReviewV2 } = await import("../src/v2/ai.js");

let server, base, cust, other, officer, g1, g2;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);

async function call(method, url, token, body) {
  const form = body instanceof FormData;
  const r = await fetch(`${base}/api${url}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !form ? { "content-type": "application/json" } : {}) },
    body: form ? body : body ? JSON.stringify(body) : undefined,
  });
  const type = r.headers.get("content-type") ?? "";
  return { status: r.status, body: type.includes("json") ? await r.json() : Buffer.from(await r.arrayBuffer()) };
}
const up = async (token, docType, extra = {}, bytes = PNG, name = "a.png") => {
  const form = new FormData();
  form.set("file", new Blob([bytes]), name);
  form.set("doc_type", docType);
  for (const [k, v] of Object.entries(extra)) form.set(k, v);
  return call("POST", "/v2/uploads", token, form);
};
const login = async (body) => (await call("POST", "/v2/auth/login", null, body)).body.token;
const declarations = { driver_had_valid_licence: true, alcohol_involved: false, commercial_use: false };
const ops = async (id) => (await call("GET", `/v2/ops/claims/${id}`, officer)).body;
const act = async (id, suffix, body) =>
  call("POST", `/v2/ops/claims/${id}/${suffix}`, officer, { expected_version: (await ops(id)).version, ...body });

async function file(type, docs, key, garage_id, date = "2026-12-01") {
  const file_ids = [];
  for (const d of docs) file_ids.push((await up(cust, d)).body.file_id);
  return call("POST", "/v2/claims/intake", cust, {
    idempotency_key: key, claim_type: type, incident_date: date, description: "Test incident",
    declarations, file_ids, confirmed: true, ...(garage_id ? { garage_id } : {}),
  });
}

before(async () => {
  await migrate();
  await resetToSeed();
  await new Promise((done) => (server = app.listen(0, done)));
  base = `http://127.0.0.1:${server.address().port}`;
  const reg = async (no) => (await query("select vehicle_reg_no from policies where policy_no = $1", [no])).rows[0].vehicle_reg_no;
  cust = await login({ role: "customer", policy_no: "MP-1006", reg_no: await reg("MP-1006") });
  other = await login({ role: "customer", policy_no: "MP-1002", reg_no: await reg("MP-1002") });
  officer = await login({ role: "officer", passcode: passcodeFor("officer") });
  g1 = await login({ role: "garage", garage_id: "G-01", passcode: passcodeFor("G-01") });
  g2 = await login({ role: "garage", garage_id: "G-02", passcode: passcodeFor("G-02") });
});
after(async () => {
  await resetToSeed();
  server.close();
  await pool.end();
});

test("sessions and roles are enforced by the server", async () => {
  assert.equal((await call("GET", "/v2/ops/claims")).status, 401);
  assert.equal((await call("GET", "/v2/ops/claims", cust)).status, 403);
  assert.equal(await login({ role: "garage", garage_id: "G-02", passcode: passcodeFor("G-01") }), undefined);
});

test("uploads are judged by content and size", async () => {
  assert.equal((await up(cust, "PHOTOS", {}, Buffer.from("<html>nope"), "x.png")).status, 415);
  assert.equal((await up(cust, "PHOTOS", {}, Buffer.concat([PNG, Buffer.alloc(9 * 1024 * 1024)]))).status, 413);
  const ok = await up(cust, "PHOTOS", {}, PNG, "../../evil.png");
  assert.equal(ok.body.filename, "evil.png");
  assert.deepEqual((await call("GET", `/v2/files/${ok.body.file_id}`, cust)).body, PNG);
  assert.equal((await call("GET", `/v2/files/${ok.body.file_id}`, other)).status, 404);
});

test("accident journey: intake, assessment, revision, documents, decision", async () => {
  assert.equal((await call("POST", "/v2/claims/intake", cust, { claim_type: "accident", estimate: [] })).status, 400);
  const filed = await file("accident", ["RC", "DRIVING_LICENCE", "PHOTOS"], "acc-1", "G-01");
  assert.equal(filed.status, 201, JSON.stringify(filed.body));
  const id = filed.body.claim_id;
  assert.equal(filed.body.estimated_payable_inr, null);
  assert.equal(filed.body.payout_state, "PENDING_ASSESSMENT");
  assert.equal((await file("accident", [], "acc-1", "G-01")).body.claim_id, id, "replay returns the same claim");
  assert.equal((await call("GET", `/v2/claims/${id}`, other)).status, 404);
  assert.equal((await call("GET", `/claims/${id}`)).status, 404, "legacy routes hide V2 claims");

  assert.equal((await act(id, "decision", { decision: "APPROVE", note: "x" })).body.code, "ASSESSMENT_INCOMPLETE");

  const assigned = await act(id, "assignments", { garage_id: "G-01", instructions: "Inspect" });
  assert.equal(assigned.body.status, "GARAGE_ASSESSMENT_PENDING", JSON.stringify(assigned.body));
  const aid = assigned.body.assignments[0].assignment_id;
  assert.equal((await call("GET", `/v2/garage/assignments/${aid}`, g2)).status, 404);
  assert.equal((await call("POST", `/v2/garage/assignments/${aid}/accept`, g2)).status, 404);
  assert.equal((await call("POST", `/v2/garage/assignments/${aid}/accept`, g1)).status, 200);

  const submit = (key, expected_version, amount_inr) =>
    call("POST", `/v2/garage/assignments/${aid}/assessments`, g1, {
      idempotency_key: key, expected_version, findings: "Bumper damaged", file_ids: [],
      lines: [{ item: "Bumper", part_type: "plastic", action: "REPLACE", amount_inr }],
    });
  const [first, double] = await Promise.all([submit("s1", 0, 90000), submit("s1", 0, 90000)]);
  assert.deepEqual([first.status, double.status].sort(), [200, 201], JSON.stringify([first.body, double.body]));
  let claim = await ops(id);
  assert.equal(claim.assessments.length, 1);
  assert.ok(Number.isInteger(claim.estimated_payable_inr));
  assert.notEqual(claim.status, "FAST_TRACK_APPROVED");

  const revise = await act(id, "assessment/revision", { reason: "Check the price" });
  assert.equal(revise.body.estimated_payable_inr, null);
  assert.equal((await submit("s2", 0, 80000)).body.code, "STALE_VERSION");
  assert.equal((await submit("s2", 1, 80000)).status, 201);
  assert.equal((await ops(id)).assessments.length, 2, "earlier versions are kept");

  const asked = await act(id, "document-requests", { items: ["RC"], reason: "Blurry copy" });
  assert.equal(asked.body.status, "DOCS_PENDING");
  const requestId = asked.body.document_requests[0].request_id;
  await act(id, "assessment/accept", {});
  assert.equal((await act(id, "decision", { decision: "APPROVE", note: "x" })).body.code, "DOCUMENTS_OUTSTANDING");

  // Requested documents never auto-close a claim.
  await query("update claims set reminders_sent = 3 where claim_id = $1", [id]);
  await runSlaJob("2027-03-01T00:00:00");
  assert.equal((await ops(id)).status, "DOCS_PENDING");

  const rc = (await up(cust, "RC", { claim_id: id })).body.file_id;
  const answered = await call("POST", `/v2/claims/${id}/document-requests/${requestId}/response`, cust, { items: [{ doc_type: "RC", file_ids: [rc] }] });
  assert.equal(answered.status, 200, JSON.stringify(answered.body));
  assert.notEqual(answered.body.status, "DOCS_PENDING");
  await act(id, `document-requests/${requestId}/review`, { decision: "ACCEPT" });

  if ((await ops(id)).status === "CUSTOMER_CONFIRMATION_PENDING")
    await call("POST", `/v2/claims/${id}/ncb-decision`, cust, { confirm: true });
  claim = await ops(id);
  const both = await Promise.all(
    ["APPROVE", "REJECT"].map((decision) => call("POST", `/v2/ops/claims/${id}/decision`, officer, { decision, note: "Reviewed", expected_version: claim.version }))
  );
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], JSON.stringify(both.map((r) => r.body.error)));
});

test("theft needs no garage and goes to senior review", async () => {
  assert.equal((await file("theft", [], "theft-bad", "G-01")).status, 400);
  const res = await file("theft", ["RC", "DRIVING_LICENCE", "FIR"], "theft-1", undefined, "2026-11-01");
  assert.equal(res.body.status, "DOCS_PENDING", JSON.stringify(res.body));
  assert.deepEqual(res.body.documents.missing, ["BOTH_KEYS"]);
  const keys = (await up(cust, "BOTH_KEYS", { claim_id: res.body.claim_id })).body.file_id;
  const done = await call("POST", `/v2/claims/${res.body.claim_id}/documents`, cust, { file_ids: [keys] });
  assert.equal(done.body.status, "SENIOR_REVIEW", JSON.stringify(done.body));
  assert.equal(done.body.garage, null);
  const { rows } = await query("select idv_inr from policies where policy_no = 'MP-1006'");
  assert.equal(done.body.estimated_payable_inr, rows[0].idv_inr - 1000);
});

/** A scripted model: proves the tool guards without calling the gateway. */
const scripted = (calls) => {
  let i = 0;
  return async () => ({
    message: i < calls.length
      ? { role: "assistant", content: null, tool_calls: [{ id: `c${i}`, type: "function", function: { name: calls[i][0], arguments: JSON.stringify(calls[i++][1]) } }] }
      : { role: "assistant", content: "Done." },
    usage: {},
  });
};

test("AI agents stay inside their guards (scripted model)", async () => {
  const draft = await runIntakeAgent({
    policyNo: "MP-1006",
    messages: [{ role: "user", content: "My car was stolen" }],
    client: scripted([["update_draft", { claim_type: "theft", incident_date: "2026-12-02", description: "Stolen", garage_id: "G-01", declarations }]]),
  });
  assert.equal(draft.draft.garage_id, null);
  assert.ok(draft.draft_token, JSON.stringify(draft));
  const tampered = await call("POST", "/v2/claims/intake", cust, {
    claim_type: "theft", incident_date: "2026-12-02", description: "Edited", declarations,
    draft_token: draft.draft_token, confirmed: true,
  });
  assert.equal(tampered.status, 400);

  const filed = await file("glass", ["RC", "PHOTOS"], "glass-1", "G-01", "2026-10-01");
  const review = await runReviewV2({
    claimId: filed.body.claim_id,
    client: scripted([["submit_recommendation", { decision: "APPROVE", approve_amount_inr: 5000, rationale: "r", evidence: ["e"], clause_refs: ["R7"], customer_message: "m" }]]),
  });
  assert.equal(review.recommendation, null);
});
