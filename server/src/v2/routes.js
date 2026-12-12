import { Router } from "express";
import multer from "multer";
import { query } from "../db.js";
import { CLAIM_TYPES, STATUSES, PART_TYPES, DOC_LABELS, FLAG_MEANINGS } from "../lib/constants.js";
import { listClaims, listGarages, getClaim } from "../repo/claims.js";
import { ApiError, bad, notFound } from "./errors.js";
import { login, logout, requireRole, assertOwnsClaim } from "./auth.js";
import { saveUpload, readUpload, deleteUpload, publicFile, MAX_BYTES, MAX_FILES, MIME_TYPES } from "./files.js";
import * as service from "./service.js";
import { claimView, summary, assignmentView, assessmentsFor } from "./views.js";
import { addAiRoutes, verifyDraftToken } from "./ai.js";

const ASSESSMENT_STATES = ["NOT_REQUIRED", "NOT_REQUESTED", "REQUESTED", "IN_PROGRESS", "DECLINED", "SUBMITTED", "REVISION_REQUESTED", "ACCEPTED"];
export const v2Router = Router();

// Express 4 ignores rejected promises; forward them so errors answer the request.
const safe = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
for (const method of ["get", "post", "delete"]) {
  const register = v2Router[method].bind(v2Router);
  v2Router[method] = (path, ...handlers) => register(path, ...handlers.map(safe));
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1, fields: 5 } });
const customer = requireRole("customer");
const officer = requireRole("officer");
const garage = requireRole("garage");

/** Legacy routes predate authentication, so they must not expose V2 claims. */
async function legacyGuard(req, res, next) {
  const id =
    /^\/(?:ops\/)?claims\/([^/]+)/.exec(req.path)?.[1] ??
    (req.method === "POST" && ["/claims", "/ai/review"].includes(req.path) ? req.body?.claim_id : null);
  if (typeof id !== "string") return next();
  const claim = await getClaim(decodeURIComponent(id).trim());
  if (claim?.intake_version === 2) return res.status(404).json({ error: `Unknown claim "${claim.claim_id}"` });
  next();
}

export const guardLegacy = safe(legacyGuard);

v2Router.post("/auth/login", async (req, res) => res.json(await login(req.body)));
v2Router.get("/auth/me", requireRole(), (req, res) => res.json({ role: req.user.role, subject_id: req.user.id, expires_at: req.user.expires_at }));
v2Router.post("/auth/logout", requireRole(), async (req, res) => {
  await logout(req.user);
  res.json({ ok: true });
});

v2Router.get("/meta", (req, res) =>
  res.json({
    claim_types: CLAIM_TYPES,
    statuses: [...STATUSES, "GARAGE_ASSESSMENT_PENDING"],
    assessment_states: ASSESSMENT_STATES,
    part_types: PART_TYPES,
    document_labels: DOC_LABELS,
    flag_meanings: FLAG_MEANINGS,
    required_documents: Object.fromEntries(CLAIM_TYPES.map((t) => [t, service.customerDocuments(t)])),
    garage_required: Object.fromEntries(CLAIM_TYPES.map((t) => [t, service.needsGarage(t)])),
    upload: { max_bytes: MAX_BYTES, max_files_per_claim: MAX_FILES, mime_types: MIME_TYPES },
  })
);
v2Router.get("/garages", async (req, res) => res.json({ garages: await listGarages() }));

// ---------------------------------------------------------------- files
v2Router.post("/uploads", requireRole("customer", "garage"), upload.single("file"), async (req, res) =>
  res.status(201).json(await saveUpload(req.user, req.file, req.body))
);
v2Router.get("/files/:fileId", requireRole(), async (req, res) => {
  const { meta, bytes } = await readUpload(req.user, req.params.fileId);
  res.set({
    "Content-Type": meta.mime_type,
    "Content-Disposition": `inline; filename="${meta.filename.replace(/"/g, "")}"`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
    "Cache-Control": "private, no-store",
  });
  res.send(bytes);
});
v2Router.delete("/files/:fileId", requireRole("customer", "garage"), async (req, res) => {
  await deleteUpload(req.user, req.params.fileId);
  res.json({ ok: true });
});

