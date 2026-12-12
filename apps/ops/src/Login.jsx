import React, { useState } from "react";
import { api, session } from "./api.js";

export function Login({ notice, onSignedIn }) {
  const [passcode, setPasscode] = useState("");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await api.login(passcode.trim());
      session.set(s);
      onSignedIn(s);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <main className="login">
      <form onSubmit={submit}>
        <h1>ClaimDesk Operations</h1>
        <p className="hint">{notice ?? "Sign in with the claims officer passcode."}</p>
        <label htmlFor="passcode">Officer passcode</label>
        <input id="passcode" type="password" autoComplete="current-password" value={passcode} onChange={(e) => setPasscode(e.target.value)} autoFocus />
        {error && <div className="inline-error" role="alert">{error}</div>}
        <button className="btn teal" disabled={busy || !passcode.trim()}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
