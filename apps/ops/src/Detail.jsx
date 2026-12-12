import React, { useMemo, useState } from "react";
import { api } from "./api.js";
import { Copilot } from "./Copilot.jsx";
import {
  formatINR,
  parseIST,
  formatDate,
  formatDateTime,
  ageLabel,
  slaState,
  slaReason,
  SLA_LABEL,
} from "./format.js";

const STATUS_TONE = {
  DOCS_PENDING: "st-open",
  MANUAL_REVIEW: "st-progress",
  SENIOR_REVIEW: "st-open",
  CUSTOMER_CONFIRMATION_PENDING: "st-open",
  REJECT_RECOMMENDED: "st-open",
  FAST_TRACK_APPROVED: "st-good",
  APPROVED: "st-good",
  SETTLED: "st-good",
  REJECTED: "st-bad",
  AUTO_CLOSED: "st-closed",
};

const HOT_FLAGS = new Set(["POLICY_INACTIVE", "EXCLUSION", "TOTAL_LOSS_CANDIDATE"]);

// Sensible next actions per current status (transitions the API accepts).
const NEXT_ACTIONS = {
  DOCS_PENDING: ["MANUAL_REVIEW", "AUTO_CLOSED"],
  MANUAL_REVIEW: ["APPROVED", "FAST_TRACK_APPROVED", "SENIOR_REVIEW", "REJECT_RECOMMENDED", "CUSTOMER_CONFIRMATION_PENDING", "DOCS_PENDING"],
  SENIOR_REVIEW: ["APPROVED", "REJECT_RECOMMENDED", "MANUAL_REVIEW", "CUSTOMER_CONFIRMATION_PENDING"],
  CUSTOMER_CONFIRMATION_PENDING: ["MANUAL_REVIEW", "REJECT_RECOMMENDED"],
  REJECT_RECOMMENDED: ["REJECTED", "MANUAL_REVIEW"],
  REJECTED: [],
  FAST_TRACK_APPROVED: ["SETTLED"],
  APPROVED: ["SETTLED"],
  SETTLED: [],
  AUTO_CLOSED: ["MANUAL_REVIEW"],
};

function Card({ title, children, bodyClass = "" }) {
  return (
    <section className="card">
      <h3>{title}</h3>
      <div className={`body ${bodyClass}`}>{children}</div>
    </section>
  );
}

