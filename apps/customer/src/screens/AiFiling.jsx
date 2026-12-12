import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, navigate } from "../lib/router.jsx";
import { api } from "../lib/api.js";
import { useMeta } from "../App.jsx";
import { rememberClaim } from "../lib/store.js";
import {
  CLAIM_TYPE_LABELS,
  CLAIM_TYPE_HINTS,
  DOC_HINTS,
  PART_OPTIONS,
  PART_LABELS,
  docLabel,
  inr,
  requiredDocs,
  titleCase,
  todayISO,
} from "../lib/format.js";
import {
  ArrowRight,
  Check,
  CheckCircle,
  ChevronLeft,
  DocumentIcon,
  Info,
  ShieldCheck,
} from "../components/icons.jsx";

const FIELD_LABELS = {
  policy_no: "Policy number",
  claim_type: "What happened",
  incident_date: "Incident date",
  garage_id: "Garage",
  description: "What happened, in your words",
};

const STARTERS = [
  "Someone hit my parked car and drove off. It's a KA-03-LM-4321, policy MP-1006.",
  "My windscreen cracked on the highway yesterday. Policy MP-1011.",
  "A branch fell on the bonnet during the storm last night.",
];

function cleanDraft(draft) {
  return draft && typeof draft === "object" ? draft : null;
}

/** Pull the last payout preview the agent ran, so the review can show it. */
function lastPayout(turns) {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const calls = turns[i].tool_calls ?? [];
    for (let j = calls.length - 1; j >= 0; j -= 1) {
      if (calls[j].tool === "preview_payout" && calls[j].ok) {
        try {
          const parsed = JSON.parse(calls[j].result);
          if (parsed && typeof parsed.estimated_payable_inr === "number") return parsed;
        } catch {
          // The log is a display summary; if it is truncated, skip it.
        }
      }
    }
  }
  return null;
}

function filedClaimFrom(turns) {
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const calls = turns[i].tool_calls ?? [];
    for (const call of calls) {
      if (call.tool !== "file_claim" || !call.ok) continue;
      const match = String(call.result ?? "").match(/CL-\d+/);
      if (match) return match[0];
    }
  }
  return null;
}

function friendlyAiError(error) {
  if (error.kind === "auth" || error.status === 503) {
    return "The filing assistant is temporarily unavailable. Your guided form still works.";
  }
  if (error.kind === "unreachable") {
    return "We couldn't reach the filing assistant. Check your connection and try again.";
  }
  if (error.status === 429) {
    return "The assistant is busy right now. Give it a moment, then try again.";
  }
  if (error.status === 400) return error.message;
  return error.message || "The assistant couldn't answer just now. Please try again.";
}

function FieldShell({ label, children, present, childrenId }) {
  return (
    <div className={`ai-draft-field${present ? " is-set" : ""}`}>
      <dt>
        <span className={`ai-field-dot${present ? " is-set" : ""}`} aria-hidden="true">
          {present ? <Check size={11} /> : null}
        </span>
        <span>{label}</span>
      </dt>
      <dd id={childrenId}>{children || <span className="ai-unset">Not yet given</span>}</dd>
    </div>
  );
}

