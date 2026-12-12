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
  await resetToSeed();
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
const practiceExpected = JSON.parse(
  fs.readFileSync(path.join(DATA, "practice_expected.json"), "utf8")
).expected;

// The official answer key, not hard-coded values.
test("all 7 practice claims match practice_expected.json", async () => {
  for (const exp of practiceExpected) {
    const pc = practiceClaims.find((c) => c.claim_id === exp.claim_id);
    await reset();
    const { status, body } = await post("/api/claims", pc);
    assert.equal(status, 201, exp.claim_id);
    const diffs = [];
    if (body.status !== exp.status) diffs.push(`status ${body.status} ≠ ${exp.status}`);
    if (Math.abs((body.estimated_payable_inr ?? -1) - exp.estimated_payable_inr) > 1)
      diffs.push(`payable ${body.estimated_payable_inr} ≠ ${exp.estimated_payable_inr}`);
    if (sorted(body.flags).join() !== sorted(exp.flags).join()) diffs.push("flags differ");
    if (sorted(body.missing_documents).join() !== sorted(exp.missing_documents).join())
      diffs.push("missing_documents differ");
    if (body.notifications.join() !== exp.notifications.join()) diffs.push("notifications differ");
    assert.deepEqual(diffs, [], `${exp.claim_id}: ${diffs.join("; ")}`);
  }
});

const sorted = (a = []) => [...a].sort();

const OK_DECL = {
  driver_had_valid_licence: true,
  alcohol_involved: false,
  commercial_use: false,
  cause: "collision",
};
const ACCIDENT_DOCS = ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"];
const claim = (over = {}) => ({
  declarations: { ...OK_DECL },
  documents_submitted: ACCIDENT_DOCS,
  estimate: [],
  ...over,
});

test("R1: incident outside the policy period", async () => {
  await reset();
  // MP-1005 ended 2026-11-27
  const r = await post("/api/claims", claim({
    claim_id: "TC-R1A",
    policy_no: "MP-1005",
    claim_type: "accident",
    incident_date: "2026-11-28",
    reported_at: "2026-11-29T10:00:00",
    garage_id: "G-06",
    estimate: [{ item: "bumper", part_type: "plastic", amount_inr: 5000 }],
  }));
  assert.equal(r.body.status, "REJECT_RECOMMENDED");
  assert.equal(r.body.estimated_payable_inr, 0);
  assert.ok(r.body.flags.includes("POLICY_INACTIVE"));
  assert.ok(!r.body.flags.includes("EARLY_CLAIM")); // incident predating start never gets EARLY_CLAIM
  assert.deepEqual(r.body.notifications, ["ACK"]); // rejections are never auto-messaged

  // incident before start_date: same R1 outcome
  await reset();
  const before = await post("/api/claims", claim({
    claim_id: "TC-R1B",
    policy_no: "MP-1007",
    claim_type: "accident",
    incident_date: "2026-11-20", // policy starts 2026-11-30
    reported_at: "2026-12-01T10:00:00",
    garage_id: "G-07",
    estimate: [{ item: "bumper", part_type: "plastic", amount_inr: 5000 }],
  }));
  assert.equal(before.body.status, "REJECT_RECOMMENDED");
  assert.ok(before.body.flags.includes("POLICY_INACTIVE"));
  assert.ok(!before.body.flags.includes("EARLY_CLAIM"));
});

test("R2: every exclusion variant", async () => {
  await reset();
  const variants = [
    { driver_had_valid_licence: false },
    { alcohol_involved: true },
    { commercial_use: true },
    { cause: "mechanical_breakdown" },
    { cause: "electrical_breakdown" },
    { cause: "wear_and_tear" },
  ];
  for (const [i, decl] of variants.entries()) {
    const r = await post("/api/claims", claim({
      claim_id: `TC-EX${i}`,
      policy_no: "MP-1004",
      claim_type: "accident",
      incident_date: "2026-12-10",
      reported_at: "2026-12-10T09:00:00",
      garage_id: "G-05",
      declarations: { ...OK_DECL, ...decl },
      estimate: [{ item: "bumper", part_type: "plastic", amount_inr: 5000 }],
    }));
    assert.equal(r.body.status, "REJECT_RECOMMENDED", decl);
    assert.equal(r.body.estimated_payable_inr, 0, decl);
    assert.ok(r.body.flags.includes("EXCLUSION"), decl);
    assert.deepEqual(r.body.notifications, ["ACK"], decl);
  }
});

