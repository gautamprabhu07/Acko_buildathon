import React, { useState } from "react";
import { api } from "./api.js";
import { STATUS, day, inr, words, useLoad } from "./util.js";
import { FileTile } from "./Files.jsx";
import Assessment from "./Assessment.jsx";
import Lines from "./Lines.jsx";

const VERSION_STATUS = {
  SUBMITTED: ["Awaiting officer review", "info"],
  ACCEPTED: ["Accepted by officer", "ok"],
  REVISION_REQUESTED: ["Revision requested", "warn"],
  SUPERSEDED: ["Superseded", "closed"],
};

export default function Assignment({ id }) {
  const detail = useLoad(() => api(`/garage/assignments/${id}`), [id]);
  const meta = useLoad(() => api("/meta"), []);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const back = <a href="#">← Assignments</a>;
  if (detail.loading || meta.loading) return <p className="state">Loading assignment…</p>;
  if (!detail.data || !meta.data)
    return (
      <div className="state">
        <p className="error" role="alert">{(detail.error || meta.error)?.message}</p>
        <button onClick={() => { detail.reload(); meta.reload(); }}>Retry</button> {back}
      </div>
    );

  const a = detail.data;
  const versions = [...a.assessments].sort((x, y) => y.version - x.version);
  const latest = versions[0];
  const status = STATUS[a.status];
  const editable = a.status === "ACCEPTED" || a.status === "REVISION_REQUESTED";

  async function act(path, body, done) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await api(`/garage/assignments/${id}/${path}`, { method: "POST", body });
      setNotice(done);
      setDeclining(false);
    } catch (e) {
      setError(e.message);
    }
    await detail.reload();
    setBusy(false);
  }

  return (
    <>
      <p>{back}</p>
      <div className="head">
        <div>
          <h1>{a.vehicle ? `${a.vehicle.make_model} · ${a.vehicle.reg_no}` : a.claim_id}</h1>
          <p className="muted">{a.claim_id} · Assigned {day(a.created_at)} · {a.due_date ? `Due ${day(a.due_date)}` : "No deadline"}</p>
        </div>
        <div className="meta">
          <span className={`badge ${status?.tone}`}>{status?.label ?? a.status}</span>
          <span className="muted">Next: {status?.next}</span>
        </div>
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
      {(error || detail.error) && <p className="error" role="alert">{error || detail.error.message}</p>}

      {a.status === "REVISION_REQUESTED" && (
        <section className="callout">
          <h2>The officer asked for changes</h2>
          <p>{a.revision_reason || latest?.revision_reason}</p>
        </section>
      )}
      {a.status === "DECLINED" && <section className="callout"><h2>Declined</h2><p>{a.decline_reason}</p></section>}

      {!a.incident && <p className="muted">Vehicle, incident and claim evidence are no longer shared with your garage for this assignment.</p>}

      {a.incident && <div className="facts">
        <section>
          <h2>Officer instructions</h2>
          <p>{a.instructions || "No instructions given."}</p>
        </section>
        <section>
          <h2>Incident</h2>
          <p><strong>{words(a.incident.claim_type)}</strong> on {day(a.incident.date)}</p>
          <p>{a.incident.description}</p>
          <p className="muted">First registered {day(a.vehicle.first_registration_date)}</p>
        </section>
      </div>}

      {a.incident && <section>
        <h2>Claim evidence</h2>
        {a.files.length ? (
          <div className="tiles">{a.files.map((f) => <FileTile key={f.file_id} file={f} />)}</div>
        ) : <p className="muted">No evidence has been shared for this claim.</p>}
      </section>}

      {a.status === "REQUESTED" && (
        <section>
          <h2>Respond to this request</h2>
          {!declining ? (
            <div className="actions">
              <button className="primary" disabled={busy} onClick={() => act("accept", {}, "Assignment accepted. You can record the inspection now.")}>Accept assignment</button>
              <button disabled={busy} onClick={() => setDeclining(true)}>Decline…</button>
            </div>
          ) : (
            <form onSubmit={(e) => { e.preventDefault(); act("decline", { reason: reason.trim() }, "Assignment declined."); }}>
              <label>
                Reason for declining
                <textarea required autoFocus rows="3" value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <div className="actions">
                <button className="primary" disabled={busy || !reason.trim()}>Confirm decline</button>
                <button type="button" onClick={() => setDeclining(false)}>Cancel</button>
              </div>
            </form>
          )}
        </section>
      )}

      {editable && (
        <Assessment
          key={latest?.version ?? 0}
          assignment={a}
          previous={latest}
          meta={meta.data}
          onDone={async (message) => {
            setNotice(message);
            await detail.reload();
            scrollTo(0, 0);
          }}
          onStale={detail.reload}
        />
      )}

      {versions.length > 0 && (
        <section>
          <h2>Submitted assessments</h2>
          <p className="muted">Submitted versions are read-only.</p>
          {versions.map((v, i) => (
            <details key={v.assessment_id} open={i === 0}>
              <summary>
                <strong>Version {v.version}</strong>
                <span className={`badge ${VERSION_STATUS[v.status]?.[1]}`}>{VERSION_STATUS[v.status]?.[0] ?? v.status}</span>
                <span>{inr(v.gross_amount_inr)} gross · {day(v.submitted_at)}</span>
              </summary>
              {v.revision_reason && <p><em>Revision reason:</em> {v.revision_reason}</p>}
              <p className="pre">{v.findings}</p>
              <Lines lines={v.lines} gross={v.gross_amount_inr} />
              <div className="tiles">{v.files.map((f) => <FileTile key={f.file_id} file={f} />)}</div>
            </details>
          ))}
        </section>
      )}
    </>
  );
}
