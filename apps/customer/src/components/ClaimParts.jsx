// Pieces shared by the guided form and the assistant: declarations, garage
// choice, evidence, and the one review-and-submit screen.
import React, { useEffect, useState } from "react";
import UploadSlot, { fileMap } from "./Uploader.jsx";
import { api } from "../lib/api.js";
import { useMeta } from "../App.jsx";
import { navigate } from "../lib/router.jsx";
import { claimFields, clearDraft, fileIds, needsGarage, problems, requiredDocs } from "../lib/draft.js";
import { CAUSES, GARAGE_PROMISE, QUESTIONS, TODAY, TYPES, docLabel, formatDate } from "../lib/format.js";

export function useGarages() {
  const [state, setState] = useState({ garages: [], loading: true, error: "" });
  const load = () => {
    setState((s) => ({ ...s, loading: true, error: "" }));
    api.garages().then(
      (d) => setState({ garages: d.garages, loading: false, error: "" }),
      (e) => setState({ garages: [], loading: false, error: e.message })
    );
  };
  useEffect(load, []);
  return { ...state, reload: load };
}

export function ErrorNote({ children, onRetry }) {
  return (
    <div className="notice red" role="alert">
      <p>{children}</p>
      {onRetry && <button type="button" className="link" onClick={onRetry}>Try again</button>}
    </div>
  );
}

