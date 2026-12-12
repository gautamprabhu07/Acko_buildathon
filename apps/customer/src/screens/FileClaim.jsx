import React, { useEffect, useRef, useState } from "react";
import { Link } from "../lib/router.jsx";
import { useMeta } from "../App.jsx";
import { emptyDraft, needsGarage, problems, useDraft, withType } from "../lib/draft.js";
import { Evidence, GaragePicker, IncidentFields, Review, TypePicker, useBusy, useGarages } from "../components/ClaimParts.jsx";
import SignIn from "../components/SignIn.jsx";

const STEPS = {
  policy: ["Policy and car", "Your policy and car"],
  incident: ["Incident", "Tell us what happened"],
  garage: ["Garage", "Choose a garage"],
  evidence: ["Evidence", "Add photos and documents"],
  review: ["Review", "Check and submit"],
};

export default function FileClaim({ session }) {
  if (!session)
    return (
      <div className="page narrow">
        <h1>File a claim</h1>
        <SignIn />
      </div>
    );
  return <Wizard key={session.subject_id} session={session} />;
}

function Wizard({ session }) {
  const { meta } = useMeta();
  const [draft, setDraft] = useDraft(session.subject_id);
  const [error, setError] = useState("");
  const [uploading, onBusy] = useBusy();
  const garages = useGarages();
  const heading = useRef(null);

  // Theft has no garage step at all.
  const repair = !draft.claim_type || needsGarage(meta, draft.claim_type);
  const steps = ["policy", "incident", ...(repair ? ["garage"] : []), "evidence", "review"];
  const current = steps.includes(draft.step) ? draft.step : "incident";
  const index = steps.indexOf(current);
  const update = (patch) => setDraft((d) => ({ ...d, ...patch, token: null }));
  const go = (step) => {
    setError("");
    setDraft((d) => ({ ...d, step }));
    window.scrollTo(0, 0);
    requestAnimationFrame(() => heading.current?.focus());
  };

  useEffect(() => {
    document.title = `${STEPS[current][0]} · ClaimDesk`;
  }, [current]);

  function next() {
    const missing = problems(meta, draft);
    if (current === "incident") {
      if (!draft.claim_type) return setError("Choose the kind of claim.");
      if (!draft.incident_date) return setError("Add the date it happened.");
      if (missing.includes("description")) return setError("Tell us a little more: at least one sentence.");
      if (missing.some((m) => m !== "garage_id")) return setError("Answer all three yes or no questions.");
      if (draft.claim_type === "accident" && !draft.declarations.cause) return setError("Choose what led to the damage.");
    }
    if (current === "garage" && !draft.garage_id) return setError("Choose a garage to continue.");
    go(steps[index + 1]);
  }

  return (
    <div className="page filing">
      <aside className="rail">
        <p className="step-count">Step {index + 1} of {steps.length}</p>
        <ol>
          {steps.map((s, i) => (
            <li key={s} className={i < index ? "done" : i === index ? "now" : ""} aria-current={i === index ? "step" : undefined}>
              {i < index ? <button type="button" onClick={() => go(s)}>{STEPS[s][0]}</button> : <span>{STEPS[s][0]}</span>}
            </li>
          ))}
        </ol>
      </aside>

      <div className="filing-main">
        <h1 ref={heading} tabIndex={-1}>{STEPS[current][1]}</h1>

        {current === "policy" && (
          <dl className="facts panel">
            <div><dt>Policy holder</dt><dd>{session.display_name}</dd></div>
            <div><dt>Policy number</dt><dd>{session.subject_id}</dd></div>
            <div><dt>Vehicle registration</dt><dd>{session.reg_no}</dd></div>
          </dl>
        )}
        {current === "incident" && (
          <>
            <TypePicker value={draft.claim_type} onChange={(t) => { setError(""); setDraft((d) => withType(d, t)); }} />
            {draft.claim_type && <IncidentFields draft={draft} update={update} />}
          </>
        )}
        {current === "garage" && <GaragePicker value={draft.garage_id} list={garages} onChange={(garage_id) => update({ garage_id })} />}
        {current === "evidence" && <Evidence draft={draft} setDraft={setDraft} onBusy={onBusy} />}
        {current === "review" && (
          <Review session={session} draft={draft} setDraft={setDraft} garages={garages.garages} uploading={uploading} onEdit={go} />
        )}

        {error && <p className="error-text" role="alert">{error}</p>}
        <div className="step-actions">
          {index > 0 ? (
            <button type="button" className="btn secondary" onClick={() => go(steps[index - 1])} disabled={uploading}>Back</button>
          ) : (
            <Link to="/" className="btn secondary">Cancel</Link>
          )}
          {current !== "review" && (
            <button type="button" className="btn" onClick={next} disabled={uploading}>
              {uploading ? "Uploading…" : "Continue"}
            </button>
          )}
        </div>
        <button type="button" className="link quiet" onClick={() => { setDraft(emptyDraft()); setError(""); }}>Clear this draft</button>
      </div>
    </div>
  );
}