test("EARLY_CLAIM boundary: 14 days → manual review, 15 days → fast track", async () => {
  await reset();
  // MP-1007 starts 2026-11-30, zero-dep, NCB 0 → R6 can't fire
  const early = await post("/api/claims", claim({
    policy_no: "MP-1007",
    claim_id: "TC-EA1",
    claim_type: "accident",
    incident_date: "2026-12-14", // 14 days after start
    reported_at: "2026-12-14T10:00:00",
    garage_id: "G-07",
    estimate: [{ item: "lamp", part_type: "plastic", amount_inr: 3000 }],
  }));
  assert.equal(early.body.status, "MANUAL_REVIEW");
  assert.ok(early.body.flags.includes("EARLY_CLAIM"));

  // 18 days after start (≥ 15) and 4 days after TC-EA1 (outside the duplicate window)
  const notEarly = await post("/api/claims", claim({
    policy_no: "MP-1007",
    claim_id: "TC-EA2",
    claim_type: "accident",
    incident_date: "2026-12-18",
    reported_at: "2026-12-18T10:00:00",
    garage_id: "G-07",
    estimate: [{ item: "lamp", part_type: "plastic", amount_inr: 3000 }],
  }));
  assert.equal(notEarly.body.status, "FAST_TRACK_APPROVED");
  assert.deepEqual(notEarly.body.flags, []);
});

test("DUPLICATE_SUSPECTED: within 3 days of a live claim, not of rejected/closed ones", async () => {
  await reset();
  // CL-0116 (MP-1006, theft, SENIOR_REVIEW) has incident date 2026-11-10
  const dup = await post("/api/claims", claim({
    claim_id: "TC-DUP1",
    policy_no: "MP-1006",
    claim_type: "accident",
    incident_date: "2026-11-12",
    reported_at: "2026-11-12T10:00:00",
    garage_id: "G-01",
    estimate: [{ item: "mirror", part_type: "plastic", amount_inr: 2000 }],
  }));
  assert.equal(dup.body.status, "MANUAL_REVIEW");
  assert.ok(dup.body.flags.includes("DUPLICATE_SUSPECTED"));

  // CL-0105 (MP-1012) is REJECTED with incident 2026-10-20 → not a duplicate
  const noDup = await post("/api/claims", claim({
    claim_id: "TC-DUP2",
    policy_no: "MP-1012",
    claim_type: "accident",
    incident_date: "2026-10-22",
    reported_at: "2026-10-22T10:00:00",
    garage_id: "G-11",
    estimate: [{ item: "mirror", part_type: "plastic", amount_inr: 2000 }],
  }));
  assert.ok(!noDup.body.flags.includes("DUPLICATE_SUSPECTED"), JSON.stringify(noDup.body.flags));
});

test("R4: total-loss candidate and high value → senior review", async () => {
  await reset();
  // MP-1004 IDV 780000; gross 600000 > 75% → total loss; payout also > 1L
  const r = await post("/api/claims", claim({
    claim_id: "TC-TL1",
    policy_no: "MP-1004",
    claim_type: "accident",
    incident_date: "2026-12-10",
    reported_at: "2026-12-10T09:00:00",
    garage_id: "G-05",
    estimate: [{ item: "chassis", part_type: "metal", amount_inr: 600000 }],
  }));
  assert.equal(r.body.status, "SENIOR_REVIEW");
  assert.ok(r.body.flags.includes("TOTAL_LOSS_CANDIDATE"));
  assert.ok(r.body.flags.includes("HIGH_VALUE"));
  assert.ok(r.body.estimated_payable_inr > 100000);
});

