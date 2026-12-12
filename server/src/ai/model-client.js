// Minimal OpenAI-compatible client for the ACKO LLM gateway (Level 3).
//
// Deliberately dependency-free: fetch + JSON. No agent framework. The key
// never leaves the server (read from the environment, never from a request).
//
// Controls baked in:
// - retries: transient failures (429 / 5xx / network) retried twice with backoff
// - token usage: per-call max_tokens cap, cumulative accounting via getUsage()
// - timeouts: every request has a hard abort

const GATEWAY_URL =
  process.env.AI_GATEWAY_URL ?? "https://lpu-hack.ackodev.com/openai/v1/chat/completions";

// glm-5.3-flash: cheap, and its native tool-calling was verified against the
// gateway before this client was written. Override with AI_MODEL if needed.
const DEFAULT_MODEL = process.env.AI_MODEL ?? "vultr/glm-5.3-flash";
const DEFAULT_MAX_TOKENS = Number(process.env.AI_MAX_TOKENS ?? 3000);
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const RETRY_DELAYS_MS = [600, 1800];
const REQUEST_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS ?? 60000);

export class ModelError extends Error {
  constructor(message, kind, status) {
    super(message);
    this.name = "ModelError";
    this.kind = kind; // 'auth' | 'unreachable' | 'rate_limit' | 'bad_response' | 'budget'
    this.status = status;
  }
}

let usage = { requests: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };

export function getUsage() {
  return { ...usage };
}

function apiKey() {
  const key = process.env.AI_API_KEY ?? process.env.API_KEY;
  if (!key) throw new ModelError("AI is not configured: API_KEY is not set", "auth", 503);
  return key;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One chat-completion round trip, with retries and usage accounting.
 * @param {object} args { messages, tools?, maxTokens?, model?, fetchImpl? }
 * @returns {{ message: object, usage: object }}
 */
export async function chat({ messages, tools, maxTokens, model, fetchImpl }) {
  const key = apiKey();
  const doFetch = fetchImpl ?? fetch;
  const body = {
    model: model ?? DEFAULT_MODEL,
    messages,
    max_tokens: Math.min(maxTokens ?? DEFAULT_MAX_TOKENS, DEFAULT_MAX_TOKENS),
  };
  if (tools?.length) body.tools = tools;

  let lastError = null;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    let response;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
      try {
        response = await doFetch(GATEWAY_URL, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      lastError = new ModelError(`AI gateway unreachable: ${err.message}`, "unreachable", 503);
      if (attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw lastError;
    }

    if (response.status === 401 || response.status === 403) {
      throw new ModelError("AI gateway rejected the API key", "auth", 503);
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      lastError = new ModelError(`AI gateway returned a non-JSON body (HTTP ${response.status})`, "bad_response", 502);
      if (RETRYABLE_STATUS.has(response.status) && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw lastError;
    }

    // Status-derived check: works for real fetch responses and plain test doubles.
    const ok = response.status >= 200 && response.status < 300;
    if (!ok) {
      const detail = payload?.error?.message ?? payload?.message ?? "";
      const kind = response.status === 429 ? "rate_limit" : "bad_response";
      lastError = new ModelError(`AI gateway error (HTTP ${response.status}): ${detail}`, kind, response.status);
      if (RETRYABLE_STATUS.has(response.status) && attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      throw lastError;
    }

    const message = payload?.choices?.[0]?.message;
    if (!message || (typeof message.content !== "string" && !Array.isArray(message.tool_calls))) {
      throw new ModelError("AI gateway response had no usable message", "bad_response", 502);
    }

    if (payload.usage) {
      usage.requests += 1;
      usage.prompt_tokens += payload.usage.prompt_tokens ?? 0;
      usage.completion_tokens += payload.usage.completion_tokens ?? 0;
      usage.total_tokens += payload.usage.total_tokens ?? 0;
    }
    return { message, usage: payload.usage ?? null };
  }
  throw lastError ?? new ModelError("AI request failed", "bad_response", 502);
}