// ---------------------------------------------------------------- customer
v2Router.post("/claims/intake", customer, async (req, res) => {
  const draftKey = req.body?.draft_token ? verifyDraftToken(req.user.id, req.body) : undefined;
  const { claimId, replayed } = await service.intake(req.user, req.body ?? {}, draftKey);
  res.status(replayed ? 200 : 201).json(await claimView(claimId, "customer"));
});
v2Router.get("/claims", customer, async (req, res) => {
  const rows = await listClaims({ policy_no: req.user.id });
  res.json({ claims: rows.filter((c) => c.intake_version === 2).map(summary) });
});
v2Router.get("/claims/:id", customer, async (req, res) => {
  assertOwnsClaim(req.user, await getClaim(req.params.id));
  res.json(await claimView(req.params.id, "customer"));
});
v2Router.post("/claims/:id/documents", customer, async (req, res) => {
  await service.addDocuments(req.user, req.params.id, req.body?.file_ids);
  res.json(await claimView(req.params.id, "customer"));
});
v2Router.post("/claims/:id/document-requests/:requestId/response", customer, async (req, res) => {
  await service.respondToRequest(req.user, req.params.id, req.params.requestId, req.body);
  res.json(await claimView(req.params.id, "customer"));
});
v2Router.post("/claims/:id/ncb-decision", customer, async (req, res) => {
  await service.ncbAnswer(req.user, req.params.id, req.body?.confirm);
  res.json(await claimView(req.params.id, "customer"));
});
v2Router.get("/notifications", customer, async (req, res) => {
  const { rows } = await query(
    `select n.id, n.claim_id, n.template, n.message, n.created_at from notifications n
     join claims c on c.claim_id = n.claim_id
     where c.policy_no = $1 and c.intake_version = 2 and n.recipient = 'CUSTOMER' order by n.id desc limit 100`,
    [req.user.id]
  );
  res.json({ notifications: rows });
});

// ---------------------------------------------------------------- officer
v2Router.get("/ops/claims", officer, async (req, res) => {
  const rows = await listClaims({ status: req.query.status });
  const { rows: pending } = await query("select claim_id, status from document_requests where status <> 'ACCEPTED'");
  const requestStatus = new Map(pending.map((p) => [p.claim_id, p.status]));
  res.json({
    claims: rows
      .filter((c) => !req.query.assessment_state || c.assessment_state === req.query.assessment_state)
      .map((c) => ({
        ...summary(c), document_request_status: requestStatus.get(c.claim_id) ?? null, policy_no: c.policy_no, holder_first_name: c.holder_first_name, vehicle_reg_no: c.vehicle_reg_no,
        flags: c.flags, intake_version: c.intake_version,
        garage: c.garage_id ? { garage_id: c.garage_id, name: c.garage_name, network: c.garage_network } : null,
      })),
  });
});
v2Router.get("/ops/claims/:id", officer, async (req, res) => res.json(await claimView(req.params.id, "officer")));
const action = (path, fn) =>
  v2Router.post(path, officer, async (req, res) => {
    await fn(req.params, req.body ?? {});
    res.json(await claimView(req.params.id, "officer"));
  });
action("/ops/claims/:id/assignments", (p, b) => service.assignGarage(p.id, b));
action("/ops/claims/:id/assessment/accept", (p, b) => service.acceptAssessment(p.id, b));
action("/ops/claims/:id/assessment/revision", (p, b) => service.requestRevision(p.id, b));
action("/ops/claims/:id/document-requests", (p, b) => service.requestDocuments(p.id, b));
action("/ops/claims/:id/document-requests/:requestId/review", (p, b) => service.reviewDocuments(p.id, p.requestId, b));
action("/ops/claims/:id/decision", (p, b) => service.decide(p.id, b));
action("/ops/claims/:id/notes", (p, b) => service.addNote(p.id, b));

