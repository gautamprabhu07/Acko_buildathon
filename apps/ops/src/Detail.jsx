import React, { useState } from "react";
import { api } from "./api.js";
import { Card, KV } from "./ui.jsx";
import { AssessmentWorkspace, Payout, ReasonDialog } from "./Assessment.jsx";
import { DocumentsPanel, RequestDialog } from "./Documents.jsx";
import { Copilot } from "./Copilot.jsx";
import {
  formatINR, formatDate, formatDateTime, sentence, words, isOpen, nextOwner,
  slaState, slaReason, SLA_LABEL, STATUS_TONE, ASSESSMENT_LABEL,
} from "./format.js";

const HOT_FLAGS = new Set(["POLICY_INACTIVE", "EXCLUSION", "TOTAL_LOSS_CANDIDATE"]);

// V1 transitions, offered only for legacy (intake_version 1) claims.
const LEGACY_NEXT = {
  DOCS_PENDING: ["MANUAL_REVIEW", "AUTO_CLOSED"],
  MANUAL_REVIEW: ["APPROVED", "FAST_TRACK_APPROVED", "SENIOR_REVIEW", "REJECT_RECOMMENDED", "CUSTOMER_CONFIRMATION_PENDING", "DOCS_PENDING"],
  SENIOR_REVIEW: ["APPROVED", "REJECT_RECOMMENDED", "MANUAL_REVIEW", "CUSTOMER_CONFIRMATION_PENDING"],
  CUSTOMER_CONFIRMATION_PENDING: ["MANUAL_REVIEW", "REJECT_RECOMMENDED"],
  REJECT_RECOMMENDED: ["REJECTED", "MANUAL_REVIEW"],
  FAST_TRACK_APPROVED: ["SETTLED"],
  APPROVED: ["SETTLED"],
  AUTO_CLOSED: ["MANUAL_REVIEW"],
};

function LegacyStatus({ claim, act }) {
  const options = LEGACY_NEXT[claim.status] ?? [];
  const [status, setStatus] = useState("");
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [override, setOverride] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!options.length) return null;
  const approving = status === "APPROVED" || status === "FAST_TRACK_APPROVED";
  // The customer withdrew at the no-claim bonus step: the API refuses approval
  // without an explicit override.
  const withdrawn = [...claim.history].reverse().find((h) => h.action === "NCB_DECISION")?.details?.confirm === false;

  const apply = async (e) => {
    e.preventDefault();
    const body = { status, note: note.trim() || undefined };
    if (approving) {
      const amt = parseInt(amount, 10);
      if (Number.isFinite(amt)) body.approved_amount_inr = amt;
      else if (claim.estimated_payable_inr !== null) body.approved_amount_inr = claim.estimated_payable_inr;
      if (withdrawn && override) body.override_withdrawal = true;
    }
    setBusy(true);
    const res = await act(claim.claim_id, () => api.legacyStatus(claim.claim_id, body), `${claim.claim_id} → ${words(status)}`);
    setBusy(false);
    if (res.ok) {
      setStatus("");
      setNote("");
      setAmount("");
      setOverride(false);
    }
  };

  return (
    <Card title="Legacy claim: manual status change">
      <form className="inline-form" onSubmit={apply}>
        <label>
          Next status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Choose…</option>
            {options.map((s) => (
              <option key={s} value={s}>{sentence(s)}</option>
            ))}
          </select>
        </label>
        {approving && (
          <label>
            Approved ₹
            <input inputMode="numeric" value={amount} placeholder={claim.estimated_payable_inr ?? ""} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
          </label>
        )}
        <label className="grow">
          Audit note
          <input type="text" value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {approving && withdrawn && (
          <label className="override">
            <span className="check">
              <input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} />
              Customer withdrew this claim. Override and approve anyway.
            </span>
          </label>
        )}
        <button className="btn teal" disabled={busy || !status}>Apply status</button>
      </form>
    </Card>
  );
}

const DECISIONS = {
  APPROVE: { title: "Approve claim", done: "approved", label: "Decision note" },
  REJECT: { title: "Reject claim (final)", done: "rejected", label: "Reason the customer will see" },
  ESCALATE: { title: "Escalate to senior review", done: "escalated", label: "Why does a senior need to look?" },
};

function DecisionDialog({ claim, decision, initialNote, initialAmount, onClose, submit }) {
  const d = DECISIONS[decision];
  const [amount, setAmount] = useState(initialAmount != null ? String(initialAmount) : "");
  const [version] = useState(claim.version);
  return (
    <ReasonDialog
      title={d.title}
      label={d.label}
      confirmLabel={`Confirm: ${d.title.toLowerCase()}`}
      initial={initialNote}
      onClose={onClose}
      onSubmit={(note) =>
        submit(
          "decision",
          { expected_version: version, decision, note, ...(decision === "APPROVE" && amount !== "" ? { approved_amount_inr: Number(amount) } : {}) },
          `${claim.claim_id} ${d.done}`
        )
      }
    >
      {decision === "APPROVE" && (
        <label>
          Approved amount ₹ (leave blank for the engine payout of {formatINR(claim.estimated_payable_inr)})
          <input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ""))} />
        </label>
      )}
      {decision === "REJECT" && <p className="warn-note">Rejection is final: this claim cannot be reopened.</p>}
    </ReasonDialog>
  );
}

