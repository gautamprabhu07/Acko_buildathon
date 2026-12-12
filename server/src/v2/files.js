// Evidence storage: bytes on local disk under an opaque server-chosen id,
// metadata in PostgreSQL. Files are only served through an authorised route.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { query, runWriteTransaction } from "../db.js";
import { DOC_LABELS } from "../lib/constants.js";
import { ApiError, bad, notFound, invalidState } from "./errors.js";

export const MAX_BYTES = Number(process.env.UPLOAD_MAX_BYTES ?? 8 * 1024 * 1024);
export const MAX_FILES = Number(process.env.UPLOAD_MAX_FILES ?? 30);
export const MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];
const DOC_TYPES = [...Object.keys(DOC_LABELS), "DAMAGE_PHOTO", "ESTIMATE_ATTACHMENT", "OTHER"];

export const storageDir = () =>
  process.env.STORAGE_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "uploads");
const diskPath = (fileId) => path.join(storageDir(), fileId);

/** Decide the type from the file's own bytes; the client's claim is ignored. */
export function sniff(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "image/jpeg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (buf.toString("latin1", 0, 5) === "%PDF-") return "application/pdf";
  return null;
}

export const publicFile = (f) => ({
  file_id: f.file_id,
  claim_id: f.claim_id,
  doc_type: f.doc_type,
  filename: f.filename,
  mime_type: f.mime_type,
  size_bytes: f.size_bytes,
  uploader_role: f.uploader_role,
  verification_status: f.verification_status,
  created_at: f.created_at,
});

export async function saveUpload(user, file, { doc_type, claim_id, assignment_id } = {}) {
  if (!file?.buffer?.length) throw bad("file is required");
  if (!DOC_TYPES.includes(doc_type)) throw bad(`doc_type must be one of ${DOC_TYPES.join(", ")}`);
  const mime = sniff(file.buffer);
  if (!mime) throw new ApiError(415, "UNSUPPORTED_FILE", "Only JPEG, PNG, WEBP or PDF files are accepted");

  let claimId = claim_id || null;
  let policyNo = null;
  let assignmentId = null;
  if (user.role === "garage") {
    const { rows } = await query(
      "select * from garage_assignments where assignment_id = $1 and garage_id = $2",
      [String(assignment_id ?? ""), user.id]
    );
    if (!rows[0]) throw notFound("Assignment not found");
    if (!["ACCEPTED", "REVISION_REQUESTED"].includes(rows[0].status))
      throw invalidState("Accept the assignment before uploading to it");
    assignmentId = rows[0].assignment_id;
    claimId = rows[0].claim_id;
  } else if (user.role === "customer") {
    policyNo = user.id;
    if (claimId) {
      const { rows } = await query("select 1 from claims where claim_id = $1 and policy_no = $2 and intake_version = 2", [claimId, user.id]);
      if (!rows[0]) throw notFound("Claim not found");
    }
  } else throw new ApiError(403, "FORBIDDEN", "Officers don't upload evidence");

  const filename =
    path.basename(String(file.originalname ?? "file").replace(/\\/g, "/")).replace(/[^\w.\- ()]/g, "_").slice(-120) || "file";
  const fileId = randomUUID();
  await fs.mkdir(storageDir(), { recursive: true });
  await fs.writeFile(diskPath(fileId), file.buffer, { flag: "wx" });
  try {
    return await runWriteTransaction(async (client) => {
      const { rows: count } = await client.query(
        `select count(*)::int as n from attachments
         where case when $1::text is not null then claim_id = $1
                    else claim_id is null and uploader_role = $2 and uploader_id = $3 end`,
        [claimId, user.role, user.id]
      );
      if (count[0].n >= MAX_FILES) throw new ApiError(409, "UPLOAD_LIMIT", `No more than ${MAX_FILES} files`);
      const { rows } = await client.query(
        `insert into attachments (file_id, claim_id, policy_no, assignment_id, doc_type, uploader_role,
             uploader_id, filename, mime_type, size_bytes, sha256)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning *`,
        [fileId, claimId, policyNo, assignmentId, doc_type, user.role, user.id, filename, mime,
         file.buffer.length, createHash("sha256").update(file.buffer).digest("hex")]
      );
      return publicFile(rows[0]);
    });
  } catch (err) {
    await fs.rm(diskPath(fileId), { force: true });
    throw err;
  }
}

async function visibleFile(user, fileId) {
  const { rows } = await query(
    `select a.*, c.policy_no as claim_policy from attachments a
     left join claims c on c.claim_id = a.claim_id where a.file_id = $1`,
    [fileId]
  );
  const f = rows[0];
  if (!f) throw notFound("File not found");
  if (user.role === "officer") return f;
  if (user.role === "customer" && (f.claim_policy ?? f.policy_no) === user.id) return f;
  if (user.role === "garage") {
    // A garage loses access once its assignment is declined or superseded.
    const { rows: live } = await query(
      `select assignment_id from garage_assignments
       where claim_id = $1 and garage_id = $2 and status not in ('DECLINED','SUPERSEDED')`,
      [f.claim_id, user.id]
    );
    const own = f.uploader_role === "garage" && f.uploader_id === user.id;
    const shared = f.uploader_role === "customer" && ["PHOTOS", "DAMAGE_PHOTO", "RC"].includes(f.doc_type);
    if (live[0] && (own || shared)) return f;
  }
  throw notFound("File not found");
}

export async function readUpload(user, fileId) {
  const meta = await visibleFile(user, fileId);
  return { meta, bytes: await fs.readFile(diskPath(meta.file_id)) };
}

export async function deleteUpload(user, fileId) {
  const meta = await visibleFile(user, fileId);
  if (meta.uploader_role !== user.role || meta.uploader_id !== user.id) throw notFound("File not found");
  const { rowCount } = await runWriteTransaction((c) =>
    c.query("delete from attachments where file_id = $1 and not submitted", [fileId])
  );
  if (!rowCount) throw invalidState("Submitted evidence can't be deleted");
  await fs.rm(diskPath(fileId), { force: true });
}

/** Drop unsubmitted uploads older than a day, then any bytes with no metadata row. */
export async function cleanupUploads(maxAgeHours = 24) {
  await query("delete from attachments where not submitted and created_at < now() - make_interval(hours => $1)", [maxAgeHours]);
  let names;
  try {
    names = await fs.readdir(storageDir());
  } catch {
    return;
  }
  const { rows } = await query("select file_id from attachments");
  const known = new Set(rows.map((r) => r.file_id));
  for (const name of names) {
    if (known.has(name)) continue;
    const stat = await fs.stat(diskPath(name)).catch(() => null);
    // The age guard protects an upload whose row has not committed yet.
    if (stat?.isFile() && Date.now() - stat.mtimeMs >= Math.min(maxAgeHours * 3600e3, 60e3))
      await fs.rm(diskPath(name), { force: true });
  }
}

export const clearUploads = () => fs.rm(storageDir(), { recursive: true, force: true });