export function TypePicker({ value, onChange }) {
  const { meta } = useMeta();
  return (
    <fieldset>
      <legend>What kind of claim is this?</legend>
      <div className="choices">
        {(meta?.claim_types ?? Object.keys(TYPES)).map((t) => (
          <label key={t} className={`choice${value === t ? " is-on" : ""}`}>
            <input type="radio" name="claim-type" className="sr-only" checked={value === t} onChange={() => onChange(t)} />
            <strong>{TYPES[t]?.label ?? t}</strong>
            <span>{TYPES[t]?.hint}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function IncidentFields({ draft, update }) {
  const declare = (k, v) => update({ declarations: { ...draft.declarations, [k]: v } });
  return (
    <>
      <div className="row">
        <label className="field">
          <span>When did it happen?</span>
          <input type="date" max={TODAY} value={draft.incident_date} onChange={(e) => update({ incident_date: e.target.value })} />
        </label>
        {draft.claim_type === "accident" && (
          <label className="field">
            <span>What led to the damage?</span>
            <select value={draft.declarations.cause ?? ""} onChange={(e) => declare("cause", e.target.value || undefined)}>
              <option value="">Choose…</option>
              {CAUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
        )}
      </div>
      <label className="field">
        <span>What happened, in your own words?</span>
        <textarea
          rows={4}
          maxLength={2000}
          value={draft.description}
          placeholder={
            draft.claim_type === "theft"
              ? "e.g. I parked outside my flat at night. In the morning the car was gone."
              : "e.g. I reversed into a pole in a parking lot and damaged the back of the car."
          }
          onChange={(e) => update({ description: e.target.value })}
        />
      </label>
      {QUESTIONS.map(([k, question]) => (
        <fieldset key={k} className="question">
          <legend className="sr-only">{question}</legend>
          <span aria-hidden="true">{question}</span>
          <div className="yesno">
            {[true, false].map((v) => (
              <label key={String(v)} className={draft.declarations[k] === v ? "is-on" : ""}>
                <input type="radio" className="sr-only" name={k} checked={draft.declarations[k] === v} onChange={() => declare(k, v)} />
                {v ? "Yes" : "No"}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
    </>
  );
}

export function GaragePicker({ value, onChange, list }) {
  if (list.loading) return <p className="hint" role="status">Finding garages…</p>;
  if (list.error) return <ErrorNote onRetry={list.reload}>{list.error}</ErrorNote>;
  const cities = [...new Set(list.garages.map((g) => g.city))].sort();
  const picked = list.garages.find((g) => g.garage_id === value);
  return (
    <>
      <p className="notice">{GARAGE_PROMISE}</p>
      <label className="field">
        <span>Garage</span>
        <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
          <option value="">Choose a garage…</option>
          {cities.map((city) => (
            <optgroup key={city} label={city}>
              {list.garages.filter((g) => g.city === city).map((g) => (
                <option key={g.garage_id} value={g.garage_id}>{g.name}{g.network ? " (network, cashless)" : ""}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {picked && (
        <p className="hint">
          {picked.network
            ? `${picked.name} is a network garage: an approved repair bill is settled with them directly.`
            : `${picked.name} is outside our network: you pay the garage and are reimbursed the approved amount.`}
        </p>
      )}
    </>
  );
}

export function Evidence({ draft, setDraft, onBusy }) {
  const { meta } = useMeta();
  const docs = requiredDocs(meta, draft.claim_type);
  const map = fileMap((fn) => setDraft((d) => ({ ...d, files: fn(d.files) })));
  if (!meta) return <p className="hint" role="status">Loading document requirements…</p>;
  const done = docs.filter((d) => draft.files[d]?.length).length;
  return (
    <>
      <p className="tally"><strong>{done} of {docs.length}</strong> required documents uploaded</p>
      {draft.claim_type === "theft" && (
        <p className="notice">A senior claims officer reviews every theft claim. An FIR is needed, and a photo of your keys does not replace a physical check.</p>
      )}
      {docs.map((doc) => (
        <UploadSlot key={doc} doc={doc} files={draft.files[doc] ?? []} onBusy={onBusy} {...map} />
      ))}
    </>
  );
}

export function useBusy() {
  const [busy, setBusy] = useState({});
  const [onBusy] = useState(() => (doc, value) => setBusy((b) => (!!b[doc] === value ? b : { ...b, [doc]: value })));
  return [Object.values(busy).some(Boolean), onBusy];
}

/** The single submission path for both journeys. */
export function Review({ session, draft, setDraft, garages, onEdit, uploading }) {
  const { meta } = useMeta();
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const docs = requiredDocs(meta, draft.claim_type);
  const missing = docs.filter((d) => !draft.files[d]?.length);
  const garage = garages.find((g) => g.garage_id === draft.garage_id);
  const repair = needsGarage(meta, draft.claim_type);
  const incomplete = problems(meta, draft);
  const signature = JSON.stringify([claimFields(meta, draft), fileIds(meta, draft)]);

  // Any change to what would be sent withdraws the confirmation.
  useEffect(() => setConfirmed(false), [signature]);

  async function submit() {
    setSending(true);
    setError("");
    const attempt = draft.submit?.signature === signature ? draft.submit : { signature, key: crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}` };
    setDraft((d) => ({ ...d, submit: attempt }));
    try {
      const claim = await api.intake({
        ...claimFields(meta, draft),
        idempotency_key: attempt.key,
        file_ids: fileIds(meta, draft),
        confirmed: true,
        ...(draft.token ? { draft_token: draft.token } : {}),
      });
      navigate(`/claim/${claim.claim_id}?filed=1`);
      // Clear after this screen has gone, so it can't write the draft back.
      setTimeout(() => clearDraft(session.subject_id), 0);
    } catch (err) {
      setError(err.message);
      setSending(false);
    }
  }

  return (
    <div className="review">
      <section>
        <header><h2>Incident</h2><button type="button" className="link" onClick={() => onEdit("incident")}>Edit</button></header>
        <dl className="facts">
          <div><dt>Policy</dt><dd>{session.subject_id} · {session.reg_no}</dd></div>
          <div><dt>Claim type</dt><dd>{TYPES[draft.claim_type]?.label}</dd></div>
          <div><dt>Date</dt><dd>{formatDate(draft.incident_date)}</dd></div>
          <div><dt>What happened</dt><dd>{draft.description}</dd></div>
          {QUESTIONS.map(([k, , short]) => (
            <div key={k}><dt>{short}</dt><dd>{draft.declarations[k] === true ? "Yes" : draft.declarations[k] === false ? "No" : "Not answered"}</dd></div>
          ))}
        </dl>
      </section>
      {repair && (
        <section>
          <header><h2>Garage</h2><button type="button" className="link" onClick={() => onEdit("garage")}>Edit</button></header>
          <p>{garage ? `${garage.name}, ${garage.city}` : "Not chosen"}</p>
          <p className="hint">{GARAGE_PROMISE}</p>
        </section>
      )}
      <section>
        <header><h2>Evidence</h2><button type="button" className="link" onClick={() => onEdit("evidence")}>Edit</button></header>
        <ul className="checklist">
          {docs.map((d) => (
            <li key={d} className={draft.files[d]?.length ? "done" : ""}>
              <span>{docLabel(d, meta)}</span>
              <span>{draft.files[d]?.length ? `${draft.files[d].length} uploaded` : "Still required"}</span>
            </li>
          ))}
        </ul>
        {missing.length > 0 && (
          <p className="notice amber">You can submit now, but the claim waits until you upload the rest from its tracking page.</p>
        )}
      </section>
      <div className="submit-box">
        {error && <ErrorNote>{error}</ErrorNote>}
        {incomplete.length > 0 && <ErrorNote>Some details are still missing. Edit the sections above before submitting.</ErrorNote>}
        <label className="confirm">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
          <span>I confirm these details are true and complete, and I want to submit this claim.</span>
        </label>
        <button type="button" className="btn" disabled={!confirmed || sending || uploading || incomplete.length > 0} onClick={submit}>
          {sending ? "Submitting…" : uploading ? "Waiting for uploads…" : "Submit claim"}
        </button>
        <p className="hint">Submitting does not approve the claim. A claims officer reviews it.</p>
      </div>
    </div>
  );
}
