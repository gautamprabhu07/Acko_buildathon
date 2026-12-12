// ClaimDesk V2 client. The server is the only authority on state and money.
const BASE = "/api/v2";
const SESSION_KEY = "claimdesk.v2.session";
const OFFLINE = "We couldn't reach ClaimDesk. Check your connection and try again.";

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code ?? null;
  }
}

export function getSession() {
  try {
    const s = JSON.parse(localStorage.getItem(SESSION_KEY));
    return s && new Date(s.expires_at) > new Date() ? s : null;
  } catch {
    return null;
  }
}

function setSession(session) {
  if (session) localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  else localStorage.removeItem(SESSION_KEY);
  window.dispatchEvent(new Event("claimdesk:session"));
}

const authHeader = () => {
  const s = getSession();
  return s ? { Authorization: `Bearer ${s.token}` } : {};
};

function failure(status, data) {
  if (status === 401) setSession(null);
  return new ApiError(data?.error || "Something went wrong. Please try again.", status, data?.code);
}

async function send(path, { method = "GET", body } = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...authHeader(), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(OFFLINE, 0);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw failure(response.status, data);
  return data ?? {};
}

const enc = encodeURIComponent;

export const api = {
  meta: () => send("/meta"),
  garages: () => send("/garages"),
  async signIn(policyNo, regNo) {
    const s = await send("/auth/login", { method: "POST", body: { role: "customer", policy_no: policyNo, reg_no: regNo } });
    setSession({ ...s, reg_no: regNo });
  },
  async signOut() {
    await send("/auth/logout", { method: "POST" }).catch(() => {});
    setSession(null);
  },
  intake: (body) => send("/claims/intake", { method: "POST", body }),
  claims: () => send("/claims"),
  claim: (id) => send(`/claims/${enc(id)}`),
  addDocuments: (id, fileIds) => send(`/claims/${enc(id)}/documents`, { method: "POST", body: { file_ids: fileIds } }),
  respond: (id, requestId, items, note) =>
    send(`/claims/${enc(id)}/document-requests/${enc(requestId)}/response`, { method: "POST", body: { items, note } }),
  ncb: (id, confirm) => send(`/claims/${enc(id)}/ncb-decision`, { method: "POST", body: { confirm } }),
  notifications: () => send("/notifications"),
  aiStatus: () => send("/ai/status"),
  aiFiling: (messages, draft) => send("/ai/filing", { method: "POST", body: { messages, draft } }),
  deleteFile: (id) => send(`/files/${enc(id)}`, { method: "DELETE" }),

  async fileBlob(id) {
    let response;
    try {
      response = await fetch(`${BASE}/files/${enc(id)}`, { headers: authHeader() });
    } catch {
      throw new ApiError(OFFLINE, 0);
    }
    if (!response.ok) throw failure(response.status, await response.json().catch(() => null));
    return response.blob();
  },

  /** XHR rather than fetch, for real upload progress. */
  upload(file, docType, claimId, onProgress) {
    return new Promise((resolve, reject) => {
      const form = new FormData();
      form.append("doc_type", docType);
      if (claimId) form.append("claim_id", claimId);
      form.append("file", file);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${BASE}/uploads`);
      for (const [k, v] of Object.entries(authHeader())) xhr.setRequestHeader(k, v);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
      xhr.onerror = () => reject(new ApiError(OFFLINE, 0));
      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          // A non-JSON error page; the status is enough.
        }
        if (xhr.status === 201) resolve(data);
        else reject(failure(xhr.status, data));
      };
      xhr.send(form);
    });
  },
};
