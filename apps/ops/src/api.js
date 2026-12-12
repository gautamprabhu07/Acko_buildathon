// Fetch wrapper for the ClaimDesk V2 API (contract: docs/V2_CONTRACT.md).
// Legacy /api/* is used only for intake_version 1 claims, so the V1 manual
// status actions keep working.

const KEY = "claimdesk.ops.session";

export const session = {
  get: () => {
    try {
      return JSON.parse(sessionStorage.getItem(KEY));
    } catch {
      return null;
    }
  },
  set: (s) => sessionStorage.setItem(KEY, JSON.stringify(s)),
  clear: () => sessionStorage.removeItem(KEY),
};

let onExpired = () => {};
export const onSessionExpired = (fn) => {
  onExpired = fn;
};

async function send(path, { body, auth = true } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (auth && session.get()) headers.Authorization = `Bearer ${session.get().token}`;
  try {
    return await fetch(path, {
      method: body !== undefined ? "POST" : "GET",
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    const err = new Error("Cannot reach the ClaimDesk API. Is the backend running?");
    err.network = true;
    throw err;
  }
}

async function request(path, options = {}) {
  const res = await send(path, options);
  let body = null;
  try {
    body = await res.json();
  } catch {
    // non-JSON error body
  }
  if (!res.ok) {
    if (res.status === 401 && options.auth !== false && path.startsWith("/api/v2")) onExpired();
    const err = new Error(body?.error ?? `Request failed (${res.status})`);
    err.status = res.status;
    err.code = body?.code;
    throw err;
  }
  return body;
}

const id = encodeURIComponent;
const claimPath = (claimId) => `/api/v2/ops/claims/${id(claimId)}`;

export const api = {
  login: (passcode) => request("/api/v2/auth/login", { body: { role: "officer", passcode }, auth: false }),
  logout: () => request("/api/v2/auth/logout", { body: {} }),
  meta: () => request("/api/v2/meta"),
  garages: () => request("/api/v2/garages"),
  opsClaims: () => request("/api/v2/ops/claims"),
  opsClaim: (claimId) => request(claimPath(claimId)),
  // Every V2 write carries expected_version and returns the fresh claim.
  write: (claimId, action, body) => request(`${claimPath(claimId)}/${action}`, { body }),
  legacyStatus: (claimId, body) => request(`/api/ops/claims/${id(claimId)}/status`, { body }),
  aiStatus: () => request("/api/v2/ai/status"),
  aiReview: (claimId, messages) => request("/api/v2/ai/review", { body: { claim_id: claimId, messages } }),
  fileBlob: async (fileId) => {
    const res = await send(`/api/v2/files/${id(fileId)}`);
    if (!res.ok) throw new Error(res.status === 401 ? "Please sign in again" : "That file could not be loaded");
    return res.blob();
  },
};
