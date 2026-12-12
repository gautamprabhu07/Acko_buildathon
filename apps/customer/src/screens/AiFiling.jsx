import React, { useEffect, useRef, useState } from "react";
import { Link } from "../lib/router.jsx";
import { api } from "../lib/api.js";
import { useMeta } from "../App.jsx";
import SignIn from "../components/SignIn.jsx";
import { ErrorNote, Evidence, GaragePicker, IncidentFields, Review, TypePicker, useBusy, useGarages } from "../components/ClaimParts.jsx";
import { emptyDraft, needsGarage, problems, useDraft, withType } from "../lib/draft.js";
import { TYPES, formatDate } from "../lib/format.js";

const FIELDS = {
  claim_type: "What happened",
  incident_date: "Date",
  description: "In your words",
  driver_had_valid_licence: "Valid licence",
  alcohol_involved: "Alcohol or drugs",
  commercial_use: "Hire or business use",
  garage_id: "Garage",
};

const STARTERS = [
  "I reversed into a pole yesterday and damaged the back of my car.",
  "My car was stolen from outside my flat last night.",
  "A stone cracked my windscreen on the highway on 10 December.",
];

/** One-tap answers to the question most likely being asked next. */
const SUGGESTIONS = {
  incident_date: ["It happened today.", "It happened yesterday."],
  driver_had_valid_licence: ["Yes, the driver held a valid licence.", "No, the driver did not have a valid licence."],
  alcohol_involved: ["No alcohol or drugs were involved.", "Yes, the driver had been drinking."],
  commercial_use: ["It was private use, not hire or business.", "It was being used for business."],
};

export default function AiFiling({ session }) {
  if (!session)
    return (
      <div className="page narrow">
        <h1>File with the assistant</h1>
        <SignIn />
      </div>
    );
  return <Assistant key={session.subject_id} session={session} />;
}

