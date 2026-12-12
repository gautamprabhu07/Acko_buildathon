import React, { useState } from "react";
import { api } from "../lib/api.js";

export default function SignIn({ heading = "Find your policy and car" }) {
  const [policy, setPolicy] = useState("");
  const [reg, setReg] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    if (!policy.trim() || !reg.trim()) return setError("Enter both your policy number and vehicle registration.");
    setBusy(true);
    setError("");
    try {
      await api.signIn(policy.trim().toUpperCase(), reg.trim().toUpperCase());
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <form className="signin" onSubmit={submit} noValidate>
      <h2>{heading}</h2>
      <p className="hint">Both are on your policy document. We use them to show only your claims.</p>
      <div className="row">
        <label className="field">
          <span>Policy number</span>
          <input value={policy} onChange={(e) => setPolicy(e.target.value)} placeholder="MP-1006" autoCapitalize="characters" autoComplete="off" />
        </label>
        <label className="field">
          <span>Vehicle registration</span>
          <input value={reg} onChange={(e) => setReg(e.target.value)} placeholder="KA-03-LM-4321" autoCapitalize="characters" autoComplete="off" />
        </label>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="actions">
        <button className="btn" disabled={busy}>{busy ? "Checking…" : "Continue"}</button>
        <button type="button" className="link" onClick={() => { setPolicy("MP-1006"); setReg("KA-03-LM-4321"); }}>
          Fill demo details
        </button>
      </div>
    </form>
  );
}
