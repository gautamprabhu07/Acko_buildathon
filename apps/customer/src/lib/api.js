const BASE = "/api";

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.kind = data?.error_kind ?? null;
    this.toolCalls = data?.tool_calls ?? null;
  }
}

async function request(path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(
      "We couldn't reach ClaimDesk. Check your connection and try again.",
      0
    );
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Some server faults may not return JSON; fall through to the status message.
  }

  if (!response.ok) {
    throw new ApiError(
      data?.error || "Something went wrong. Please try again in a moment.",
      response.status,
      data
    );
  }
  return data ?? {};
}

const enc = encodeURIComponent;

export const api = {
  getMeta: () => request("/meta"),
  getGarages: () => request("/garages"),
  verifyPolicy: (policyNo, regNo) =>
    request(`/policies/${enc(policyNo)}?reg_no=${enc(regNo)}`),
  getPolicy: (policyNo) => request(`/policies/${enc(policyNo)}`),
  getClaims: (policyNo) =>
    request(`/claims${policyNo ? `?policy_no=${enc(policyNo)}` : ""}`),
  getClaim: (claimId) => request(`/claims/${enc(claimId)}`),
  fileClaim: (claim) => request("/claims", { method: "POST", body: claim }),
  submitDocuments: (claimId, documents) =>
    request(`/claims/${enc(claimId)}/documents`, {
      method: "POST",
      body: { documents },
    }),
  ncbDecision: (claimId, confirm) =>
    request(`/claims/${enc(claimId)}/ncb-decision`, {
      method: "POST",
      body: { confirm },
    }),
  // Level 3A filing assistant. The server owns the conversation extraction; the
  // draft is the same structured object the manual form submits.
  aiStatus: () => request("/ai/status"),
  aiFiling: (messages, draft) =>
    request("/ai/filing", {
      method: "POST",
      body: { messages, draft },
    }),
};
