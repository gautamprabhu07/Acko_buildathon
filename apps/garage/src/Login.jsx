import React, { useState } from "react";
import { api } from "./api.js";
import { useLoad } from "./util.js";

export default function Login({ onLogin }) {
  const garages = useLoad(() => api("/garages"), []);
  const [garageId, setGarageId] = useState("");
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      onLogin(await api("/auth/login", { method: "POST", body: { role: "garage", garage_id: garageId, passcode } }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <h1>Garage sign in</h1>
      <p className="muted">Demo sign-in with a per-garage passcode. This is not a production identity system.</p>
      <form onSubmit={submit}>
        <label>
          Garage
          <select required value={garageId} onChange={(e) => setGarageId(e.target.value)}>
            <option value="">Select your garage</option>
            {garages.data?.garages.map((g) => (
              <option key={g.garage_id} value={g.garage_id}>{g.garage_id} · {g.name}, {g.city}</option>
            ))}
          </select>
        </label>
        <label>
          Passcode
          <input type="password" required value={passcode} onChange={(e) => setPasscode(e.target.value)} />
        </label>
        {(error || garages.error) && <p className="error" role="alert">{error || garages.error.message}</p>}
        <button className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
    </main>
  );
}