test("ZERO_DEP_EXHAUSTED: MP-1008 has 2 approved claims this year → normal depreciation", async () => {
  await reset();
  const r = await post("/api/claims", claim({
    claim_id: "TC-ZD1",
    policy_no: "MP-1008",
    claim_type: "accident",
    incident_date: "2026-12-01",
    reported_at: "2026-12-01T09:00:00",
    garage_id: "G-08",
    estimate: [
      { item: "bumper", part_type: "plastic", amount_inr: 10000 },
      { item: "paint", part_type: "paint", amount_inr: 4000 },
      { item: "labour", part_type: "labour", amount_inr: 2000 },
    ],
  }));
  // 5000 + 3000 + 2000 − 1000 = 9000 with normal depreciation
  assert.equal(r.body.estimated_payable_inr, 9000);
  assert.ok(r.body.flags.includes("ZERO_DEP_EXHAUSTED"));
  assert.equal(r.body.status, "FAST_TRACK_APPROVED"); // flag alone doesn't force review
  const stored = (await query("select * from claims where claim_id='TC-ZD1'")).rows[0];
  assert.equal(stored.approved_amount_inr, 9000, "fast-track approval records the amount");
});

test("zero-dep still applies after 1 approved claim (MP-1010, CL-0111 is only docs-pending)", async () => {
  await reset();
  const zdClaim = (id, date) =>
    post("/api/claims", claim({
      claim_id: id,
      policy_no: "MP-1010", // zero-dep, no approved claims this year
      claim_type: "accident",
      incident_date: date,
      reported_at: `${date}T09:00:00`,
      garage_id: "G-01",
      estimate: [
        { item: "bumper", part_type: "plastic", amount_inr: 10000 },
        { item: "labour", part_type: "labour", amount_inr: 2000 },
      ],
    }));

  const first = await zdClaim("TC-ZD2", "2026-12-10");
  assert.equal(first.body.estimated_payable_inr, 11000); // no depreciation, minus deductible
  assert.equal(first.body.status, "FAST_TRACK_APPROVED"); // now 1 approved claim this year
  assert.deepEqual(first.body.flags, []);

  // Second claim while 1 approved claim exists: still under the 2-claim limit (M-5)
  const second = await zdClaim("TC-ZD3", "2026-12-20");
  assert.equal(second.body.estimated_payable_inr, 11000);
  assert.ok(!second.body.flags.includes("ZERO_DEP_EXHAUSTED"));
});

test("R7 boundary: exactly ₹25,000 fast-tracks; ₹25,001 doesn't. Non-network never fast-tracks", async () => {
  await reset();
  // MP-1012: no zero-dep, NCB 0 → R6 can't fire. Glass has 0% depreciation, so the
  // gross amount minus ₹1,000 is the payout. Each claim gets its own incident date
  // so they don't look like duplicates of each other.
  const glassClaim = (id, date, garageId, glass) =>
    post("/api/claims", claim({
      claim_id: id,
      policy_no: "MP-1012",
      claim_type: "glass",
      incident_date: date,
      reported_at: `${date}T09:00:00`,
      garage_id: garageId,
      documents_submitted: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
      estimate: [{ item: "windshield", part_type: "glass", amount_inr: glass }],
    }));

  const exact = await glassClaim("TC-R7A", "2026-12-10", "G-11", 26000); // 26000 − 1000 = 25000
  assert.equal(exact.body.estimated_payable_inr, 25000);
  assert.equal(exact.body.status, "FAST_TRACK_APPROVED");
  assert.deepEqual(exact.body.notifications, ["ACK", "APPROVED"]);

  const over = await glassClaim("TC-R7B", "2026-11-15", "G-11", 26001); // 25001
  assert.equal(over.body.estimated_payable_inr, 25001);
  assert.equal(over.body.status, "MANUAL_REVIEW"); // R8
  assert.deepEqual(over.body.notifications, ["ACK"]);

  const offNetwork = await glassClaim("TC-R7C", "2026-10-20", "G-02", 26000);
  assert.equal(offNetwork.body.status, "MANUAL_REVIEW");
});