function Assistant({ session }) {
  const { meta } = useMeta();
  const [draft, setDraft] = useDraft(session.subject_id);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState(null);
  const [available, setAvailable] = useState(null);
  const [editing, setEditing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [uploading, onBusy] = useBusy();
  const garages = useGarages();
  const thread = useRef(null);
  const turns = draft.turns;

  const check = () => {
    setAvailable(null);
    api.aiStatus().then((s) => setAvailable(s.ok), () => setAvailable(false));
  };
  useEffect(check, []);
  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight;
  }, [turns.length, sending]);

  const started = Boolean(draft.claim_type || draft.description || turns.length);
  const missing = started ? problems(meta, draft) : [];
  const ready = started && missing.length === 0;
  // Only a draft the server has sealed, unchanged since, counts as prepared.
  const sealed = ready && Boolean(draft.token);

  async function ask(history) {
    setSending(true);
    setError("");
    setFailed(null);
    const { declarations, claim_type, incident_date, description, garage_id } = draft;
    try {
      const r = await api.aiFiling(history.map(({ role, content }) => ({ role, content })), {
        claim_type,
        incident_date: incident_date || null,
        description: description || null,
        garage_id,
        declarations,
      });
      setDraft((d) => {
        const next = r.draft.claim_type && r.draft.claim_type !== d.claim_type ? withType(d, r.draft.claim_type) : d;
        return {
          ...next,
          claim_type: r.draft.claim_type,
          incident_date: r.draft.incident_date ?? "",
          description: r.draft.description ?? "",
          garage_id: r.draft.garage_id ?? null,
          declarations: r.draft.declarations,
          token: r.draft_token,
          turns: [...history, { role: "assistant", content: r.message, tools: r.tool_calls }],
        };
      });
    } catch (err) {
      setError(err.message);
      setFailed(history);
      if (err.code === "AI_UNAVAILABLE") setAvailable(false);
    } finally {
      setSending(false);
    }
  }

  function send(text) {
    const content = text.trim();
    if (!content || sending) return;
    const history = [...turns, { role: "user", content }];
    setDraft((d) => ({ ...d, turns: history }));
    setInput("");
    ask(history);
  }

  if (reviewing && sealed)
    return (
      <div className="page narrow">
        <button type="button" className="link" onClick={() => setReviewing(false)}>Back to the assistant</button>
        <h1>Check and submit</h1>
        <Review
          session={session}
          draft={draft}
          setDraft={setDraft}
          garages={garages.garages}
          uploading={uploading}
          onEdit={() => { setReviewing(false); setEditing(true); }}
        />
      </div>
    );

  const suggestions = !turns.length ? STARTERS : SUGGESTIONS[missing[0]] ?? [];
  const value = (k) => {
    if (k === "claim_type") return TYPES[draft.claim_type]?.label;
    if (k === "incident_date") return draft.incident_date && formatDate(draft.incident_date);
    if (k === "description") return draft.description;
    if (k === "garage_id") return garages.garages.find((g) => g.garage_id === draft.garage_id)?.name ?? draft.garage_id;
    return draft.declarations[k] === true ? "Yes" : draft.declarations[k] === false ? "No" : null;
  };
  const keys = Object.keys(FIELDS).filter((k) => k !== "garage_id" || !draft.claim_type || needsGarage(meta, draft.claim_type));

  return (
    <div className="page assistant">
      <header className="wide">
        <h1>Tell us what happened.</h1>
        <p className="lede">
          The assistant fills in your claim as you talk. It can't see photos or documents, so add those with the upload
          buttons. Nothing is submitted until you press the button yourself.
        </p>
        {available === false && (
          <div className="notice amber" role="alert">
            <p>
              <strong>The assistant isn't available right now.</strong> The guided form keeps everything you've entered so far.
            </p>
            <Link to="/file" className="btn">Continue with the form</Link>
            <button type="button" className="link" onClick={check}>Check again</button>
          </div>
        )}
      </header>

      <section className="chat" aria-label="Conversation">
        <div className="thread" ref={thread} aria-live="polite">
          <div className="msg assistant-msg">
            <p>What happened to your car, and when?</p>
          </div>
          {turns.map((t, i) => (
            <div key={i} className={`msg ${t.role === "user" ? "user-msg" : "assistant-msg"}`}>
              <p>{t.content?.replace(/\*\*/g, "")}</p>
              {t.tools?.length > 0 && <Trace calls={t.tools} />}
            </div>
          ))}
          {sending && <p className="hint" role="status">The assistant is working…</p>}
        </div>
        {error && (
          <ErrorNote onRetry={failed ? () => ask(failed) : undefined}>
            {error} <Link to="/file" className="link">Use the guided form instead</Link>
          </ErrorNote>
        )}
        {!sending && available !== false && suggestions.length > 0 && (
          <div className="suggestions">
            {suggestions.map((s) => (
              <button key={s} type="button" onClick={() => send(s)}>{s}</button>
            ))}
          </div>
        )}
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            send(input);
          }}
        >
          <label className="sr-only" htmlFor="ai-input">Message the assistant</label>
          <textarea
            id="ai-input"
            rows={2}
            maxLength={2000}
            value={input}
            disabled={available === false}
            placeholder="Type your answer…"
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send(input);
              }
            }}
          />
          <button className="btn" disabled={sending || !input.trim() || available === false}>Send</button>
        </form>
        {started && (
          <button type="button" className="link quiet" onClick={() => { setDraft(emptyDraft()); setError(""); setFailed(null); setEditing(false); }}>
            Start again
          </button>
        )}
      </section>

      <aside className="draft" aria-label="Your claim draft">
        <header>
          <h2>Your claim so far</h2>
          {started && (
            <button type="button" className="link" onClick={() => setEditing((e) => !e)}>
              {editing ? "Done editing" : "Edit details"}
            </button>
          )}
        </header>

        {editing ? (
          <div className="edit">
            <TypePicker value={draft.claim_type} onChange={(t) => setDraft((d) => withType(d, t))} />
            <IncidentFields draft={draft} update={(patch) => setDraft((d) => ({ ...d, ...patch, token: null }))} />
            {draft.claim_type && needsGarage(meta, draft.claim_type) && (
              <GaragePicker value={draft.garage_id} list={garages} onChange={(garage_id) => setDraft((d) => ({ ...d, garage_id, token: null }))} />
            )}
          </div>
        ) : (
          <dl className="facts">
            {keys.map((k) => (
              <div key={k} className={value(k) ? "" : "is-missing"}>
                <dt>{FIELDS[k]}</dt>
                <dd>{value(k) || "Missing"}</dd>
              </div>
            ))}
          </dl>
        )}

        {draft.claim_type && (
          <>
            <h2>Evidence</h2>
            <Evidence draft={draft} setDraft={setDraft} onBusy={onBusy} />
          </>
        )}

        {ready && !sealed && (
          <button
            type="button"
            className="btn"
            disabled={sending || available === false}
            onClick={() => { setEditing(false); send("I've checked and corrected my details. Please confirm the draft is ready."); }}
          >
            Check my changes with the assistant
          </button>
        )}
        {sealed && !editing && (
          <button type="button" className="btn" disabled={uploading || sending} onClick={() => { setReviewing(true); window.scrollTo(0, 0); }}>
            {uploading ? "Uploading…" : "Review before submitting"}
          </button>
        )}
        {!ready && started && <p className="hint">{missing.length} detail{missing.length === 1 ? "" : "s"} still needed.</p>}
      </aside>
    </div>
  );
}

function Trace({ calls }) {
  return (
    <details className="trace">
      <summary>{calls.length} assistant step{calls.length === 1 ? "" : "s"}</summary>
      <ol>
        {calls.map((c, i) => (
          <li key={i}>
            <code>{c.tool}</code> {c.ok ? "ok" : "failed"}
            {typeof c.ms === "number" && ` · ${c.ms} ms`}
            <pre>{JSON.stringify(c.arguments ?? {})}</pre>
            <pre>{typeof c.result === "string" ? c.result : JSON.stringify(c.result)}</pre>
          </li>
        ))}
      </ol>
    </details>
  );
}
