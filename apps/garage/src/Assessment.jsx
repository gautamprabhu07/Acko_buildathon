import React, { useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { inr, words } from "./util.js";
import { FileTile, Uploader } from "./Files.jsx";
import Lines, { Composition } from "./Lines.jsx";

const MAX_AMOUNT = 10_000_000;
const today = () => new Date().toLocaleDateString("en-CA");
const row = (l) => ({
  key: crypto.randomUUID(), item: l?.item ?? "", part_type: l?.part_type ?? "",
  action: l?.action ?? "REPLACE", amount_inr: l ? String(l.amount_inr) : "",
});
const validAmount = (s) => /^\d+$/.test(s) && +s > 0 && +s <= MAX_AMOUNT;
// The contract has no inspection date field, so it travels as the first line of findings.
const DATE_LINE = /^Inspected on (\d{4}-\d{2}-\d{2})\n/;

export default function Assessment({ assignment, previous, meta, onDone, onStale }) {
  const revising = !!previous;
  const [inspected, setInspected] = useState(today);
  const [findings, setFindings] = useState(previous?.findings.replace(DATE_LINE, "") ?? "");
  const [lines, setLines] = useState(() => previous?.lines.map(row) ?? [row()]);
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState({});
  const [review, setReview] = useState(false);
  const [declared, setDeclared] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const key = useRef(crypto.randomUUID());
  const sending = useRef(false);

  // Any edit makes this a different submission, so it gets a new idempotency key.
  const edit = (set) => (v) => { key.current = crypto.randomUUID(); setDirty(true); set(v); };
  const editLine = (k, field, value) => edit(setLines)(lines.map((l) => (l.key === k ? { ...l, [field]: value } : l)));

  useEffect(() => {
    if (!dirty) return;
    const warn = (e) => e.preventDefault();
    addEventListener("beforeunload", warn);
    return () => removeEventListener("beforeunload", warn);
  }, [dirty]);

  const problems = [
    !findings.trim() && "Describe the inspection findings.",
    (!inspected || inspected > today()) && "Enter an inspection date that is not in the future.",
    !lines.length && "Add at least one estimate line.",
    lines.some((l) => !l.item.trim() || !l.part_type) && "Every line needs a component and a classification.",
    lines.some((l) => !validAmount(l.amount_inr)) && `Amounts must be whole rupees from 1 to ${MAX_AMOUNT.toLocaleString("en-IN")}.`,
  ].filter(Boolean);
  const busyUploading = Object.values(uploading).some(Boolean);
  const gross = lines.reduce((n, l) => n + (validAmount(l.amount_inr) ? +l.amount_inr : 0), 0);
  const clean = lines.map((l) => ({ item: l.item.trim(), part_type: l.part_type, action: l.action, amount_inr: +l.amount_inr }));

  async function remove(file) {
    setError("");
    try {
      await api(`/files/${file.file_id}`, { method: "DELETE" });
      edit(setFiles)((f) => f.filter((x) => x.file_id !== file.file_id));
    } catch (e) {
      setError(e.message);
    }
  }

  async function submit() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const saved = await api(`/garage/assignments/${assignment.assignment_id}/assessments`, {
        method: "POST",
        body: {
          idempotency_key: key.current,
          expected_version: previous?.version ?? 0,
          findings: `Inspected on ${inspected}\n${findings.trim()}`,
          lines: clean,
          file_ids: files.map((f) => f.file_id),
        },
      });
      setDirty(false);
      await onDone(`Assessment version ${saved.version} submitted. It is now with the claims officer for review.`);
    } catch (e) {
      setError(e.code === "STALE_VERSION" ? `${e.message} The latest version has been loaded; check it before submitting again.` : e.message);
      if (e.code === "STALE_VERSION" || e.code === "INVALID_STATE") await onStale();
      sending.current = false;
      setBusy(false);
    }
  }

  const uploader = (label, docType, accept) => (
    <Uploader
      assignmentId={assignment.assignment_id} claimId={assignment.claim_id} meta={meta}
      label={label} docType={docType} accept={accept}
      onUploaded={(f) => edit(setFiles)((all) => [...all, f])}
      onBusy={(b) => setUploading((u) => (!!u[docType] === b ? u : { ...u, [docType]: b }))}
    />
  );
  const images = meta.upload.mime_types.filter((m) => m.startsWith("image/"));

  return (
    <section>
      <h2>{revising ? "Revised assessment" : "Inspection and estimate"}</h2>
      <p className="muted">
        {revising && `Starts as a copy of version ${previous.version}, which stays on record. `}
        Nothing here is saved as a draft: leaving or refreshing before you submit loses your entries and attached files.
      </p>
      {error && <p className="error" role="alert">{error}</p>}

      {!review ? (
        <form noValidate onSubmit={(e) => { e.preventDefault(); setShowErrors(true); if (!problems.length && !busyUploading) { setReview(true); setDeclared(false); } }}>
          <label className="short">
            Inspection date
            <input type="date" max={today()} value={inspected} onChange={(e) => edit(setInspected)(e.target.value)} />
          </label>
          <label>
            Findings and technical notes
            <textarea rows="5" maxLength={3900} value={findings} onChange={(e) => edit(setFindings)(e.target.value)} />
          </label>

          <h3>Estimate lines</h3>
          <p className="muted">One line per component or job. Enter labour and paint as their own lines. Amount is the line total in rupees.</p>
          <ol className="lines">
            {lines.map((l, i) => (
              <li key={l.key}>
                <label className="grow">Component or work<input maxLength={200} value={l.item} onChange={(e) => editLine(l.key, "item", e.target.value)} aria-invalid={showErrors && !l.item.trim()} /></label>
                <label>Classification
                  <select value={l.part_type} onChange={(e) => editLine(l.key, "part_type", e.target.value)} aria-invalid={showErrors && !l.part_type}>
                    <option value="">Select</option>
                    {meta.part_types.map((t) => <option key={t} value={t}>{t === "total" ? "Lump sum (total)" : words(t)}</option>)}
                  </select>
                </label>
                <label>Action
                  <select value={l.action} onChange={(e) => editLine(l.key, "action", e.target.value)}>
                    <option value="REPLACE">Replace</option>
                    <option value="REPAIR">Repair</option>
                  </select>
                </label>
                <label>Amount ₹<input className="num" inputMode="numeric" value={l.amount_inr} onChange={(e) => editLine(l.key, "amount_inr", e.target.value.trim())} aria-invalid={(showErrors || l.amount_inr !== "") && !validAmount(l.amount_inr)} /></label>
                <button type="button" className="link danger" aria-label={`Remove line ${i + 1}`} onClick={() => edit(setLines)(lines.filter((x) => x.key !== l.key))}>Remove</button>
              </li>
            ))}
          </ol>
          <button type="button" disabled={lines.length >= 100} onClick={() => edit(setLines)([...lines, row()])}>Add line</button>

          <h3>Photos and estimate document</h3>
          {revising && <p className="muted">Files on earlier versions stay with those versions. Add the files that support this one.</p>}
          <div className="actions">
            {uploader("Add damage photos", "DAMAGE_PHOTO", images)}
            {uploader("Attach estimate (PDF or image)", "ESTIMATE_ATTACHMENT", meta.upload.mime_types)}
          </div>
          <div className="tiles">{files.map((f) => <FileTile key={f.file_id} file={f} onRemove={() => remove(f)} />)}</div>

          {showErrors && problems.length > 0 && <ul className="error" role="alert">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <div className="totalbar">
            <div>
              <span className="muted">Gross estimate (not the insurance payout)</span>
              <strong>{inr(gross)}</strong>
              <Composition lines={clean} />
            </div>
            <button className="primary" disabled={busyUploading}>{busyUploading ? "Uploading…" : "Review assessment"}</button>
          </div>
        </form>
      ) : (
        <div>
          <h3>Review before submitting</h3>
          <p><strong>Inspected on {inspected}</strong></p>
          <p className="pre">{findings.trim()}</p>
          <Lines lines={clean} gross={gross} />
          <h3>Supporting files ({files.length})</h3>
          {files.length
            ? <div className="tiles">{files.map((f) => <FileTile key={f.file_id} file={f} />)}</div>
            : <p className="notice warn">No photos or estimate document attached.</p>}
          <label className="check">
            <input type="checkbox" checked={declared} onChange={(e) => setDeclared(e.target.checked)} />
            I confirm this assessment reflects our inspection of {assignment.vehicle.reg_no}. A submitted version cannot be edited.
          </label>
          <div className="actions">
            <button className="primary" disabled={!declared || busy} onClick={submit}>{busy ? "Submitting…" : revising ? "Submit revision" : "Submit assessment"}</button>
            <button disabled={busy} onClick={() => setReview(false)}>Back to editing</button>
          </div>
        </div>
      )}
    </section>
  );
}