/** Why approval is unavailable, stated from the claim's own fields. */
function blockers(claim) {
  const out = [];
  if (claim.intake_version === 2 && claim.claim_type !== "theft" && claim.assessment_state !== "ACCEPTED") out.push("no accepted garage assessment");
  if (claim.documents.missing.length) out.push("mandatory documents missing");
  if (claim.document_requests.some((r) => r.status !== "ACCEPTED")) out.push("a document request is open or unreviewed");
  if (claim.status === "CUSTOMER_CONFIRMATION_PENDING") out.push("waiting for the customer's no-claim bonus choice");
  return out;
}

const TABS = [["review", "Review"], ["evidence", "Evidence"], ["copilot", "Copilot"], ["history", "History"]];

export function Detail({ claimId, detail: claim, error, meta, act, onClear }) {
  const [tab, setTab] = useState("review");
  const [dialog, setDialog] = useState(null);

  if (!claim)
    return (
      <div className="detail-pane">
        <div className="detail-scroll">
          <button className="btn ghost" onClick={onClear}>← Queue</button>
          {error ? <div className="error-box">{error}</div> : <div className="empty">Loading claim {claimId}…</div>}
        </div>
      </div>
    );

  const can = (a) => claim.allowed_actions.includes(a);
  const submit = (action, body, msg) => act(claim.claim_id, () => api.write(claim.claim_id, action, body), msg);
  const legacy = claim.intake_version !== 2;
  const openRequest = claim.document_requests.find((r) => r.status !== "ACCEPTED");
  const sla = slaState(claim);
  const blocked = isOpen(claim.status) && !can("APPROVE") ? blockers(claim) : [];
  const policy = claim.policy;
  const evidenceAlert = openRequest?.status === "SUBMITTED" || claim.documents.missing.length > 0;
  const money = claim.approved_amount_inr ?? claim.estimated_payable_inr;

  return (
    <div className="detail-pane">
      <header className="detail-head">
        <button className="btn ghost back-btn" onClick={onClear} aria-label="Back to queue">←</button>
        <div className="grow">
          <h2>
            {claim.claim_id} <span className={`status-badge ${STATUS_TONE[claim.status] ?? "st-closed"}`}>{words(claim.status)}</span>
          </h2>
          <div className="meta">
            {policy.holder_first_name} · {policy.vehicle_reg_no} · {claim.claim_type} · {formatDate(claim.incident_date)}
          </div>
          <div className="meta">
            <b>{nextOwner(claim)}</b>
            {sla !== "closed" && (
              <span title={slaReason(claim)}>
                {" · "}
                <span className={`sla-dot sla-${sla}`} />
                B5 {SLA_LABEL[sla].replace("B5 ", "").toLowerCase()}: {slaReason(claim)}
              </span>
            )}
          </div>
        </div>
        <div className="head-money">
          <b>{money === null ? "—" : formatINR(money)}</b>
          <span className="hint">{claim.approved_amount_inr != null ? "approved" : money === null ? "not calculated" : "engine payable"}</span>
        </div>
        <button className="btn ghost close-btn" onClick={onClear}>Close</button>
      </header>

      <div className="tabs" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "active" : ""} onClick={() => setTab(k)}>
            {label}
            {k === "evidence" && evidenceAlert && <i className="tab-dot" title="Needs attention" />}
          </button>
        ))}
      </div>

      <div className="detail-scroll">
        {error && <div className="inline-error">Refresh failed: {error}</div>}

        {tab === "review" && (
          <>
            {openRequest?.status === "SUBMITTED" && (
              <button className="banner" onClick={() => setTab("evidence")}>
                The customer sent the requested documents. Review them →
              </button>
            )}
            <AssessmentWorkspace
              claim={claim}
              meta={meta}
              submit={submit}
              can={can}
              engine={
                <Card title="Insurance engine" aside="Authoritative calculation">
                  <Payout claim={claim} />
                  {claim.engine && (
                    <p className="engine-rec">
                      <b>
                        {claim.engine.status === "FAST_TRACK_APPROVED"
                          ? "Fast-track eligible (recommendation only; your review is still required)"
                          : `Rule ${claim.engine.rule}: ${words(claim.engine.status)}`}
                      </b>
                      <span className="sub">{claim.engine.reason}</span>
                    </p>
                  )}
                  {claim.flags.map((f) => (
                    <div key={f.flag} className={`flag-line ${HOT_FLAGS.has(f.flag) ? "hot" : ""}`}>
                      <span className="fname">{sentence(f.flag)}</span>
                      <span>{f.meaning}</span>
                    </div>
                  ))}
                </Card>
              }
            />

            <Card title="Claim facts">
              <p className="quote">“{claim.description}”</p>
              <KV
                rows={[
                  ["Policy", policy.policy_no],
                  ["Vehicle", policy.vehicle_make_model],
                  ["IDV", formatINR(policy.idv_inr)],
                  ["Policy period", `${formatDate(policy.start_date)} → ${formatDate(policy.end_date)}`],
                  ["Active on incident", policy.active_on_incident_date ? "Yes" : "No"],
                  ["Zero-dep add-on", policy.zero_dep_addon ? "Yes" : "No"],
                  ["NCB %", policy.ncb_percent],
                  ["Chosen garage", claim.claim_type === "theft" ? "Not applicable" : claim.garage?.name],
                  ["Assessment", ASSESSMENT_LABEL[claim.assessment_state]],
                  ["Cause", claim.declarations?.cause],
                  ["Valid licence", claim.declarations?.driver_had_valid_licence ? "Yes" : "No"],
                  ["Alcohol involved", claim.declarations?.alcohol_involved ? "Yes" : "No"],
                  ["Commercial use", claim.declarations?.commercial_use ? "Yes" : "No"],
                ]}
              />
              {legacy && claim.estimate.length > 0 && (
                <>
                  <h4>Estimate on file</h4>
                  <table className="est">
                    <tbody>
                      {claim.estimate.map((l) => (
                        <tr key={l.line_no}>
                          <td>{l.item}</td>
                          <td>{sentence(l.part_type)}</td>
                          <td className="num">{formatINR(l.amount_inr)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </Card>
            {legacy && <LegacyStatus claim={claim} act={act} />}
          </>
        )}

        {tab === "evidence" && <DocumentsPanel claim={claim} meta={meta} submit={submit} can={can} onRequest={() => setDialog({ type: "request" })} />}

        {/* Stays mounted so the conversation survives tab switches. */}
        <div hidden={tab !== "copilot"}>
          <Copilot claim={claim} onPropose={setDialog} />
        </div>

        {tab === "history" && (
          <>
            <Card title={`Audit history (${claim.history.length})`}>
              <ul className="timeline">
                {[...claim.history].reverse().map((h, i) => (
                  <li key={i}>
                    <span className="when">{formatDateTime(h.occurred_at)}</span>
                    <span className={`actor actor-${h.actor}`}>{h.actor}</span>
                    <span className="what">
                      <strong>{sentence(h.action)}</strong>
                      {h.to_status && h.from_status !== h.to_status ? ` → ${words(h.to_status)}` : ""}
                      {h.note && <span className="note"> · {h.note}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card title={`Notifications (${claim.notifications.length})`}>
              <ul className="timeline">
                {claim.notifications.map((n) => (
                  <li key={n.id}>
                    <span className="when">{formatDateTime(n.created_at)}</span>
                    <span className="actor">{sentence(n.recipient)}</span>
                    <span className="what">{n.message}</span>
                  </li>
                ))}
              </ul>
              {!claim.notifications.length && <p className="hint">Nothing sent yet.</p>}
            </Card>
          </>
        )}
      </div>

      <footer className="action-bar">
        {blocked.length > 0 && <span className="blocked">Approval blocked: {blocked.join("; ")}.</span>}
        <div className="row-actions">
          {can("ADD_NOTE") && <button className="btn ghost" onClick={() => setDialog({ type: "note", version: claim.version })}>Add note</button>}
          {can("REQUEST_DOCUMENTS") && !legacy && <button className="btn ghost" onClick={() => setDialog({ type: "request" })}>Request documents</button>}
          {can("ESCALATE") && claim.status !== "SENIOR_REVIEW" && <button className="btn ghost" onClick={() => setDialog({ type: "decision", decision: "ESCALATE" })}>Escalate</button>}
          {can("REJECT") && <button className="btn ghost danger" onClick={() => setDialog({ type: "decision", decision: "REJECT" })}>Reject</button>}
          {isOpen(claim.status) && <button className="btn teal" disabled={!can("APPROVE")} onClick={() => setDialog({ type: "decision", decision: "APPROVE" })}>Approve</button>}
          {!isOpen(claim.status) && <span className="hint">Claim is {words(claim.status)}: no further decisions.</span>}
        </div>
      </footer>

      {dialog?.type === "request" && <RequestDialog claim={claim} meta={meta} initialReason={dialog.reason} submit={submit} onClose={() => setDialog(null)} />}
      {dialog?.type === "decision" && <DecisionDialog claim={claim} decision={dialog.decision} initialNote={dialog.note} initialAmount={dialog.amount} submit={submit} onClose={() => setDialog(null)} />}
      {dialog?.type === "note" && (
        <ReasonDialog title="Add an internal note" label="Note (audited)" confirmLabel="Add note" onClose={() => setDialog(null)}
          onSubmit={(note) => submit("notes", { expected_version: dialog.version, note }, "Note added")} />
      )}
    </div>
  );
}
