// Level 3 API — POST /api/ai/filing (3A) and POST /api/ai/review (3B).
//
// Contracts (fixed, agreed with the PO):
//   POST /api/ai/filing  {messages, draft?}          → {message, draft, missing_fields, ready_to_submit, tool_calls}
//   POST /api/ai/review  {claim_id, messages?}      → {message, recommendation, tool_calls}
//
// `messages` is the conversation so far: [{role: 'user'|'assistant', content}].
// Everything an agent did is in `tool_calls` — every call, its arguments, and
// whether it succeeded — so the UI (and any judge) can see the agent act.
// The LLM key stays server-side; requests never carry credentials.

import { Router } from "express";
import { runFilingAgent } from "./filing-agent.js";
import { runReviewAgent, REVIEW_STATUSES } from "./review-agent.js";
import { getClaim } from "../repo/claims.js";
import { ModelError } from "./model-client.js";

export const aiRouter = Router();

const MAX_MESSAGES = 20;
const MAX_CONTENT_CHARS = 4000;

/** Conversation sanity: roles and shapes only — content is untrusted data. */
function sanitizeMessages(raw) {
  if (!Array.isArray(raw)) return { error: "messages must be an array of {role, content}" };
  const out = [];
  for (const m of raw.slice(-MAX_MESSAGES)) {
    if (!m || typeof m !== "object" || (m.role !== "user" && m.role !== "assistant"))
      return { error: "each message needs role 'user' or 'assistant'" };
    if (typeof m.content !== "string" || !m.content.trim())
      return { error: "each message needs non-empty string content" };
    out.push({ role: m.role, content: m.content.slice(0, MAX_CONTENT_CHARS) });
  }
  if (!out.length || out[out.length - 1].role !== "user")
    return { error: "the last message must be from the user" };
  return { messages: out };
}

function fail(res, err, toolCalls) {
  if (err instanceof ModelError) {
    const body = {
      error: err.message,
      error_kind: err.kind,
      ...(toolCalls?.length ? { tool_calls: toolCalls } : {}),
    };
    const status = err.kind === "auth" || err.kind === "unreachable" ? 503 : 502;
    return res.status(status).json(body);
  }
  throw err;
}

// ------------------------------------------------------------- 3A filing

aiRouter.post("/filing", async (req, res) => {
  const sanitized = sanitizeMessages(req.body?.messages);
  if (sanitized.error) return res.status(400).json({ error: sanitized.error });
  const { messages } = sanitized;

  const draftIn = req.body?.draft;
  if (draftIn !== undefined && (typeof draftIn !== "object" || draftIn === null || Array.isArray(draftIn)))
    return res.status(400).json({ error: "draft must be an object (the draft from the previous turn)" });

  try {
    const result = await runFilingAgent({ messages, draft: draftIn });
    return res.json({
      message: result.message,
      draft: result.draft,
      missing_fields: result.missing_fields,
      ready_to_submit: result.ready_to_submit,
      tool_calls: result.tool_calls,
    });
  } catch (err) {
    return fail(res, err);
  }
});

// ------------------------------------------------------------- 3B review

aiRouter.post("/review", async (req, res) => {
  const claimId = req.body?.claim_id;
  if (typeof claimId !== "string" || !claimId.trim())
    return res.status(400).json({ error: "claim_id is required" });

  if (req.body?.messages !== undefined) {
    const sanitized = sanitizeMessages(req.body.messages);
    if (sanitized.error) return res.status(400).json({ error: sanitized.error });
    req.body.messages = sanitized.messages;
  }

  const claim = await getClaim(claimId.trim());
  if (!claim) return res.status(404).json({ error: `Unknown claim "${claimId}"` });
  if (!REVIEW_STATUSES.includes(claim.status))
    return res.status(409).json({
      error: `Claim ${claim.claim_id} is ${claim.status}. The review copilot only investigates ${REVIEW_STATUSES.join(" and ")} claims.`,
    });

  try {
    const result = await runReviewAgent({ claimId: claim.claim_id, messages: req.body?.messages ?? [] });
    return res.json({
      message: result.message,
      recommendation: result.recommendation, // null if the agent didn't commit to one — say so, don't fake it
      tool_calls: result.tool_calls,
    });
  } catch (err) {
    return fail(res, err);
  }
});

// ------------------------------------------------------------ health/meta

// Lets the frontends (and ops) see whether the AI is configured, without
// exposing any credential.
aiRouter.get("/status", (_req, res) => {
  const configured = Boolean(process.env.AI_API_KEY ?? process.env.API_KEY);
  res.json({
    ok: configured,
    model: process.env.AI_MODEL ?? "vultr/glm-5.3-flash",
    ...(configured ? {} : { error: "API_KEY is not set on the server" }),
  });
});