test("R6 boundary: payout == NCB at stake → no advisory; payout < NCB → advisory", async () => {
  await reset();
  // MP-1009: NCB 50% × 7500 = 3750. Glass 0% depreciation, network garage G-09.
  // TC-R6B gets its own incident date so it isn't a duplicate of TC-R6A.
  const equal = await post("/api/claims", claim({
    policy_no: "MP-1009",
    claim_id: "TC-R6A",
    claim_type: "glass",
    incident_date: "2026-12-10",
    reported_at: "2026-12-10T09:00:00",
    garage_id: "G-09",
    documents_submitted: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
    estimate: [{ item: "windshield", part_type: "glass", amount_inr: 4750 }], // 3750 = NCB
  }));
  assert.equal(equal.body.status, "FAST_TRACK_APPROVED");
  assert.deepEqual(equal.body.flags, []);

  const below = await post("/api/claims", claim({
    policy_no: "MP-1009",
    claim_id: "TC-R6B",
    claim_type: "glass",
    incident_date: "2026-11-25",
    reported_at: "2026-11-25T09:00:00",
    garage_id: "G-09",
    documents_submitted: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
    estimate: [{ item: "windshield", part_type: "glass", amount_inr: 4749 }], // 3749 < 3750
  }));
  assert.equal(below.body.status, "CUSTOMER_CONFIRMATION_PENDING");
  assert.deepEqual(below.body.flags, ["NCB_ADVISORY"]);
  assert.deepEqual(below.body.notifications, ["ACK", "NCB_ADVISORY"]);
});

test("flood claim with missing documents (R3 for flood's document set)", async () => {
  await reset();
  const r = await post("/api/claims", claim({
    claim_id: "TC-FL1",
    policy_no: "MP-1012",
    claim_type: "flood",
    incident_date: "2026-12-10",
    reported_at: "2026-12-10T09:00:00",
    garage_id: "G-11",
    documents_submitted: ["RC"],
    estimate: [{ item: "carpet", part_type: "plastic", amount_inr: 8000 }],
  }));
  assert.equal(r.body.status, "DOCS_PENDING");
  assert.deepEqual(sorted(r.body.missing_documents), ["PHOTOS", "REPAIR_ESTIMATE"]);
  assert.deepEqual(r.body.notifications, ["ACK", "DOCS_MISSING"]);
});

test("concurrent claims can't share the zero-dep benefit (3 filed in parallel)", async () => {
  await reset();
  // MP-1001: zero-dep, no approved claims this year. Three filings race; the
  // policy-row lock serializes them, so the third sees 2 approved claims.
  const make = (id, date) => claim({
    claim_id: id,
    policy_no: "MP-1001",
    claim_type: "accident",
    incident_date: date,
    reported_at: `${date}T10:00:00`,
    garage_id: "G-01",
    estimate: [
      { item: "bumper", part_type: "plastic", amount_inr: 10000 },
      { item: "labour", part_type: "labour", amount_inr: 2000 },
    ],
  });
  const results = await Promise.all([
    post("/api/claims", make("TC-CC1", "2026-09-01")),
    post("/api/claims", make("TC-CC2", "2026-09-20")),
    post("/api/claims", make("TC-CC3", "2026-10-10")),
  ]);
  const payouts = results.map((r) => r.body.estimated_payable_inr).sort((a, b) => a - b);
  // zero-dep: 12000 − 1000 = 11000 (first two); exhausted: 5000 + 2000 − 1000 = 6000
  assert.deepEqual(payouts, [6000, 11000, 11000]);
  const exhausted = results.find((r) => r.body.flags.includes("ZERO_DEP_EXHAUSTED"));
  assert.ok(exhausted, "exactly one claim sees the benefit exhausted");
  assert.equal(exhausted.body.estimated_payable_inr, 6000);
  for (const r of results) assert.equal(r.body.status, "FAST_TRACK_APPROVED");
});

