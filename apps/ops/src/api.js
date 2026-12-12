// Thin fetch wrapper around the ClaimDesk API (Vite proxies /api → :8000).

async function request(path, options) {
  let res;
  try {
    res = await fetch(path, options);
  } catch {
    const err = new Error("Cannot reach the ClaimDesk API. Is the backend running on port 8000?");
    err.network = true;
    throw err;
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    // non-JSON error body
  }
  if (!res.ok) {
    const err = new Error(body?.error ?? `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return body;
}

const json = (method, body) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  meta: () => request("/api/meta"),
  opsClaims: (params = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") qs.set(k, v);
    }
    const s = qs.toString();
    return request(`/api/ops/claims${s ? `?${s}` : ""}`);
  },
  opsClaim: (claimId) => request(`/api/ops/claims/${encodeURIComponent(claimId)}`),
  changeStatus: (claimId, body) =>
    request(`/api/ops/claims/${encodeURIComponent(claimId)}/status`, json("POST", body)),
  addNote: (claimId, note) =>
    request(`/api/ops/claims/${encodeURIComponent(claimId)}/notes`, json("POST", { note })),
  notifications: (claimId) =>
    request(`/api/ops/notifications?claim_id=${encodeURIComponent(claimId)}`),
  // Level 3B review copilot. messages = [{role, content}] conversation so far.
  // Response: {message, recommendation, tool_calls} — recommendation is null
  // when the agent didn't commit to one.
  aiReview: (claimId, messages) =>
    request(`/api/ai/review`, json("POST", { claim_id: claimId, messages })),
};