export default function AiFiling() {
  const { meta } = useMeta();
  const [turns, setTurns] = useState([]);
  const [draft, setDraft] = useState(() => cleanDraft(null));
  const [missing, setMissing] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [failedHistory, setFailedHistory] = useState(null);
  const [aiStatus, setAiStatus] = useState(null);
  const [statusError, setStatusError] = useState(false);
  const [statusNonce, setStatusNonce] = useState(0);
  const statusRetried = useRef(false);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState(null);
  const [editError, setEditError] = useState("");
  const [view, setView] = useState("chat");
  const [policy, setPolicy] = useState(null);
  const [garages, setGarages] = useState([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [consent, setConsent] = useState(false);
  const [consentError, setConsentError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [filedByAgent, setFiledByAgent] = useState(null);
  const threadRef = useRef(null);
  const composerRef = useRef(null);

  const missingSet = useMemo(() => new Set(missing), [missing]);
  const ready = Boolean(draft) && missing.length === 0;
  const payout = useMemo(() => lastPayout(turns), [turns]);
  const estimateTotal = useMemo(
    () => (draft?.estimate ?? []).reduce((sum, line) => sum + (Number(line.amount_inr) || 0), 0),
    [draft]
  );

  useEffect(() => {
    let live = true;
    setStatusError(false);
    api
      .aiStatus()
      .then((data) => {
        if (live) setAiStatus(data);
      })
      .catch(() => {
        if (!live) return;
        setStatusError(true);
        // One automatic retry: status blips happen when the API restarts.
        if (!statusRetried.current) {
          statusRetried.current = true;
          setTimeout(() => {
            if (live) setStatusNonce((n) => n + 1);
          }, 2200);
        }
      });
    return () => {
      live = false;
    };
  }, [statusNonce]);

  useEffect(() => {
    let live = true;
    api
      .getGarages()
      .then((data) => {
        if (live) setGarages(data.garages ?? []);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (view === "review") window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [view]);

  // Prefetch the policy as soon as the assistant learns the number, so the
  // review opens with the car details already in place.
  useEffect(() => {
    const no = draft?.policy_no;
    if (!no || policy?.policy_no === no) return;
    let live = true;
    api
      .getPolicy(no)
      .then((data) => {
        if (!live) return;
        if (data?.policy) setPolicy(data.policy);
        else if (data?.policy_no) setPolicy(data);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [draft?.policy_no, policy?.policy_no]);

  useEffect(() => {
    const thread = threadRef.current;
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [turns, sending, error]);

  useEffect(() => {
    if (view !== "review") return;
    let live = true;
    setReviewLoading(true);
    setReviewError("");
    Promise.all([
      draft?.policy_no ? api.getPolicy(draft.policy_no) : Promise.resolve(null),
      api.getGarages(),
    ])
      .then(([policyData, garageData]) => {
        if (!live) return;
        if (policyData?.policy) setPolicy(policyData.policy);
        else if (policyData && policyData.policy_no) setPolicy(policyData);
        setGarages(garageData.garages ?? []);
      })
      .catch((err) => {
        if (live) setReviewError(err.message || "We couldn't load your policy details.");
      })
      .finally(() => {
        if (live) setReviewLoading(false);
      });
    return () => {
      live = false;
    };
    // Only refetch when the review opens or the draft's policy changes.
  }, [view, draft?.policy_no]);

  async function runAgent(history) {
    setSending(true);
    setError(null);
    setFailedHistory(null);
    try {
      const result = await api.aiFiling(history, draft ?? undefined);
      setDraft(cleanDraft(result.draft));
      setMissing(Array.isArray(result.missing_fields) ? result.missing_fields : []);
      setTurns((prev) => [
        ...prev,
        {
          role: "assistant",
          content: result.message || "Here's where your claim draft stands.",
          tool_calls: Array.isArray(result.tool_calls) ? result.tool_calls : [],
        },
      ]);
      const filed = filedClaimFrom([
        ...history.map((m) => ({ ...m })),
        { tool_calls: result.tool_calls ?? [] },
      ]);
      if (filed) {
        setFiledByAgent(filed);
        rememberClaim({ claim_id: filed });
      }
    } catch (err) {
      setError({
        message: friendlyAiError(err),
        kind: err.kind ?? null,
        status: err.status ?? null,
      });
      setFailedHistory(history);
    } finally {
      setSending(false);
    }
  }

  function send(text) {
    const clean = text.trim();
    if (!clean || sending) return;
    const history = [
      ...turns.map(({ role, content }) => ({ role, content })),
      { role: "user", content: clean },
    ];
    setTurns((prev) => [...prev, { role: "user", content: clean }]);
    setInput("");
    setFiledByAgent(null);
    runAgent(history);
  }

  function retry() {
    if (!failedHistory || sending) return;
    runAgent(failedHistory);
  }

  function startEdit() {
    const base = draft ?? {};
    setEditDraft({
      policy_no: base.policy_no ?? "",
      claim_type: base.claim_type ?? "",
      incident_date: base.incident_date ?? "",
      garage_id: base.garage_id ?? "",
      description: base.description ?? "",
      documents_submitted: [...(base.documents_submitted ?? [])],
      estimate: (base.estimate?.length ? base.estimate : [{ item: "", part_type: "metal", amount_inr: "" }]).map(
        (line) => ({ ...line })
      ),
      declarations: { ...(base.declarations ?? {}) },
    });
    setEditError("");
    setEditing(true);
  }

  function saveEdit(event) {
    event.preventDefault();
    const next = editDraft;
    const cleaned = {
      policy_no: next.policy_no.trim() || null,
      claim_type: next.claim_type || null,
      incident_date: next.incident_date || null,
      garage_id: next.garage_id || null,
      description: next.description.trim() || null,
      documents_submitted: next.documents_submitted,
      estimate: next.estimate
        .filter((line) => line.item.trim() && Number(line.amount_inr) > 0)
        .map((line) => ({
          item: line.item.trim(),
          part_type: line.part_type,
          amount_inr: Math.round(Number(line.amount_inr)),
        })),
      declarations: next.declarations,
    };
    setDraft(cleaned);
    setMissing(
      Object.keys(FIELD_LABELS).filter((key) => !cleaned[key])
    );
    setEditing(false);
    setEditError("");
  }

  function updateEdit(patch) {
    setEditDraft((prev) => ({ ...prev, ...patch }));
  }

  function updateEstimateLine(index, patch) {
    setEditDraft((prev) => ({
      ...prev,
      estimate: prev.estimate.map((line, i) => (i === index ? { ...line, ...patch } : line)),
    }));
  }

  function toggleDoc(code) {
    setEditDraft((prev) => ({
      ...prev,
      documents_submitted: prev.documents_submitted.includes(code)
        ? prev.documents_submitted.filter((d) => d !== code)
        : [...prev.documents_submitted, code],
    }));
  }

  function openReview() {
    setView("review");
    setConsent(false);
    setConsentError("");
    setSubmitError("");
    setReviewError("");
  }

  function toggleDeclaration(key) {
    setDraft((prev) => ({
      ...prev,
      declarations: {
        ...(prev.declarations ?? {}),
        [key]: !(prev.declarations?.[key] ?? false),
      },
    }));
  }

  async function submitClaim(event) {
    event.preventDefault();
    if (submitting) return;
    if (!consent) {
      setConsentError("Tick this box to confirm your details, then send your claim.");
      document.getElementById("ai-claim-consent")?.focus();
      return;
    }
    setConsentError("");
    setSubmitting(true);
    setSubmitError("");
    const declarations = {
      driver_had_valid_licence: true,
      alcohol_involved: false,
      commercial_use: false,
      ...(draft.declarations ?? {}),
    };
    const estimate =
      draft.claim_type === "theft" && !(draft.estimate ?? []).length
        ? [
            {
              item: "Vehicle (theft)",
              part_type: "total",
              amount_inr: Number(policy?.idv_inr) || 0,
            },
          ]
        : draft.estimate ?? [];
    try {
      const claim = await api.fileClaim({
        policy_no: draft.policy_no,
        claim_type: draft.claim_type,
        incident_date: draft.incident_date,
        garage_id: draft.garage_id,
        description: draft.description,
        documents_submitted: draft.documents_submitted ?? [],
        estimate,
        declarations,
      });
      rememberClaim({
        claim_id: claim.claim_id,
        vehicle: policy?.vehicle_make_model ?? null,
        status: claim.status,
      });
      navigate(`/claim/${encodeURIComponent(claim.claim_id)}`);
    } catch (err) {
      setSubmitError(err.message || "We couldn't send your claim. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const garage = garages.find((g) => g.garage_id === draft?.garage_id) ?? null;
  const docCodes = draft?.claim_type
    ? requiredDocs(draft.claim_type, meta)
    : ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"];

  if (view === "review") {
    return (
      <div className="container ai-page">
        <div className="filing-top">
          <button type="button" className="back-link" onClick={() => setView("chat")}>
            <ChevronLeft size={16} /> Back to the assistant
          </button>
          <p className="filing-kicker">
            Car claim <span aria-hidden="true">·</span> Check and send
          </p>
        </div>

        <div className="filing-heading">
          <p className="eyebrow">One last look</p>
          <h1>Check everything looks right.</h1>
          <p className="lede">
            These are the details the assistant put together. Correct anything
            here, then send your claim. Nothing is filed until you confirm.
          </p>
        </div>

        {reviewLoading && !policy && <p className="hint ai-review-loading">Loading your policy details…</p>}
        {reviewError && (
          <div className="form-error" role="alert">
            <Info /> <span>{reviewError}</span>
          </div>
        )}

        <div className="review-body ai-review-body">
          <div className="review-main">
            <section className="review-section">
              <div className="review-section-head">
                <h2>Policy and car</h2>
                <button type="button" className="text-link text-link-quiet" onClick={() => setView("chat")}>
                  Edit with assistant
                </button>
              </div>
              <dl className="review-dl">
                <div>
                  <dt>Policy</dt>
                  <dd>{draft.policy_no}</dd>
                </div>
                <div>
                  <dt>Car</dt>
                  <dd>{reviewLoading && !policy ? "Loading…" : policy?.vehicle_make_model ?? "—"}</dd>
                </div>
                <div>
                  <dt>Registration</dt>
                  <dd>{reviewLoading && !policy ? "Loading…" : policy?.vehicle_reg_no ?? "—"}</dd>
                </div>
                <div>
                  <dt>Incident date</dt>
                  <dd>{draft.incident_date}</dd>
                </div>
              </dl>
            </section>

            <section className="review-section">
              <div className="review-section-head">
                <h2>What happened</h2>
                <span className="review-part">{CLAIM_TYPE_LABELS[draft.claim_type] ?? titleCase(draft.claim_type)}</span>
              </div>
              <p className="review-description">{draft.description}</p>
              <p className="ai-decl-label">Your declarations</p>
              <div className="ai-declaration-checks">
                <label className="ai-check">
                  <input
                    type="checkbox"
                    checked={Boolean(draft.declarations?.driver_had_valid_licence)}
                    onChange={() => toggleDeclaration("driver_had_valid_licence")}
                  />
                  <span>The driver had a valid licence</span>
                </label>
                <label className="ai-check">
                  <input
                    type="checkbox"
                    checked={!(draft.declarations?.alcohol_involved ?? false)}
                    onChange={() => toggleDeclaration("alcohol_involved")}
                  />
                  <span>No alcohol or drugs were involved</span>
                </label>
                <label className="ai-check">
                  <input
                    type="checkbox"
                    checked={!(draft.declarations?.commercial_use ?? false)}
                    onChange={() => toggleDeclaration("commercial_use")}
                  />
                  <span>The car was not being used commercially</span>
                </label>
              </div>
            </section>

            <section className="review-section">
              <div className="review-section-head">
                <h2>Garage</h2>
              </div>
              <dl className="review-dl">
                <div>
                  <dt>Repairing garage</dt>
                  <dd>{garage?.name ?? draft.garage_id}</dd>
                </div>
                <div>
                  <dt>Cashless</dt>
                  <dd>{garage ? (garage.network ? "Yes, network garage" : "Reimbursement") : "—"}</dd>
                </div>
              </dl>
            </section>

            <section className="review-section">
              <div className="review-section-head">
                <h2>Documents</h2>
              </div>
              <ul className="review-doc-list">
                {docCodes.map((code) => {
                  const have = (draft.documents_submitted ?? []).includes(code);
                  return (
                    <li key={code} className={have ? "have" : ""}>
                      <span className="review-doc-icon">{have ? <Check size={14} /> : <DocumentIcon size={16} />}</span>
                      <span>{docLabel(code, meta)}</span>
                      <span className="review-doc-state">{have ? "Ready" : "Share later"}</span>
                    </li>
                  );
                })}
              </ul>
              {(draft.documents_submitted ?? []).length < docCodes.length && (
                <p className="hint">Missing documents can be shared from your claim page after filing.</p>
              )}
            </section>

            <section className="review-section">
              <div className="review-section-head">
                <h2>Repair estimate</h2>
              </div>
              <div className="review-estimate">
                {(draft.estimate ?? []).map((line, index) => (
                  <div key={index}>
                    <span>{line.item}</span>
                    <span className="review-part">{PART_LABELS[line.part_type] ?? line.part_type}</span>
                    <span>{inr(line.amount_inr)}</span>
                  </div>
                ))}
                {(draft.estimate ?? []).length === 0 && (
                  <p className="hint">No estimate added. The claims team will ask for one.</p>
                )}
                <div className="review-total">
                  <span>Estimate total</span>
                  <strong>{inr(estimateTotal)}</strong>
                </div>
              </div>
            </section>
          </div>

          <aside className="review-aside">
            <div className="ai-review-card">
              <p className="eyebrow">Before you send</p>
              <p>
                We'll check your cover and tell you the next step straight away.
                Your estimate is not a promise of payout.
              </p>
              {payout && (
                <div className="ai-payout-chip">
                  <span>Engine preview</span>
                  <strong>{inr(payout.estimated_payable_inr)}</strong>
                </div>
              )}
              {submitError && (
                <div className="form-error form-error-inline" role="alert">
                  <Info /> <span>{submitError}</span>
                </div>
              )}
              <label className="consent ai-consent">
                <input
                  id="ai-claim-consent"
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => {
                    setConsent(event.target.checked);
                    if (event.target.checked) setConsentError("");
                  }}
                />
                <span>
                  I confirm these details are correct and I want to send this claim.
                </span>
              </label>
              {consentError && (
                <p className="field-error" role="alert">
                  {consentError}
                </p>
              )}
              <div className="filing-actions">
                <button type="button" className="btn" onClick={submitClaim} disabled={submitting || reviewLoading}>
                  {submitting ? "Sending your claim…" : "Send my claim"}
                </button>
              </div>
              <p className="filing-safety">
                <ShieldCheck size={16} /> Filed through the same claim service as the
                guided form.
              </p>
            </div>
          </aside>
        </div>
      </div>
    );
  }

  const noAi = statusError || aiStatus?.ok === false;

  return (
    <div className="container ai-page">
      <div className="filing-top">
        <Link to="/" className="back-link">
          <ChevronLeft size={16} /> Home
        </Link>
        <p className="filing-kicker">
          Car claim <span aria-hidden="true">·</span> Filing assistant
        </p>
      </div>

      <div className="ai-hero">
        <div>
          <p className="eyebrow">File with AI</p>
          <h1>Tell us what happened. We'll do the paperwork.</h1>
          <p className="lede">
            Describe the incident in your own words. The assistant fills in your
            claim, checks your policy, and asks only for what's still missing.
            You review and send it yourself.
          </p>
        </div>
        <div className="ai-hero-side">
          <span className={`ai-model-pill${noAi ? " is-down" : aiStatus?.ok ? " is-live" : ""}`}>
            <span className="ai-pulse" aria-hidden="true" />
            {noAi
              ? "Assistant offline"
              : aiStatus?.ok
              ? `Live assistant · ${aiStatus.model ?? "ready"}`
              : "Connecting to assistant…"}
          </span>
          <Link to="/file" className="text-link text-link-quiet">
            Prefer the guided form? <ArrowRight size={15} />
          </Link>
        </div>
      </div>

      {noAi && (
        <div className="ai-offline" role="alert">
          <Info />
          <div>
            <strong>The AI assistant isn't available right now.</strong>
            <p>
              You can still file with the guided form — no details will be lost.
            </p>
          </div>
          <Link to="/file" className="btn btn-secondary btn-compact">
            Use the guided form
          </Link>
          <button
            type="button"
            className="text-link text-link-quiet"
            onClick={() => setStatusNonce((n) => n + 1)}
          >
            Check again
          </button>
        </div>
      )}

      <div className="ai-layout">
        <section className="ai-chat" aria-label="Conversation with the filing assistant">
          <div className="ai-chat-head">
            <div>
              <h2>Your conversation</h2>
              <p className="hint">You can correct anything at every step.</p>
            </div>
            {turns.length > 0 && (
              <button
                type="button"
                className="text-link text-link-quiet"
                onClick={() => {
                  setTurns([]);
                  setDraft(null);
                  setMissing([]);
                  setError(null);
                  setFiledByAgent(null);
                  setInput("");
                }}
              >
                Start again
              </button>
            )}
          </div>

          <div className="ai-thread" ref={threadRef} aria-live="polite">
            <div className="ai-msg ai-msg-assistant">
              <div className="ai-avatar" aria-hidden="true">
                <ShieldCheck size={16} />
              </div>
              <div className="ai-bubble">
                <p>
                  Hi — I'm the claims assistant. Tell me what happened and I'll put
                  your claim together. Include your policy number if you have it
                  handy.
                </p>
              </div>
            </div>

            {turns.length === 0 && (
              <div className="ai-starters">
                {STARTERS.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    className="ai-starter"
                    onClick={() => send(starter)}
                    disabled={sending}
                  >
                    {starter}
                  </button>
                ))}
              </div>
            )}

            {turns.map((turn, index) =>
              turn.role === "user" ? (
                <div key={index} className="ai-msg ai-msg-user">
                  <div className="ai-bubble">
                    <MessageBody text={turn.content} />
                  </div>
                </div>
              ) : (
                <div key={index} className="ai-msg ai-msg-assistant">
                  <div className="ai-avatar" aria-hidden="true">
                    <ShieldCheck size={16} />
                  </div>
                  <div className="ai-bubble">
                    <MessageBody text={turn.content} />
                    {turn.tool_calls?.length > 0 && <ToolTrace calls={turn.tool_calls} />}
                  </div>
                </div>
              )
            )}

            {sending && (
              <div className="ai-msg ai-msg-assistant">
                <div className="ai-avatar" aria-hidden="true">
                  <ShieldCheck size={16} />
                </div>
                <div className="ai-bubble ai-typing" role="status">
                  <span />
                  <span />
                  <span />
                  <em>Putting your claim together…</em>
                </div>
              </div>
            )}

            {filedByAgent && (
              <div className="ai-filed" role="status">
                <CheckCircle />
                <div>
                  <strong>Your claim {filedByAgent} is filed.</strong>
                  <p>Open it to see the status, next steps and any documents needed.</p>
                </div>
                <Link to={`/claim/${filedByAgent}`} className="btn btn-compact">
                  Open my claim
                </Link>
              </div>
            )}
          </div>

          {error && (
            <div className="ai-error" role="alert">
              <Info />
              <div>
                <strong>{error.message}</strong>
                <div className="ai-error-actions">
                  {failedHistory && (
                    <button type="button" className="btn btn-secondary btn-compact" onClick={retry} disabled={sending}>
                      Try again
                    </button>
                  )}
                  <Link to="/file" className="text-link">
                    File with the guided form instead
                  </Link>
                </div>
              </div>
            </div>
          )}

          {!filedByAgent && (
            <form
              className="ai-composer"
              onSubmit={(event) => {
                event.preventDefault();
                send(input);
              }}
            >
              <label className="sr-only" htmlFor="ai-message">
                Message the claims assistant
              </label>
              <textarea
                id="ai-message"
                ref={composerRef}
                className="ai-composer-input"
                rows={2}
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    send(input);
                  }
                }}
                placeholder={
                  ready
                    ? "Ask a question, or review your claim on the right…"
                    : "Describe what happened. Press Enter to send."
                }
                disabled={sending || noAi}
              />
              <button type="submit" className="btn ai-send" disabled={sending || !input.trim() || noAi}>
                {sending ? "Sending…" : "Send"}
              </button>
            </form>
          )}
          <p className="ai-disclaimer">
            The assistant never approves a claim and never sends it without your
            confirmation.
          </p>
        </section>

        <aside className="ai-draft" aria-label="Your claim draft">
          <div className="ai-draft-head">
            <div>
              <p className="eyebrow">Live draft</p>
              <h2>{draft ? "Your claim so far" : "Nothing filled in yet"}</h2>
            </div>
            {draft && !editing && (
              <button type="button" className="text-link text-link-quiet" onClick={startEdit}>
                Correct details
              </button>
            )}
          </div>

          {!draft && (
            <p className="hint ai-draft-empty">
              As you describe the incident, the details we pick up will appear here.
              Nothing is sent until you review it.
            </p>
          )}

          {draft && !editing && (
            <>
              <div className={`ai-ready${ready ? " is-ready" : ""}`}>
                {ready ? <CheckCircle size={18} /> : <Info size={18} />}
                <span>
                  {ready
                    ? "All required details are here. Give it a last look."
                    : `${missing.length} required ${missing.length === 1 ? "detail" : "details"} still missing`}
                </span>
              </div>

              <dl className="ai-draft-list">
                {Object.entries(FIELD_LABELS).map(([key, label]) => {
                  const value = draft[key];
                  let display = null;
                  if (key === "claim_type" && value) {
                    display = (
                      <>
                        <strong>{CLAIM_TYPE_LABELS[value] ?? titleCase(value)}</strong>
                        <span className="ai-field-sub">{CLAIM_TYPE_HINTS[value]}</span>
                      </>
                    );
                  } else if (key === "garage_id" && value) {
                    display = <strong>{garages.find((g) => g.garage_id === value)?.name ?? value}</strong>;
                  } else if (value) {
                    display = <strong>{value}</strong>;
                  }
                  return (
                    <FieldShell key={key} label={label} present={Boolean(value)}>
                      {display}
                    </FieldShell>
                  );
                })}
              </dl>

              <div className="ai-draft-block">
                <div className="ai-draft-block-head">
                  <span>Documents</span>
                  <span className="ai-count">
                    {(draft.documents_submitted ?? []).length}/{docCodes.length}
                  </span>
                </div>
                <div className="ai-doc-chips">
                  {docCodes.map((code) => (
                    <span
                      key={code}
                      className={`ai-chip${(draft.documents_submitted ?? []).includes(code) ? " is-on" : ""}`}
                    >
                      {(draft.documents_submitted ?? []).includes(code) && <Check size={11} />}
                      {docLabel(code, meta)}
                    </span>
                  ))}
                </div>
              </div>

              <div className="ai-draft-block">
                <div className="ai-draft-block-head">
                  <span>Repair estimate</span>
                  <span className="ai-count">{inr(estimateTotal)}</span>
                </div>
                {(draft.estimate ?? []).length > 0 ? (
                  <ul className="ai-estimate-list">
                    {draft.estimate.map((line, index) => (
                      <li key={index}>
                        <span>{line.item}</span>
                        <span>{inr(line.amount_inr)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hint">No estimate yet. The assistant can add line items as you describe them.</p>
                )}
              </div>

              {payout && (
                <div className="ai-payout-chip">
                  <span>Payout preview from the engine</span>
                  <strong>{inr(payout.estimated_payable_inr)}</strong>
                  {typeof payout.ncb_at_stake_inr === "number" && (
                    <span className="ai-field-sub">
                      No-claim bonus at stake: {inr(payout.ncb_at_stake_inr)}
                    </span>
                  )}
                </div>
              )}

              {ready ? (
                <div className="ai-draft-cta">
                  <button type="button" className="btn" onClick={openReview}>
                    Review and send <ArrowRight size={16} />
                  </button>
                  <p className="hint">
                    You'll confirm before anything is filed.
                  </p>
                </div>
              ) : (
                <p className="ai-draft-wait">
                  Answer the assistant's questions to complete the draft.
                </p>
              )}
            </>
          )}

          {draft && editing && (
            <form className="ai-edit" onSubmit={saveEdit}>
              <p className="hint">
                Change anything the assistant picked up. Your corrections stay in the draft.
              </p>
              <label className="field">
                <span className="field-label">Policy number</span>
                <input
                  className="input"
                  value={editDraft.policy_no}
                  onChange={(event) => updateEdit({ policy_no: event.target.value.toUpperCase() })}
                  placeholder="MP-1006"
                />
              </label>
              <div className="two-fields">
                <label className="field">
                  <span className="field-label">What happened</span>
                  <select
                    className="input"
                    value={editDraft.claim_type}
                    onChange={(event) => updateEdit({ claim_type: event.target.value })}
                  >
                    <option value="">Choose…</option>
                    {Object.entries(CLAIM_TYPE_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span className="field-label">Incident date</span>
                  <input
                    type="date"
                    className="input"
                    value={editDraft.incident_date}
                    max={todayISO()}
                    onChange={(event) => updateEdit({ incident_date: event.target.value })}
                  />
                </label>
              </div>
              <label className="field">
                <span className="field-label">Garage</span>
                <select
                  className="input"
                  value={editDraft.garage_id}
                  onChange={(event) => updateEdit({ garage_id: event.target.value })}
                >
                  <option value="">Choose a garage…</option>
                  {garages.map((g) => (
                    <option key={g.garage_id} value={g.garage_id}>
                      {g.name} - {g.city}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span className="field-label">What happened</span>
                <textarea
                  className="input ai-textarea"
                  rows={4}
                  value={editDraft.description}
                  onChange={(event) => updateEdit({ description: event.target.value })}
                />
              </label>

              <div className="ai-draft-block">
                <div className="ai-draft-block-head">
                  <span>Documents you have</span>
                </div>
                <div className="ai-doc-choices">
                  {docCodes.map((code) => (
                    <label key={code} className="ai-doc-option">
                      <input
                        type="checkbox"
                        checked={editDraft.documents_submitted.includes(code)}
                        onChange={() => toggleDoc(code)}
                      />
                      <span>
                        <strong>{docLabel(code, meta)}</strong>
                        <span className="ai-field-sub">{DOC_HINTS[code]}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>

              <div className="ai-draft-block">
                <div className="ai-draft-block-head">
                  <span>Repair estimate</span>
                </div>
                {editDraft.estimate.map((line, index) => (
                  <div className="ai-estimate-edit" key={index}>
                    <input
                      className="input"
                      value={line.item}
                      onChange={(event) => updateEstimateLine(index, { item: event.target.value })}
                      placeholder="Item, e.g. Front bumper"
                      aria-label={`Estimate item ${index + 1}`}
                    />
                    <select
                      className="input"
                      value={line.part_type}
                      onChange={(event) => updateEstimateLine(index, { part_type: event.target.value })}
                      aria-label={`Part type ${index + 1}`}
                    >
                      {PART_OPTIONS.map((part) => (
                        <option key={part} value={part}>
                          {PART_LABELS[part]}
                        </option>
                      ))}
                    </select>
                    <input
                      className="input"
                      type="number"
                      min="0"
                      value={line.amount_inr}
                      onChange={(event) => updateEstimateLine(index, { amount_inr: event.target.value })}
                      placeholder="Amount"
                      aria-label={`Estimate amount ${index + 1}`}
                    />
                  </div>
                ))}
                <button
                  type="button"
                  className="text-link text-link-quiet"
                  onClick={() =>
                    setEditDraft((prev) => ({
                      ...prev,
                      estimate: [...prev.estimate, { item: "", part_type: "metal", amount_inr: "" }],
                    }))
                  }
                >
                  + Add another item
                </button>
              </div>

              {editError && (
                <p className="field-error" role="alert">
                  {editError}
                </p>
              )}
              <div className="filing-actions">
                <button type="submit" className="btn">
                  Save corrections
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => setEditing(false)}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </aside>
      </div>
    </div>
  );
}

function renderInline(text) {
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, index) =>
    /^\*\*[^*]+\*\*$/.test(part) ? (
      <strong key={index}>{part.slice(2, -2)}</strong>
    ) : (
      <React.Fragment key={index}>{part}</React.Fragment>
    )
  );
}

/** The model writes light markdown; render bold and bullets, never raw asterisks. */
function MessageBody({ text }) {
  const lines = String(text ?? "").split("\n");
  return (
    <div className="ai-msg-text">
      {lines.map((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return <span key={index} className="ai-msg-gap" />;
        const bullet = /^[-*]\s+/.test(trimmed);
        return (
          <p key={index} className={bullet ? "ai-msg-li" : undefined}>
            {bullet ? <span aria-hidden="true">• </span> : null}
            {renderInline(bullet ? trimmed.replace(/^[-*]\s+/, "") : trimmed)}
          </p>
        );
      })}
    </div>
  );
}

function ToolTrace({ calls }) {
  const okCount = calls.filter((call) => call.ok).length;
  return (
    <details className="ai-tools">
      <summary>
        <span>
          {calls.length} assistant {calls.length === 1 ? "step" : "steps"}
          {okCount < calls.length ? ` · ${calls.length - okCount} failed` : ""}
        </span>
        <span className="ai-tools-hint">Show what it did</span>
      </summary>
      <ol className="ai-tool-list">
        {calls.map((call, index) => (
          <li key={index} className={call.ok ? "" : "is-error"}>
            <div className="ai-tool-head">
              <code>{call.tool}</code>
              <span className={`ai-tool-status${call.ok ? " is-ok" : " is-bad"}`}>
                {call.ok ? "ok" : "failed"}
              </span>
              {typeof call.ms === "number" && <span className="ai-tool-ms">{call.ms}ms</span>}
            </div>
            {call.arguments && Object.keys(call.arguments).length > 0 && (
              <pre>{JSON.stringify(call.arguments, null, 2)}</pre>
            )}
            <pre className="ai-tool-result">{call.result}</pre>
          </li>
        ))}
      </ol>
    </details>
  );
}