test("customer completing documents re-triages the claim (R3 → R7)", async () => {
  await reset();
  const pc = practiceClaims.find((c) => c.claim_id === "PC-2"); // missing REPAIR_ESTIMATE
  const filed = await post("/api/claims", pc);
  assert.equal(filed.body.status, "DOCS_PENDING");

  const sub = await post("/api/claims/PC-2/documents", { documents: ["REPAIR_ESTIMATE"] });
  assert.deepEqual(sub.body.missing_documents, []);
  assert.equal(sub.body.status, "FAST_TRACK_APPROVED"); // ₹11,850 ≤ ₹25,000, G-11 network
  assert.deepEqual(sub.body.notifications, ["APPROVED"]);

  const customer = await get("/api/claims/PC-2");
  assert.equal(customer.body.status, "FAST_TRACK_APPROVED");
  assert.equal(customer.body.payout.estimated_payable_inr, 11850);
  assert.ok(customer.body.payout.breakdown, "customer sees the payout breakdown");
  assert.equal(customer.body.payout.breakdown.car_age_months, 14);

  const ops = await get("/api/ops/claims/PC-2");
  assert.equal(ops.body.triage.rule, "R7");
  assert.ok(ops.body.triage.reason.includes("fast track"));
  assert.equal(ops.body.payout.estimated_payable_inr, 11850);
});

test("customer confirming the NCB advisory continues the claim (R6 → R7)", async () => {
  await reset();
  const pc = practiceClaims.find((c) => c.claim_id === "PC-7");
  const filed = await post("/api/claims", pc);
  assert.equal(filed.body.status, "CUSTOMER_CONFIRMATION_PENDING");

  const decision = await post("/api/claims/PC-7/ncb-decision", { confirm: true });
  assert.equal(decision.body.status, "FAST_TRACK_APPROVED");
  assert.deepEqual(decision.body.notifications, ["APPROVED"]);

  const detail = await get("/api/ops/claims/PC-7");
  assert.ok(detail.body.history.some((h) => h.action === "NCB_DECISION"));
  assert.ok(detail.body.history.some((h) => h.action === "TRIAGE_DECISION" && h.from_status === "CUSTOMER_CONFIRMATION_PENDING"));
});

// ---------------------------------------------------------------- SLA job

const sla = (now) => post("/api/admin/run-sla", { now });
const actionSet = (actions) =>
  sorted(actions.map((a) => `${a.claim_id}:${a.action}`)).join("|");

test("SLA on the fresh seed at 2026-12-12T18:00:00 → the three expected actions", async () => {
  await reset();
  const { body } = await sla("2026-12-12T18:00:00");
  assert.equal(
    actionSet(body.actions),
    "CL-0111:REMINDER_SENT|CL-0113:AUTO_CLOSED|CL-0115:SLA_BREACH"
  );

  // State was written atomically per action
  const closed = await get("/api/ops/claims/CL-0113");
  assert.equal(closed.body.status, "AUTO_CLOSED");
  assert.ok(closed.body.history.some((h) => h.action === "AUTO_CLOSED"));
  assert.ok(closed.body.notifications.some((n) => n.template === "AUTO_CLOSED" && n.recipient === "CUSTOMER"));

  // S1 updates the reminder counters but never status_updated_at (B5)
  const reminded = (await query("select * from claims where claim_id='CL-0111'")).rows[0];
  assert.equal(reminded.reminders_sent, 2);
  assert.equal(reminded.last_reminder_at, "2026-12-12T18:00:00");
  assert.equal(reminded.status_updated_at, "2026-12-08T10:00:00", "S1 must not touch status_updated_at");
});

test("repeated SLA runs at the same moment send nothing new", async () => {
  await reset();
  await sla("2026-12-12T18:00:00");
  const again = await sla("2026-12-12T18:00:00");
  assert.deepEqual(again.body.actions, []);
});

test("S3 boundary: exactly 48 hours is not a breach", async () => {
  await reset();
  // CL-0116 SENIOR_REVIEW since 2026-12-11T12:00 → 48h exactly at 2026-12-13T12:00
  const { body } = await sla("2026-12-13T12:00:00");
  assert.ok(!body.actions.some((a) => a.claim_id === "CL-0116"), "48h exactly must not breach");
  // CL-0115 (57h) still breaches
  assert.ok(body.actions.some((a) => a.claim_id === "CL-0115" && a.action === "SLA_BREACH"));
});

