import React, { useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { formatINR } from "./format.js";

const SUGGESTIONS = ["Review this claim", "Explain the payout", "Draft customer message"];

const DECISION_META = {
  APPROVE: { label: "Approve", tone: "good" },
  REJECT_RECOMMENDED: { label: "Recommend rejection", tone: "bad" },
  ESCALATE: { label: "Escalate", tone: "warn" },
  NEED_MORE_INFO: { label: "Need more info", tone: "warn" },
};

// How a recommendation maps onto transitions the ops API already accepts.
// The officer still confirms before anything is applied (StatusPanel rules).
const DECISION_ACTION = {
  APPROVE: {
    status: "APPROVED",
    label: "Apply approval",
    body: (rec) => ({
      status: "APPROVED",
      approved_amount_inr: rec.approve_amount_inr,
      note: rec.rationale,
    }),
    describe: (rec) =>
      `Set status to APPROVED with amount ${formatINR(rec.approve_amount_inr)} and record the AI rationale as a note`,
  },
  REJECT_RECOMMENDED: {
    status: "REJECT_RECOMMENDED",
    label: "Apply rejection",
    body: (rec) => ({ status: "REJECT_RECOMMENDED", note: rec.rationale }),
    describe: () => "Set status to REJECT RECOMMENDED and record the AI rationale as a note",
  },
  ESCALATE: {
    status: "SENIOR_REVIEW",
    label: "Escalate to senior review",
    body: (rec) => ({ status: "SENIOR_REVIEW", note: rec.rationale }),
    describe: () => "Set status to SENIOR REVIEW and record the AI rationale as a note",
  },
  NEED_MORE_INFO: {
    status: "DOCS_PENDING",
    label: "Back to docs pending",
    body: (rec) => ({ status: "DOCS_PENDING", note: rec.rationale }),
    describe: () => "Set status to DOCS PENDING and record the AI rationale as a note",
  },
};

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
 * Level 3B AI reviewer copilot. Mounted inside the detail pane for
 * MANUAL_REVIEW / SENIOR_REVIEW claims only. All state is keyed to the claim:
 * switching claims resets the conversation (the effect on claimId), and
 * `inSync` disables every consequential action while a different claim loads.
 */
export function Copilot({ claimId, inSync, onAct }) {
  const [turns, setTurns] = useState([]); // {role, content, tool_calls?, recommendation?}
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [input, setInput] = useState("");
  const [draft, setDraft] = useState(""); // editable customer message
  const [dismissed, setDismissed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lastQuestion, setLastQuestion] = useState(null);
  const scrollRef = useRef(null);
  const lastRecRef = useRef(null);

  // Conversation, recommendation and draft are bound to this claim only.
  useEffect(() => {
    setTurns([]);
    setError(null);
    setDraft("");
    setDismissed(false);
    setCopied(false);
    setLastQuestion(null);
    lastRecRef.current = null;
  }, [claimId]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [turns, busy]);

  const rec = dismissed ? null : lastRecRef.current;

  const send = async (text) => {
    const question = (text ?? input).trim();
    if (!question || busy) return;
    setInput("");
    setError(null);
    // The API expects the full conversation including the new user turn.
    const history = [...turns.map((t) => ({ role: t.role, content: t.content })), { role: "user", content: question }];
    setTurns((ts) => [...ts, { role: "user", content: question }]);
    setBusy(true);
    try {
      const res = await api.aiReview(claimId, history);
      setTurns((ts) => [
        ...ts,
        {
          role: "assistant",
          content: res.message,
          tool_calls: res.tool_calls ?? [],
          recommendation: res.recommendation ?? null,
        },
      ]);
      if (res.recommendation) {
        lastRecRef.current = res.recommendation;
        setDismissed(false);
        if (res.recommendation.customer_message) setDraft(res.recommendation.customer_message);
      }
    } catch (e) {
      setError(e.message);
      setLastQuestion(question);
      setTurns((ts) => ts.slice(0, ts.length)); // keep history; retry re-sends the question
    } finally {
      setBusy(false);
    }
  };

  const accept = async (decision) => {
    if (!rec || !inSync) return;
    const act = DECISION_ACTION[decision];
    const amount =
      decision === "APPROVE" && rec.approve_amount_inr != null ? ` for ${formatINR(rec.approve_amount_inr)}` : "";
    const ok = window.confirm(
      `Apply the AI recommendation to ${claimId}?\n\n` +
        `${act.describe(rec)}.\n\nThis is a real status change through the ops API and will appear in the audit trail.`
    );
    if (!ok) return;
    const done = await onAct(
      () => api.changeStatus(claimId, act.body(rec)),
      `${claimId}: ${act.status.replaceAll("_", " ")} applied from the AI recommendation${amount}`
    );
    if (done) setDismissed(true);
  };

  const copyDraft = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // clipboard unavailable — the textarea is still selectable manually
    }
  };

  return (
    <section className="card ai-card">
      <h3>
        AI review copilot{" "}
        <span className="ai-badge" title="Read-only investigation; recommendations apply only after your confirmation">
          assistant
        </span>
      </h3>
      <div className="body ai-body">
        <div className="ai-thread" ref={scrollRef}>
          {turns.length === 0 && !busy && (
            <div className="ai-empty">
              <p>
                Ask the copilot to investigate this claim with read-only tools. It can pull the
                claim bundle, policy history, payout breakdown, flags and the rulebook — and draft
                a recommendation for you to confirm or dismiss.
              </p>
              <div className="ai-suggest">
                {SUGGESTIONS.map((s) => (
                  <button key={s} className="btn ghost" onClick={() => send(s)} disabled={busy}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          )}
          {turns.map((t, i) =>
            t.role === "user" ? (
              <div key={i} className="ai-msg user">
                {t.content}
              </div>
            ) : (
              <div key={i} className="ai-msg assistant">
                <div className="ai-msg-text">{t.content}</div>
                <ToolTrace calls={t.tool_calls} />
              </div>
            )
          )}
          {busy && <div className="ai-msg assistant typing">Investigating… (the agent is running tools)</div>}
        </div>

        {error && (
          <div className="ai-error">
            <span>{error}</span>
            <button className="btn ghost" onClick={() => send(lastQuestion)}>
              Retry
            </button>
          </div>
        )}

        {rec && (
          <div className={`ai-rec tone-${DECISION_META[rec.decision]?.tone ?? "warn"}`}>
            <div className="ai-rec-head">
              <strong>Proposed decision: {DECISION_META[rec.decision]?.label ?? rec.decision}</strong>
              {rec.approve_amount_inr != null && <span className="amt">{formatINR(rec.approve_amount_inr)}</span>}
            </div>
            <div className="ai-rec-why">{rec.rationale}</div>
            <ul className="ai-evidence">
              {rec.evidence.map((e, i) => (
                <li key={i}>{e}</li>
              ))}
            </ul>
            {(rec.clause_refs ?? []).length > 0 && (
              <div className="ai-clauses">
                {rec.clause_refs.map((c) => (
                  <span key={c} className="doc-tag have">
                    {c}
                  </span>
                ))}
              </div>
            )}
            {rec.decision === "NEED_MORE_INFO" && (rec.missing_info ?? []).length > 0 && (
              <div className="ai-missing">
                Missing: {rec.missing_info.join(" · ")}
              </div>
            )}
            <div className="ai-rec-actions">
              {DECISION_ACTION[rec.decision] && (
                <button className="btn teal" onClick={() => accept(rec.decision)} disabled={busy || !inSync}
                  title={inSync ? undefined : "Disabled while another claim loads"}>
                  {DECISION_ACTION[rec.decision].label}
                </button>
              )}
              <button className="btn ghost" onClick={() => setDismissed(true)} disabled={busy}>
                Dismiss
              </button>
              <span className="ai-confirm-note">
                Applying changes the claim status through the ops API — always confirmed by you.
              </span>
            </div>
          </div>
        )}

        {draft && (
          <div className="ai-draft">
            <label>Draft customer message (editable — copy, then send via the note or your own channel)</label>
            <textarea
              rows={4}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="The copilot's customer message draft appears here when it proposes a decision."
            />
            <div className="ai-draft-actions">
              <button className="btn ghost" onClick={copyDraft} disabled={!draft.trim()}>
                {copied ? "Copied ✓" : "Copy message"}
              </button>
              <button className="btn ghost" onClick={() => setDraft("")} disabled={!draft.trim()}>
                Clear
              </button>
            </div>
          </div>
        )}

        <div className="ai-input">
          <input
            type="text"
            placeholder="Ask about this claim… e.g. why is depreciation ₹10,400?"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            disabled={busy}
          />
          <button className="btn teal" onClick={() => send()} disabled={busy || !input.trim()}>
            {busy ? "…" : "Ask"}
          </button>
        </div>
      </div>
    </section>
  );
}
