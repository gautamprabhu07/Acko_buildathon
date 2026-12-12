// Demo authentication boundary: server-issued, server-verified sessions.
// Not production identity; it exists so roles and ownership are enforced here
// rather than trusted from the client.
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { query } from "../db.js";
import { ApiError, notFound, text } from "./errors.js";

export function secret() {
  const s = process.env.DEMO_SECRET;
  if (!s || s.length < 16) throw new ApiError(503, "UNAUTHENTICATED", "DEMO_SECRET is not set on the server");
  return s;
}

export const passcodeFor = (subject) =>
  createHmac("sha256", secret()).update(`passcode:${subject}`).digest("hex").slice(0, 8);

const sha = (v) => createHash("sha256").update(v).digest("hex");
const same = (a, b) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const normal = (v) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const rejected = () => new ApiError(401, "UNAUTHENTICATED", "Those sign-in details don't match");

export async function login(body = {}) {
  let subject;
  let name;
  if (body.role === "customer") {
    const { rows } = await query("select * from policies where policy_no = $1", [text(body.policy_no, "policy_no", 40)]);
    if (!rows[0] || normal(rows[0].vehicle_reg_no) !== normal(body.reg_no)) throw rejected();
    subject = rows[0].policy_no;
    name = rows[0].holder_first_name;
  } else if (body.role === "officer") {
    if (!same(String(body.passcode ?? ""), passcodeFor("officer"))) throw rejected();
    subject = "officer";
    name = "Claims officer";
  } else if (body.role === "garage") {
    const { rows } = await query("select * from garages where garage_id = $1", [text(body.garage_id, "garage_id", 20)]);
    if (!rows[0] || !same(String(body.passcode ?? ""), passcodeFor(rows[0].garage_id))) throw rejected();
    subject = rows[0].garage_id;
    name = rows[0].name;
  } else throw rejected();

  const token = randomBytes(32).toString("base64url");
  const { rows } = await query(
    `insert into sessions (token_hash, role, subject_id, expires_at)
     values ($1,$2,$3, now() + interval '12 hours') returning expires_at`,
    [sha(token), body.role, subject]
  );
  return { token, role: body.role, subject_id: subject, display_name: name, expires_at: rows[0].expires_at };
}

/** Express middleware: require a live session, optionally of one role. */
export const requireRole = (...roles) => async (req, res, next) => {
  const token = /^Bearer (.+)$/.exec(req.get("authorization") ?? "")?.[1];
  const { rows } = token
    ? await query("select role, subject_id, expires_at from sessions where token_hash = $1 and expires_at > now()", [sha(token)])
    : { rows: [] };
  if (!rows[0]) return next(new ApiError(401, "UNAUTHENTICATED", "Please sign in"));
  if (roles.length && !roles.includes(rows[0].role))
    return next(new ApiError(403, "FORBIDDEN", "Your role can't do this"));
  req.user = { role: rows[0].role, id: rows[0].subject_id, expires_at: rows[0].expires_at, tokenHash: sha(token) };
  next();
};

export const logout = (user) => query("delete from sessions where token_hash = $1", [user.tokenHash]);

export function assertOwnsClaim(user, claim) {
  if (!claim || (user.role === "customer" && claim.policy_no !== user.id)) throw notFound("Claim not found");
}