test("SLA progression: reminders accumulate, breach fires once, auto-close waits for 15 days", async () => {
  await reset();
  await sla("2026-12-12T18:00:00");

  // 72h since the last reminder, exactly → reminder 2 for CL-0111; CL-0112 at 105h → reminder 2;
  // CL-0116 at 102h → breach; CL-0115 suppressed (same status period); CL-0114 at 14d8h → nothing yet
  const second = await sla("2026-12-15T18:00:00");
  assert.equal(
    actionSet(second.body.actions),
    "CL-0111:REMINDER_SENT|CL-0112:REMINDER_SENT|CL-0116:SLA_BREACH"
  );

  // CL-0114: 3 reminders, exactly 15 days since status_updated_at at 2026-12-16T10:00 → auto-close then
  const none = await sla("2026-12-16T09:00:00");
  assert.ok(!none.body.actions.some((a) => a.claim_id === "CL-0114"), "15 days not yet reached");

  const third = await sla("2026-12-16T10:00:00");
  assert.ok(
    third.body.actions.some((a) => a.claim_id === "CL-0114" && a.action === "AUTO_CLOSED"),
    "exactly 15 days auto-closes"
  );

  // Everything quiet afterwards: breaches are once per status period,
  // CL-0111 has 3 reminders but is only 8 days idle
  const quiet = await sla("2026-12-17T18:00:00");
  assert.equal(actionSet(quiet.body.actions), "");
});

test("run-sla without now uses the server clock and still answers the contract shape", async () => {
  await reset();
  const r = await post("/api/admin/run-sla", {});
  assert.ok(Array.isArray(r.body.actions));
  const bad = await post("/api/admin/run-sla", { now: "not-a-date" });
  assert.equal(bad.status, 400);
});

test("auto-closed claims are excluded from duplicate detection (B2)", async () => {
  await reset();
  await sla("2026-12-12T18:00:00"); // CL-0113 (MP-1009) auto-closes
  const r = await post("/api/claims", claim({
    claim_id: "TC-AD1",
    policy_no: "MP-1009",
    claim_type: "accident",
    incident_date: "2026-11-12", // within 3 days of CL-0113's 2026-11-10
    reported_at: "2026-11-12T10:00:00",
    garage_id: "G-09",
    estimate: [{ item: "mirror", part_type: "plastic", amount_inr: 2000 }],
  }));
  assert.ok(!r.body.flags.includes("DUPLICATE_SUSPECTED"), JSON.stringify(r.body.flags));
});

