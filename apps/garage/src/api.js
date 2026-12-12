const KEY = "claimdesk.garage.session";

export const session = {
  get: () => JSON.parse(sessionStorage.getItem(KEY) || "null"),
  set: (s) => sessionStorage.setItem(KEY, JSON.stringify(s)),
  clear: () => sessionStorage.removeItem(KEY),
};

export async function api(path, { method = "GET", body, blob } = {}) {
  const headers = {};
  const token = session.get()?.token;
  if (token) headers.Authorization = `Bearer ${token}`;
  const form = body instanceof FormData;
  if (body && !form) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(`/api/v2${path}`, { method, headers, body: body && !form ? JSON.stringify(body) : body });
  } catch {
    throw Object.assign(new Error("Cannot reach the server. Check the connection and retry."), { code: "NETWORK" });
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && token) {
      session.clear();
      window.dispatchEvent(new Event("signed-out"));
    }
    throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { code: data.code, status: res.status });
  }
  if (blob) return res.blob();
  return res.status === 204 ? null : res.json().catch(() => null);
}
