// Garage assignment and assessment review. All money shown here is either the
// garage's own submitted figure or the engine's breakdown; nothing is computed.
import React, { useEffect, useState } from "react";
import { api } from "./api.js";
import { Card, KV, Files, Modal } from "./ui.jsx";
import { formatINR, formatDate, formatDateTime, sentence, ASSESSMENT_LABEL } from "./format.js";

const LIVE = ["REQUESTED", "ACCEPTED", "SUBMITTED", "REVISION_REQUESTED", "COMPLETED"];
const todayStr = () => new Date().toLocaleDateString("en-CA");

function AssignDialog({ claim, garages, labels, onClose, submit }) {
  const current = [...claim.assignments].reverse().find((a) => LIVE.includes(a.status));
  const [garageId, setGarageId] = useState("");
  const [instructions, setInstructions] = useState("");
  const [due, setDue] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [version] = useState(claim.version);
  const garage = garages?.find((g) => g.garage_id === garageId);

  // Preselect the customer's chosen garage when it has no assignment yet.
  useEffect(() => {
    if (!current && garages && claim.garage) setGarageId(claim.garage.garage_id);
  }, [garages]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (setter) => (e) => {
    setter(e.target.value);
    setConfirming(false);
  };

  const send = async (e) => {
    e.preventDefault();
    if (!confirming) return setConfirming(true);
    setBusy(true);
    const res = await submit(
      "assignments",
      { expected_version: version, garage_id: garageId, instructions: instructions.trim(), due_date: due || null },
      `Assessment requested from ${garage.name}`
    );
    setBusy(false);
    if (res.ok) onClose();
    else setError(res.error);
  };

  return (
    <Modal title={current ? "Reassign garage" : "Request garage assessment"} onClose={onClose}>
      <KV
        rows={[
          ["Vehicle", `${claim.policy.vehicle_make_model} · ${claim.policy.vehicle_reg_no}`],
          ["Incident", `${claim.claim_type} on ${formatDate(claim.incident_date)}`],
          ["Customer chose", claim.garage?.name],
        ]}
      />
      <p className="quote">“{claim.description}”</p>
      <h4>Customer evidence</h4>
      <Files files={claim.files.filter((f) => f.uploader_role === "customer")} labels={labels} empty="No customer files." />
      <form onSubmit={send} className="stack">
        <label>
          Garage
          <select value={garageId} onChange={edit(setGarageId)} required>
            <option value="">{garages ? "Choose a garage…" : "Loading garages…"}</option>
            {(garages ?? []).map((g) => (
              <option key={g.garage_id} value={g.garage_id} disabled={current?.garage_id === g.garage_id}>
                {g.name} · {g.city} · {g.network ? "network" : "non-network"}
                {current?.garage_id === g.garage_id ? " (already assigned)" : ""}
              </option>
            ))}
          </select>
        </label>
        {garage && <p className="hint">{garage.network ? "Network garage (cashless)." : "Non-network garage (reimbursement)."}</p>}
        <label>
          Instructions for the garage
          <textarea rows={3} value={instructions} onChange={edit(setInstructions)} required />
        </label>
        <label>
          Assessment due date (optional, not a B5 deadline)
          <input type="date" min={todayStr()} value={due} onChange={edit(setDue)} />
        </label>
        {current && <p className="warn-note">Reassigning supersedes the current assignment and any assessment it produced.</p>}
        {confirming && garage && (
          <p className="warn-note">
            Send this request to {garage.name}
            {due ? `, due ${formatDate(due)}` : ""}?
          </p>
        )}
        {error && <div className="inline-error" role="alert">{error}</div>}
        <button className="btn teal" disabled={busy || !garageId || !instructions.trim()}>
          {busy ? "Sending…" : confirming ? "Confirm assignment" : "Review assignment"}
        </button>
      </form>
    </Modal>
  );
}

function GaragePanel({ claim, meta, submit, can }) {
  const [garages, setGarages] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    api.garages().then((r) => setGarages(r.garages)).catch(() => setGarages([]));
  }, []);
  const garageOf = (id) => garages?.find((g) => g.garage_id === id);
  const assigned = claim.assignments.some((a) => LIVE.includes(a.status));

  return (
    <Card title="Garage assignment" aside={ASSESSMENT_LABEL[claim.assessment_state]}>
      {claim.assignments.length === 0 && (
        <p className="hint">
          No assessment requested yet.
          {claim.documents.missing.length > 0 && " Available once the customer's mandatory documents are in."}
        </p>
      )}
      <ol className="history">
        {[...claim.assignments].reverse().map((a) => {
          const g = garageOf(a.garage_id);
          const late = a.due_date && a.due_date < todayStr() && ["REQUESTED", "ACCEPTED", "REVISION_REQUESTED"].includes(a.status);
          return (
            <li key={a.assignment_id} className={a.status === "SUPERSEDED" ? "faded" : ""}>
              <div>
                <strong>{g?.name ?? a.garage_id}</strong> <span className="hint">{g ? (g.network ? "network" : "non-network") : ""}</span>
                <span className="tag">{sentence(a.status)}</span>
              </div>
              <div className="hint">
                Requested {formatDateTime(a.created_at)}
                {a.due_date && ` · assessment due ${formatDate(a.due_date)}`}
                {late && <b className="docs-miss"> · past due date</b>}
              </div>
              <div>{a.instructions}</div>
              {a.decline_reason && <div className="warn-note">Declined: {a.decline_reason}</div>}
              {a.revision_reason && <div className="warn-note">Revision asked: {a.revision_reason}</div>}
            </li>
          );
        })}
      </ol>
      {can("ASSIGN_GARAGE") && (
        <button className={assigned ? "btn ghost" : "btn teal"} onClick={() => setOpen(true)}>
          {assigned ? "Reassign garage" : "Request garage assessment"}
        </button>
      )}
      {open && <AssignDialog claim={claim} garages={garages} labels={meta?.document_labels} onClose={() => setOpen(false)} submit={submit} />}
    </Card>
  );
}