// ---------------------------------------------------------------- garage
const ownAssignment = async (req) => {
  const { rows } = await query("select * from garage_assignments where assignment_id = $1 and garage_id = $2", [req.params.id, req.user.id]);
  if (!rows[0]) throw notFound("Assignment not found");
  return rows[0];
};
v2Router.get("/garage/assignments", garage, async (req, res) => {
  const { rows } = await query(
    "select * from garage_assignments where garage_id = $1 and ($2::text is null or status = $2) order by due_date nulls last, created_at",
    [req.user.id, req.query.status ?? null]
  );
  res.json({ assignments: rows.map(assignmentView) });
});
v2Router.get("/garage/assignments/:id", garage, async (req, res) => {
  const a = await ownAssignment(req);
  const open = !["DECLINED", "SUPERSEDED"].includes(a.status);
  const { rows } = await query(
    `select c.claim_type, c.incident_date, c.description, p.vehicle_make_model, p.vehicle_reg_no, p.first_registration_date
     from claims c join policies p on p.policy_no = c.policy_no where c.claim_id = $1`,
    [a.claim_id]
  );
  const c = rows[0];
  const files = open
    ? (await query(
        `select * from attachments where claim_id = $1 and submitted and uploader_role = 'customer'
         and doc_type in ('PHOTOS','DAMAGE_PHOTO','RC') order by created_at`,
        [a.claim_id]
      )).rows
    : [];
  res.json({
    ...assignmentView(a),
    vehicle: open ? { make_model: c.vehicle_make_model, reg_no: c.vehicle_reg_no, first_registration_date: c.first_registration_date } : null,
    incident: open ? { claim_type: c.claim_type, date: c.incident_date, description: c.description } : null,
    files: files.map(publicFile),
    assessments: await assessmentsFor("assignment_id = $1", [a.assignment_id]),
  });
});
v2Router.post("/garage/assignments/:id/accept", garage, async (req, res) => {
  await service.answerAssignment(req.user, req.params.id, true);
  res.json(assignmentView(await ownAssignment(req)));
});
v2Router.post("/garage/assignments/:id/decline", garage, async (req, res) => {
  await service.answerAssignment(req.user, req.params.id, false, req.body?.reason);
  res.json(assignmentView(await ownAssignment(req)));
});
v2Router.post("/garage/assignments/:id/assessments", garage, async (req, res) => {
  const { assessmentId, replayed } = await service.submitAssessment(req.user, req.params.id, req.body);
  const [view] = await assessmentsFor("assessment_id = $1", [assessmentId]);
  res.status(replayed ? 200 : 201).json(view);
});
v2Router.get("/garage/notifications", garage, async (req, res) => {
  const { rows } = await query(
    "select id, claim_id, template, message, created_at from notifications where garage_id = $1 and recipient = 'GARAGE' order by id desc limit 100",
    [req.user.id]
  );
  res.json({ notifications: rows });
});

addAiRoutes(v2Router, { customer, officer });

v2Router.use((req, res) => res.status(404).json({ error: `No route: ${req.method} ${req.originalUrl}`, code: "NOT_FOUND" }));
// eslint-disable-next-line no-unused-vars
v2Router.use((err, req, res, next) => {
  if (err instanceof multer.MulterError)
    err = err.code === "LIMIT_FILE_SIZE" ? new ApiError(413, "FILE_TOO_LARGE", `Files must be under ${Math.round(MAX_BYTES / 1048576)} MB`) : bad(err.message);
  if (err.code === "23505") err = new ApiError(409, "INVALID_STATE", "That was already done. Reload to see the latest.");
  const status = err.status ?? 500;
  const expected = err instanceof ApiError || status < 500;
  if (!expected) console.error(err);
  res.status(status).json({
    error: expected ? err.message : "Internal server error",
    code: err instanceof ApiError ? err.code : status < 500 ? "VALIDATION" : "INTERNAL",
  });
});