// Ops approval re-checks zero-dep at approval time (M-5), and concurrent
// approvals can't push more than two claims through the benefit.
test("ops approvals re-check zero-dep: the third approval loses the benefit, even under concurrency", async () => {
  await reset();
  // MP-1001: zero-dep, no approved claims this year. Three >₹25,000 claims →
  // R8 MANUAL_REVIEW at filing, all three estimated WITH zero-dep (₹31,000).
  const make = (id, date) => claim({
    claim_id: id,
    policy_no: "MP-1001",
    claim_type: "accident",
    incident_date: date,
    reported_at: `${date}T10:00:00`,
    garage_id: "G-01",
    estimate: [
      { item: "bumper", part_type: "plastic", amount_inr: 30000 },
      { item: "labour", part_type: "labour", amount_inr: 2000 },
    ],
  });
  const ids = ["TC-ZDA", "TC-ZDB", "TC-ZDC"];
  const dates = ["2026-09-05", "2026-10-05", "2026-11-05"];
  for (const [id, date] of ids.map((id, i) => [id, dates[i]])) {
    const r = await post("/api/claims", make(id, date));
    assert.equal(r.body.status, "MANUAL_REVIEW", id);
    assert.equal(r.body.estimated_payable_inr, 31000, `${id} estimated with zero-dep`);
    assert.ok(!r.body.flags.includes("ZERO_DEP_EXHAUSTED"), id);
  }

  // Approve the first two — both keep the benefit.
  const a = await post("/api/ops/claims/TC-ZDA/status", { status: "APPROVED" });
  assert.equal(a.body.to, "APPROVED");
  assert.ok(!a.body.payout_recomputed, "first approval keeps the zero-dep estimate");
  const b = await post("/api/ops/claims/TC-ZDB/status", { status: "APPROVED" });
  assert.ok(!b.body.payout_recomputed, "second approval keeps the zero-dep estimate");

  // The third approval must lose the benefit: 2 already approved this year.
  const c = await post("/api/ops/claims/TC-ZDC/status", { status: "APPROVED" });
  assert.ok(c.body.payout_recomputed, "third approval recomputes the payout");
  assert.equal(c.body.payout_recomputed.to_inr, 16000); // 15000 + 2000 − 1000
  const stored = (await query("select * from claims where claim_id='TC-ZDC'")).rows[0];
  assert.equal(stored.estimated_payable_inr, 16000);
  assert.equal(stored.approved_amount_inr, 16000, "approved amount follows the recomputed payout");
  assert.ok((stored.flags ?? []).includes("ZERO_DEP_EXHAUSTED"));
  assert.equal(stored.payout_breakdown.zero_dep_applied, false);
  const detail = await get("/api/ops/claims/TC-ZDC");
  assert.ok(detail.body.history.some((h) => h.action === "PAYOUT_RECOMPUTED"));

  // Concurrency: reset, re-file the three, approve the last two in parallel —
  // the policy-row lock must let exactly one of them keep the benefit.
  await reset();
  for (const [id, date] of ids.map((id, i) => [id, dates[i]])) {
    await post("/api/claims", make(id, date));
  }
  await post("/api/ops/claims/TC-ZDA/status", { status: "APPROVED" });
  const raced = await Promise.all([
    post("/api/ops/claims/TC-ZDB/status", { status: "APPROVED" }),
    post("/api/ops/claims/TC-ZDC/status", { status: "APPROVED" }),
  ]);
  const payouts = raced.map((r) => r.body.payout_recomputed ? r.body.payout_recomputed.to_inr : 31000);
  assert.deepEqual([...payouts].sort((x, y) => x - y), [16000, 31000],
    "exactly one of the two racing approvals keeps zero-dep");
  const exhausted = raced.find((r) => r.body.payout_recomputed);
  assert.equal(exhausted.body.payout_recomputed.reason.includes("M-5"), true);
});

test("an NCB-withdrawn claim cannot be approved without an explicit override", async () => {
  await reset();
  // MP-1009: NCB 50% × 7500 = 3750. Glass estimate 4749 → payout 3749 < 3750 → R6.
  const r = await post("/api/claims", claim({
    claim_id: "TC-NCBW",
    policy_no: "MP-1009",
    claim_type: "glass",
    incident_date: "2026-12-08",
    reported_at: "2026-12-08T09:00:00",
    garage_id: "G-09",
    documents_submitted: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
    estimate: [{ item: "windshield", part_type: "glass", amount_inr: 4749 }],
  }));
  assert.equal(r.body.status, "CUSTOMER_CONFIRMATION_PENDING");

  // Customer withdraws to keep the bonus.
  const wd = await post("/api/claims/TC-NCBW/ncb-decision", { confirm: false });
  assert.equal(wd.body.status, "CUSTOMER_CONFIRMATION_PENDING");

  // A routine approve is refused.
  const blocked = await post("/api/ops/claims/TC-NCBW/status", { status: "APPROVED" });
  assert.equal(blocked.status, 409);
  assert.ok(blocked.body.error.includes("withdrew"));

  // Claim unchanged by the refused attempt.
  const after = await get("/api/ops/claims/TC-NCBW");
  assert.equal(after.body.status, "CUSTOMER_CONFIRMATION_PENDING");

  // Explicit override works and is audited.
  const ok = await post("/api/ops/claims/TC-NCBW/status", {
    status: "APPROVED",
    override_withdrawal: true,
    note: "Customer called; confirmed they want the claim to proceed.",
  });
  assert.equal(ok.body.to, "APPROVED");
  const detail = await get("/api/ops/claims/TC-NCBW");
  const change = detail.body.history.find(
    (h) => h.action === "STATUS_CHANGED" && h.to_status === "APPROVED"
  );
  assert.equal(change.details.ncb_withdrawal_overridden, true);
  assert.equal(change.details.confirm, undefined); // the withdrawal itself isn't in this row
});