export function ReasonDialog({ title, label, confirmLabel, onClose, onSubmit, initial = "", children }) {
  const [reason, setReason] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    const res = await onSubmit(reason.trim());
    setBusy(false);
    if (res.ok) onClose();
    else setError(res.error);
  };
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={send} className="stack">
        {children}
        <label>
          {label}
          <textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} required data-autofocus />
        </label>
        {error && <div className="inline-error" role="alert">{error}</div>}
        <button className="btn teal" disabled={busy || !reason.trim()}>
          {busy ? "Sending…" : confirmLabel}
        </button>
      </form>
    </Modal>
  );
}

/** Engine payout, step by step. */
export function Payout({ claim }) {
  const b = claim.breakdown;
  if (claim.payout_state === "PENDING_ASSESSMENT")
    return (
      <p className="pending-note">
        Not calculated yet{claim.claim_type === "theft" ? "." : ": waiting for garage assessment."}
      </p>
    );
  if (!b) return <p className="hint">The engine returned {formatINR(claim.estimated_payable_inr)} with no line breakdown.</p>;
  const theft = b.method === "theft";
  const steps = theft
    ? [
        ["Insured declared value (IDV)", formatINR(b.idv_inr)],
        ["Deductible (customer bears)", `− ${formatINR(b.deductible_inr)}`],
      ]
    : [
        ["Garage gross estimate", formatINR(b.gross_estimate_inr)],
        ["Depreciation (customer bears)", `− ${formatINR(b.total_depreciation_inr)}`],
        ["Deductible (customer bears)", `− ${formatINR(b.deductible_inr)}`],
        ["IDV cap", b.capped_by_idv ? `Applied: limited to ${formatINR(b.idv_inr)}` : `Not reached (${formatINR(b.idv_inr)})`],
      ];
  return (
    <div className="waterfall">
      {steps.map(([k, v]) => (
        <div key={k} className="wf-row">
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
      <div className="wf-row wf-total">
        <span>Insurer payable (estimate)</span>
        <b>{formatINR(b.estimated_payable_inr)}</b>
      </div>
      <p className="hint">
        {theft
          ? "Theft is paid on IDV less the deductible."
          : `The difference between the garage estimate and the payable amount is the deductions above; the customer bears them.${b.zero_dep_applied ? " Zero-depreciation add-on applied." : ""}${b.car_age_months != null ? ` Car age ${b.car_age_months} months.` : ""}`}
        {b.note ? ` ${b.note}` : ""}
      </p>
    </div>
  );
}

function Lines({ lines, breakdown }) {
  // Engine per-line figures are shown only when they describe these same lines.
  const match =
    breakdown?.lines?.length === lines.length &&
    lines.every((l, i) => breakdown.lines[i].amount_inr === l.amount_inr && breakdown.lines[i].item === l.item);
  const engine = match ? breakdown.lines : null;
  return (
    <div className="scroll-x">
      <table className="est">
        <thead>
          <tr>
            <th>Component</th>
            <th className="work">Work</th>
            <th className="num">Garage ₹</th>
            {engine && <th className="num">Depreciation</th>}
            {engine && <th className="num">Payable ₹</th>}
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td>
                {l.item}
                <span className="sub">
                  {sentence(l.part_type)}
                  {l.action && <span className="narrow-only"> · {sentence(l.action)}</span>}
                </span>
              </td>
              <td className="work">{l.action ? sentence(l.action) : "—"}</td>
              <td className="num">{formatINR(l.amount_inr)}</td>
              {engine && (
                <td className="num">
                  {engine[i].depreciation_percent}%<span className="sub">{formatINR(engine[i].depreciation_inr)}</span>
                </td>
              )}
              {engine && <td className="num">{formatINR(engine[i].payable_inr)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AssessmentPanel({ claim, meta, submit, can }) {
  const list = claim.assessments;
  const latest = list[list.length - 1];
  const [picked, setPicked] = useState(null);
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const a = list.find((x) => x.version === picked) ?? latest;
  if (!a) return null;
  const current = a === latest && ["SUBMITTED", "ACCEPTED"].includes(a.status);

  const accept = async () => {
    setBusy(true);
    await submit("assessment/accept", { expected_version: claim.version }, `Assessment v${a.version} accepted`);
    setBusy(false);
  };

  return (
    <Card title={`Garage assessment v${a.version}`} aside={sentence(a.status)} className={a.status === "SUBMITTED" ? "highlight" : ""}>
      {list.length > 1 && (
        <div className="versions" role="group" aria-label="Assessment versions">
          {list.map((x) => (
            <button key={x.version} className={`chip ${x === a ? "active" : ""}`} aria-pressed={x === a} onClick={() => setPicked(x.version)}>
              v{x.version} · {formatINR(x.gross_amount_inr)} · {sentence(x.status)}
            </button>
          ))}
        </div>
      )}
      {!current && <p className="warn-note">This version is not in force and feeds no payout.</p>}
      <KV
        rows={[
          // An assessment belongs to the claim's garage only while it is in force.
          ["Garage", current && claim.garage ? `${claim.garage.name} (${claim.garage.network ? "network" : "non-network"})` : "See assignment history"],
          ["Submitted", formatDateTime(a.submitted_at)],
          ["Garage gross estimate", formatINR(a.gross_amount_inr)],
        ]}
      />
      <h4>Inspection findings</h4>
      <p className="prose">{a.findings}</p>
      {a.revision_reason && <p className="warn-note">Revision asked: {a.revision_reason}</p>}
      <h4>Damaged components and estimate (garage)</h4>
      <Lines lines={a.lines} breakdown={current ? claim.breakdown : null} />
      <h4>Garage photographs and documents</h4>
      <Files files={a.files} labels={meta?.document_labels} empty="The garage attached no files." />
      {(can("ACCEPT_ASSESSMENT") || can("REQUEST_REVISION")) && a === latest && (
        <div className="row-actions">
          {can("ACCEPT_ASSESSMENT") && (
            <button className="btn teal" disabled={busy} onClick={accept}>
              Accept assessment v{a.version}
            </button>
          )}
          {can("REQUEST_REVISION") && (
            <button className="btn ghost" onClick={() => setDialog({ version: claim.version })}>
              Request revision
            </button>
          )}
        </div>
      )}
      {dialog && (
        <ReasonDialog
          title="Request a revised assessment"
          label="What must the garage change?"
          confirmLabel="Send revision request"
          onClose={() => setDialog(null)}
          onSubmit={(reason) => submit("assessment/revision", { expected_version: dialog.version, reason }, "Revision requested from the garage")}
        />
      )}
    </Card>
  );
}

export function AssessmentWorkspace(props) {
  const { claim, engine } = props;
  // Theft has no garage step at all; legacy claims keep their V1 estimate.
  if (claim.claim_type === "theft")
    return (
      <>
        <Card title="Assessment">
          <p className="hint">Theft claims don't use a garage assessment.</p>
        </Card>
        {engine}
      </>
    );
  if (claim.intake_version !== 2) return engine;
  const garage = <GaragePanel {...props} />;
  if (!claim.assessments.length)
    return (
      <>
        {garage}
        {engine}
      </>
    );
  // A returned assessment leads, followed by what the engine makes of it.
  return (
    <>
      <AssessmentPanel {...props} />
      {engine}
      {garage}
    </>
  );
}
