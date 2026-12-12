import React, { useCallback, useEffect, useState } from "react";
import { Link } from "../lib/router.jsx";
import { api } from "../lib/api.js";
import SignIn from "../components/SignIn.jsx";
import { ErrorNote } from "../components/ClaimParts.jsx";
import { STATUS, TYPES, formatDate, inr } from "../lib/format.js";

export default function Home({ session }) {
  return (
    <div className="page home">
      <div>
        <h1>Something happened to your car?</h1>
        <p className="lede">
          Tell us what happened and add your photos. For repairs, a garage works out the damage and the cost, not you.
        </p>
        <div className="actions">
          <Link to="/file" className="btn">File a claim</Link>
          <Link to="/file/ai" className="btn secondary">Describe it to the assistant</Link>
        </div>
        <ol className="how">
          <li><strong>You report it</strong> Policy, what happened, photos and documents.</li>
          <li><strong>A garage inspects</strong> Repair claims only. Theft claims go to a senior officer.</li>
          <li><strong>An officer decides</strong> You see the calculation and anything still needed.</li>
        </ol>
      </div>
      <div>{session ? <MyClaims /> : <SignIn heading="Track your claims" />}</div>
    </div>
  );
}

function MyClaims() {
  const [claims, setClaims] = useState(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    setError("");
    api.claims().then((d) => setClaims(d.claims), (e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  return (
    <section className="claims">
      <h2>Your claims</h2>
      {error && <ErrorNote onRetry={load}>{error}</ErrorNote>}
      {!claims && !error && <p className="hint" role="status">Loading…</p>}
      {claims?.length === 0 && <p className="hint">You haven't filed a claim yet.</p>}
      <ul>
        {[...(claims ?? [])].reverse().map((c) => {
          const [label, tone] = STATUS[c.status] ?? [c.status, "grey"];
          return (
            <li key={c.claim_id}>
              <Link to={`/claim/${c.claim_id}`}>
                <span>
                  <strong>{TYPES[c.claim_type]?.label}</strong> {c.claim_id} · {formatDate(c.incident_date)}
                </span>
                <span className={`chip ${tone}`}>{label}</span>
                <span className="hint">
                  {c.action_required
                    ? "You need to do something"
                    : c.approved_amount_inr !== null
                      ? `Approved ${inr(c.approved_amount_inr)}`
                      : "No action needed"}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