function KV({ rows }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Payout visualization from the engine's actual breakdown (payout.js):
 * a compact waterfall — gross estimate → depreciation → deductible → IDV cap
 * → payable — plus per-line bars when line data exists. Renders only real data.
 */
function PayoutViz({ payout, estimateTotal }) {
  const b = payout?.breakdown;
  if (!b) return null;

  const rows = [];
  if (b.method === "theft") {
    rows.push(["IDV", b.idv_inr], ["Deductible", -(b.deductible_inr ?? 0)]);
  } else {
    rows.push(
      ["Gross estimate", b.gross_estimate_inr ?? estimateTotal],
      ["Depreciation", -(b.total_depreciation_inr ?? 0)],
      ["Deductible", -(b.deductible_inr ?? 0)]
    );
  }

  const max = Math.max(...rows.map(([, v]) => Math.abs(v)), b.estimated_payable_inr ?? 0, 1);

  return (
    <div className="waterfall">
      {rows.map(([label, v]) => (
        <div key={label} className="wf-row">
          <span className="wf-label">{label}</span>
          <span className="wf-track">
            <span
              className={`wf-bar ${v < 0 ? "neg" : "pos"}`}
              style={{ width: `${(Math.abs(v) / max) * 100}%` }}
            />
          </span>
          <span className="wf-amt">{v < 0 ? `− ${formatINR(-v)}` : formatINR(v)}</span>
        </div>
      ))}
      {b.capped_by_idv && (
        <div className="wf-note">Capped by the policy IDV ({formatINR(b.idv_inr)}).</div>
      )}
      <div className="wf-row wf-total">
        <span className="wf-label">Estimated payable</span>
        <span className="wf-track">
          <span className="wf-bar final" style={{ width: `${((b.estimated_payable_inr ?? 0) / max) * 100}%` }} />
        </span>
        <span className="wf-amt">{formatINR(b.estimated_payable_inr)}</span>
      </div>
      {b.note && <div className="wf-note">{b.note}</div>}
      {(b.lines ?? []).length > 0 && (
        <div className="wf-lines">
          {b.lines.map((l, i) => (
            <div key={i} className="wf-row" title={`${l.item} · ${l.part_type}`}>
              <span className="wf-label">{l.item}</span>
              <span className="wf-track">
                <span
                  className="wf-bar line"
                  style={{ width: `${((l.payable_inr ?? 0) / max) * 100}%` }}
                />
              </span>
              <span className="wf-amt">{formatINR(l.payable_inr)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StatusPanel({ detail, inSync, onAct }) {
  const [status, setStatus] = useState("");
  const [note, setNote] = useState("");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  const claim = detail;
  const options = NEXT_ACTIONS[claim.status] ?? [];
  const tri = claim.triage ?? {};
  const approving = status === "APPROVED" || status === "FAST_TRACK_APPROVED";
  // Authoritative payout: the backend's breakdown value when present, else the
  // cached triage estimate. Same source the payout card displays.
  const authoritativePayable = claim.payout?.breakdown?.estimated_payable_inr ?? tri.estimated_payable_inr;
  const disabled = busy || !inSync;

  const submitStatus = async () => {
    if (!status || !inSync) return;
    setBusy(true);
    setErr(null);
    const body = { status, note: note.trim() || undefined };
    if (approving) {
      const amt = parseInt(amount, 10);
      if (Number.isFinite(amt)) body.approved_amount_inr = amt;
      else if ((authoritativePayable ?? null) !== null) body.approved_amount_inr = authoritativePayable;
    }
    const ok = await onAct(
      () => api.changeStatus(claim.claim_id, body),
      `${claim.claim_id} → ${status.replaceAll("_", " ")}`
    );
    setBusy(false);
    if (ok) {
      setStatus("");
      setNote("");
      setAmount("");
    } else {
      setErr("The transition was rejected. Check the note/amount and the current status.");
    }
  };

  const submitNote = async () => {
    if (!note.trim() || !inSync) return;
    setBusy(true);
    const ok = await onAct(() => api.addNote(claim.claim_id, note.trim()), "Note added to the timeline");
    setBusy(false);
    if (ok) setNote("");
  };

  return (
    <div className="action-bar" title={inSync ? undefined : "Actions disabled while another claim loads"}>
      <div className="field">
        <label>Change status</label>
        <select value={status} onChange={(e) => setStatus(e.target.value)} disabled={disabled}>
          <option value="">{options.length ? "Choose next status…" : "No transition available"}</option>
          {options.map((s) => (
            <option key={s} value={s}>
              {s.replaceAll("_", " ")}
            </option>
          ))}
        </select>
      </div>
      {approving && (
        <div className="field">
          <label>Approved amount ₹</label>
          <input
            inputMode="numeric"
            placeholder={authoritativePayable != null ? String(authoritativePayable) : "0"}
            value={amount}
            onChange={(e) => setAmount(e.target.value.replace(/[^0-9]/g, ""))}
          />
        </div>
      )}
      <div className="field">
        <label>Note (audited)</label>
        <input
          type="text"
          placeholder="Why? e.g. verified estimate with garage"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && inSync && (status ? submitStatus() : submitNote())}
        />
      </div>
      <button className="btn teal" onClick={submitStatus} disabled={disabled || !status}>
        Apply status
      </button>
      <button className="btn ghost" onClick={submitNote} disabled={disabled || !note.trim()}>
        Add note only
      </button>
      {err && <span className="field-error">{err}</span>}
    </div>
  );
}

export function Detail({ detail, error, selectedId, meta, onAct, onClear }) {
  const docLabels = meta?.document_labels ?? {};
  const history = useMemo(() => detail?.history ?? [], [detail]);
  const notifications = detail?.notifications ?? [];

  if (error) {
    return (
      <div className="detail-pane">
        <div className="error-box">
          <div>{error}</div>
          <button className="btn" onClick={onClear}>
            ← Back to queue
          </button>
        </div>
      </div>
    );
  }
  if (!selectedId) {
    return (
      <div className="detail-pane empty">
        <div className="placeholder">
          <div className="big">☰</div>
          <div>Select a claim from the queue to open the review workspace.</div>
          <div style={{ fontSize: 12 }}>Press / to search. The full claim record opens here.</div>
        </div>
      </div>
    );
  }
  if (!detail) {
    return (
      <div className="detail-pane">
        <div className="placeholder">Loading claim {selectedId}…</div>
      </div>
    );
  }

  // Actions must only ever target the claim whose full record is loaded:
  // while selectedId ≠ detail (a different claim is loading), disable them.
  const inSync = detail != null && detail.claim_id === selectedId;

  const { policy, garage, estimate, triage, payout } = detail;
  const sla = slaState(detail);
  // Ops detail returns `documents` as a flat submitted array; the required set
  // comes from meta (B1 document table), missing from triage.
  const submitted = Array.isArray(detail.documents) ? detail.documents : detail.documents?.submitted ?? [];
  const required =
    meta?.required_documents?.[detail.claim_type] ??
    [...new Set([...submitted, ...(triage?.missing_documents ?? [])])];
  const missing = triage?.missing_documents ?? required.filter((d) => !submitted.includes(d));
  const estTotal = (estimate ?? []).reduce((s, l) => s + (l.amount_inr ?? 0), 0);
  // A fresh breakdown is more accurate than the cached triage estimate.
  const payable = payout?.breakdown?.estimated_payable_inr ?? triage?.estimated_payable_inr;
  const hasBreakdown = payout?.breakdown != null;

  return (
    <div className="detail-pane">
      <div className="detail-scroll">
        <div className="detail-head">
          <button className="btn ghost back-btn" onClick={onClear}>
            ← Queue
          </button>
          <div className="grow">
            <h2>
              {detail.claim_id}{" "}
              <span className={`status-badge ${STATUS_TONE[detail.status] ?? "st-closed"}`}>
                {detail.status.replaceAll("_", " ")}
              </span>
            </h2>
            <div className="meta">
              {detail.claim_type} · incident {formatDate(detail.incident_date)} · reported{" "}
              {formatDateTime(detail.reported_at)} ({ageLabel(detail.reported_at)} ago) ·{" "}
              <span className={`sla-dot sla-${sla}`} title={slaReason(detail)} />{" "}
              <span title={slaReason(detail)}>{SLA_LABEL[sla]}</span> · {detail.reminders_sent ?? 0} reminders
            </div>
            <div className="meta sla-reason">{slaReason(detail)}</div>
          </div>
        </div>

        <Card title="Payout">
          <div className="payout-line">
            {payable != null ? (
              <span className="amt">{formatINR(payable)}</span>
            ) : (
              <span className="amt payout-pending-big">Pending</span>
            )}
            <span>{payable != null ? "engine estimate" : "— engine has not computed a payout yet"}</span>
            {detail.approved_amount_inr != null && (
              <>
                <span className="amt" style={{ color: "var(--teal)" }}>
                  {formatINR(detail.approved_amount_inr)}
                </span>
                <span>approved</span>
              </>
            )}
          </div>
          {hasBreakdown ? (
            <PayoutViz payout={payout} estimateTotal={estTotal} />
          ) : (
            <div className="wf-note">
              {payable === 0
                ? "Computed payout is ₹0 (depreciation/deductible offset the estimate)."
                : "Line-by-line breakdown appears here once the engine computes it."}
            </div>
          )}
        </Card>

        <Card title={`Routing — ${triage?.rule ? `rule ${triage.rule}` : "not triaged"}`}>
          <div className="triage-box">
            {triage?.reason ? (
              <div className="reason">{triage.reason}</div>
            ) : (
              <div className="reason muted">
                The triage engine has not assigned a rule to this claim yet.
              </div>
            )}
            {(triage?.flags ?? []).length > 0 && (
              <div style={{ marginTop: 6 }}>
                {triage.flags.map((f) => (
                  <div key={f.flag} className={`flag-line ${HOT_FLAGS.has(f.flag) ? "hot" : ""}`}>
                    <span className="fname">{f.flag.replaceAll("_", " ")}</span>
                    <span>{f.meaning ?? ""}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>

        <Card title="Documents">
          <div className="doc-list">
            {required.map((d) => {
              const have = submitted.includes(d);
              return (
                <span key={d} className={`doc-tag ${have ? "have" : "missing"}`}>
                  {have ? "✓ " : "✗ "}
                  {docLabels[d] ?? d}
                </span>
              );
            })}
            {required.length === 0 && <span className="sub">No document requirements on record.</span>}
          </div>
          {missing.length > 0 && (
            <div style={{ marginTop: 8, fontSize: 12.5, color: "var(--warn)" }}>
              Waiting on {missing.length} document{missing.length > 1 ? "s" : ""}. Reminders fire per B5
              (72h apart, 3 max); the claim auto-closes 15 days after filing if nothing arrives.
            </div>
          )}
        </Card>

        <Card title="Policy & vehicle">
          <KV
            rows={[
              ["Policy", policy?.policy_no],
              ["Holder", policy?.holder_first_name],
              ["City", policy?.city],
              ["Vehicle", policy ? `${policy.vehicle_make_model}` : "—"],
              ["Reg no", policy?.vehicle_reg_no],
              ["IDV", formatINR(policy?.idv_inr)],
              ["Policy period", policy ? `${formatDate(policy.start_date)} → ${formatDate(policy.end_date)}` : "—"],
              ["Active on incident", policy?.active_on_incident_date ? "Yes" : "NO — check M-7"],
              ["Zero-dep add-on", policy?.zero_dep_addon ? "Yes" : "No"],
              ["NCB %", policy?.ncb_percent ?? "—"],
              ["First registered", policy?.first_registration_date ? formatDate(policy.first_registration_date) : "—"],
            ]}
          />
        </Card>

        <Card title="Garage & declarations">
          <KV
            rows={[
              ["Garage", garage?.name],
              ["City", garage?.city],
              ["Network", garage?.network ? "Network (cashless)" : "Non-network (reimbursement)"],
              ["Cause", detail.declarations?.cause ?? "—"],
              ["Valid licence", detail.declarations?.driver_had_valid_licence ? "Yes" : "NO"],
              ["Alcohol involved", detail.declarations?.alcohol_involved ? "YES" : "No"],
              ["Commercial use", detail.declarations?.commercial_use ? "YES" : "No"],
            ]}
          />
          {detail.description && (
            <p style={{ margin: "8px 0 0", fontSize: 12.5, color: "var(--navy-soft)" }}>
              “{detail.description}”
            </p>
          )}
        </Card>

        <Card title={`Estimate — ${formatINR(estTotal)} gross`} bodyClass="p0">
          {(estimate ?? []).length === 0 ? (
            <div className="body">No estimate lines on file.</div>
          ) : (
            <table className="est">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Item</th>
                  <th>Part type</th>
                  <th className="num">Amount ₹</th>
                </tr>
              </thead>
              <tbody>
                {estimate.map((l) => (
                  <tr key={l.line_no}>
                    <td>{l.line_no}</td>
                    <td>{l.item}</td>
                    <td>{l.part_type}</td>
                    <td className="num">{(l.amount_inr ?? 0).toLocaleString("en-IN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card title={`Audit history — ${history.length} entries`} bodyClass="p0">
          {history.length === 0 ? (
            <div className="body">No history yet.</div>
          ) : (
            <ul className="timeline">
              {[...history].reverse().map((h, i) => (
                <li key={i}>
                  <span className="when">{formatDateTime(h.occurred_at)}</span>
                  <span className={`actor actor-${h.actor}`}>{h.actor}</span>
                  <span className="what">
                    <strong>{h.action.replaceAll("_", " ")}</strong>
                    {h.from_status && h.to_status
                      ? ` — ${h.from_status.replaceAll("_", " ")} → ${h.to_status.replaceAll("_", " ")}`
                      : h.to_status
                        ? ` — → ${h.to_status.replaceAll("_", " ")}`
                        : ""}
                    {h.note ? <span className="note"> · {h.note}</span> : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title={`Customer notifications — ${notifications.length}`} bodyClass="p0">
          {notifications.length === 0 ? (
            <div className="body">Nothing sent yet.</div>
          ) : (
            <ul className="timeline">
              {notifications.map((n) => (
                <li key={n.id}>
                  <span className="when">{formatDateTime(n.created_at)}</span>
                  <span className="actor actor-SYSTEM">{n.template}</span>
                  <span className="what">{n.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {/* Level 3B copilot: only claims the review agent investigates. */}
        {["MANUAL_REVIEW", "SENIOR_REVIEW"].includes(detail.status) && (
          <Copilot claimId={detail.claim_id} inSync={inSync} onAct={onAct} />
        )}
      </div>

      <StatusPanel detail={detail} inSync={inSync} onAct={onAct} />
    </div>
  );
}
