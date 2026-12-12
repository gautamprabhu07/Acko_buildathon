import React, { useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { formatINR, sentence } from "./format.js";

const SUGGESTIONS = [
  "Review the garage assessment",
  "Explain the difference between estimate and payable amount",
  "Identify missing evidence",
  "Explain the risk flags",
  "Draft a request for additional documents",
  "Recommend the next decision",
];

const DECISION_META = {
  APPROVE: { label: "Approve", tone: "good", needs: "APPROVE" },
  REJECT_RECOMMENDED: { label: "Recommend rejection", tone: "bad", needs: "REJECT" },
  ESCALATE: { label: "Escalate", tone: "warn", needs: "ESCALATE" },
  NEED_MORE_INFO: { label: "Need more information", tone: "warn", needs: "REQUEST_DOCUMENTS" },
};

/** Only **bold** is interpreted; everything else stays plain text. */
const rich = (text) => text.replace(/^#{1,6}\s+/gm, "").replaceAll("`", "").split("**").map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));

function ToolTrace({ calls }) {
  if (!calls?.length) return null;
  return (
    <details className="ai-trace">
      <summary>
        Agent trace — {calls.length} tool call{calls.length > 1 ? "s" : ""}
      </summary>
      {calls.map((c, i) => (
        <div key={i} className={`ai-call ${c.ok ? "" : "fail"}`}>
          <div className="ai-call-head">
            <span className={`ai-dot ${c.ok ? "ok" : "fail"}`} />
            <span className="ai-call-name">
              #{c.step ?? i + 1} {c.tool}
            </span>
            <span className="ai-call-ms">{c.ms != null ? `${c.ms} ms` : ""}</span>
          </div>
          <pre className="ai-call-pre">{JSON.stringify(c.arguments, null, 1)}</pre>
          <pre className="ai-call-pre result">{c.result}</pre>
        </div>
      ))}
    </details>
  );
}

/**
 * Reviewer copilot (Level 3B, V2). It never writes: "Review and apply" only
 * opens the officer's own confirmation dialog, pre-filled. A recommendation is
 * bound to the claim version it was made for and dropped when that changes.
 * The parent remounts this per claim, so nothing carries across claims.
 */
export function Copilot({ claim, onPropose }) {
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null); // {message, question}
  const [input, setInput] = useState("");
  const [rec, setRec] = useState(null); // {…recommendation, version}
  const [draft, setDraft] = useState("");
  const [stale, setStale] = useState(false);
  const [status, setStatus] = useState(null);
  const versionRef = useRef(claim.version);
  const threadRef = useRef(null);
  versionRef.current = claim.version;

  useEffect(() => {
    api.aiStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    if (rec && rec.version !== claim.version) {
      setRec(null);
      setDraft("");
      setStale(true);
    }
  }, [claim.version, rec]);

  useEffect(() => {
    threadRef.current?.scrollTo({ top: threadRef.current.scrollHeight });
  }, [turns, busy]);

  const send = async (question, history = turns) => {
    if (!question || busy) return;
    const messages = [...history.map((t) => ({ role: t.role, content: t.content })), { role: "user", content: question }];
    setTurns([...history, { role: "user", content: question }]);
    setInput("");
    setFailure(null);
    setStale(false);
    setRec(null);
    setBusy(true);
    try {
      const res = await api.aiReview(claim.claim_id, messages);
      setTurns((ts) => [
        ...ts,
        { role: "assistant", content: res.message || "No answer text was returned.", tool_calls: res.tool_calls ?? [], none: !res.recommendation },
      ]);
      if (res.recommendation) {
        if (res.claim_version !== versionRef.current) setStale(true);
        else {
          setRec({ ...res.recommendation, version: res.claim_version });
          setDraft(res.recommendation.customer_message ?? "");
        }
      }
    } catch (e) {
      setFailure({ message: e.message, question });
    } finally {
      setBusy(false);
    }
  };

  const meta = rec && DECISION_META[rec.decision];
  const allowed = meta && claim.allowed_actions.includes(meta.needs);
  const apply = () => {
    if (rec.version !== claim.version || !allowed) return;
    if (rec.decision === "NEED_MORE_INFO") onPropose({ type: "request", reason: draft });
    else if (rec.decision === "APPROVE") onPropose({ type: "decision", decision: "APPROVE", note: rec.rationale, amount: rec.approve_amount_inr });
    else if (rec.decision === "ESCALATE") onPropose({ type: "decision", decision: "ESCALATE", note: rec.rationale });
    else onPropose({ type: "decision", decision: "REJECT", note: draft });
  };
  const theft = claim.claim_type === "theft";
  const incomplete =
    claim.payout_state === "PENDING_ASSESSMENT" ||
    claim.documents.missing.length > 0 ||
    (claim.intake_version === 2 && !theft && claim.assessment_state !== "ACCEPTED");

  return (
    <section className="card ai-card">
      <h3>
        <span>AI review copilot</span>
        <span className="card-aside">Suggestions only · you decide</span>
      </h3>
      <div className="body ai-body">
        {status && !status.ok && <div className="warn-note">AI is not configured on this server. Requests will fail until it is.</div>}
        {incomplete && <p className="warn-note">The evidence for this claim is incomplete (assessment or documents). Treat any answer as provisional.</p>}
        <div className="ai-thread" ref={threadRef} aria-live="polite">
          {turns.map((t, i) => (
            <div key={i} className={`ai-msg ${t.role}`}>
              <div className="ai-msg-text">{t.role === "assistant" ? rich(t.content) : t.content}</div>
              <ToolTrace calls={t.tool_calls} />
              {t.none && <div className="hint">No recommendation was submitted for this question.</div>}
            </div>
          ))}
          {busy && <div className="ai-msg assistant typing">Investigating…</div>}
        </div>

        {failure && (
          <div className="ai-error" role="alert">
            <span>{failure.message}</span>
            <button className="btn ghost" disabled={busy} onClick={() => send(failure.question, turns.slice(0, -1))}>
              Retry
            </button>
          </div>
        )}

        <div className="ai-suggest">
          {SUGGESTIONS.filter((s) => !theft || !/garage|estimate and payable/.test(s)).map((s) => (
            <button key={s} className="chip" onClick={() => send(s)} disabled={busy}>
              {s}
            </button>
          ))}
        </div>

        <form className="ai-input" onSubmit={(e) => { e.preventDefault(); send(input.trim()); }}>
          <input type="text" aria-label="Ask the copilot" placeholder="Ask about this claim" value={input} onChange={(e) => setInput(e.target.value)} disabled={busy} />
          <button className="btn teal" disabled={busy || !input.trim()}>Ask</button>
        </form>

        {stale && <div className="warn-note">The claim changed, so the earlier recommendation was cleared. Ask again.</div>}

        {rec && (
          <div className={`ai-rec tone-${meta?.tone ?? "warn"}`}>
            <div className="ai-rec-head">
              <strong>AI suggests: {meta?.label ?? sentence(rec.decision)}</strong>
              {rec.approve_amount_inr != null && <span>{formatINR(rec.approve_amount_inr)}</span>}
            </div>
            <div className="ai-rec-why">{rec.rationale}</div>
            {rec.evidence?.length > 0 ? (
              <ul className="ai-evidence">{rec.evidence.map((e, i) => <li key={i}>{e}</li>)}</ul>
            ) : (
              <p className="warn-note">No supporting evidence was listed. Do not rely on this suggestion.</p>
            )}
            {rec.clause_refs?.length > 0 && (
              <div className="ai-clauses">
                Clauses: {rec.clause_refs.map((c) => <span key={c} className="doc-tag">{c}</span>)}
              </div>
            )}
            {rec.missing_info?.length > 0 && <div className="ai-missing">Still unknown: {rec.missing_info.join(" · ")}</div>}
            <div className="ai-draft">
              <label htmlFor="draft">Customer message draft (editable; nothing is sent from here)</label>
              <textarea id="draft" rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} />
            </div>
            <div className="ai-rec-actions">
              <button className="btn teal" onClick={apply} disabled={!allowed || busy}>
                {rec.decision === "NEED_MORE_INFO" ? "Edit and request documents" : "Review and apply"}
              </button>
              <button className="btn ghost" onClick={() => setRec(null)}>Dismiss</button>
              {!allowed && <span className="ai-confirm-note">This action isn't available on the claim right now.</span>}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
