import React, { useState } from "react";
import { api } from "./api.js";
import { STATUS, day, words, useLoad } from "./util.js";

const TABS = [
  ["open", "All open", ["REQUESTED", "ACCEPTED", "REVISION_REQUESTED", "SUBMITTED"]],
  ["new", "New requests", ["REQUESTED"]],
  ["progress", "In progress", ["ACCEPTED"]],
  ["revision", "Revisions", ["REVISION_REQUESTED"]],
  ["submitted", "Submitted", ["SUBMITTED"]],
  ["closed", "Closed", ["COMPLETED", "DECLINED", "SUPERSEDED"]],
];

// The queue endpoint returns assignments only; vehicle and incident come from each detail.
async function loadQueue() {
  const { assignments } = await api("/garage/assignments");
  return Promise.all(
    assignments.map((a) => api(`/garage/assignments/${a.assignment_id}`).catch(() => a))
  );
}

export default function Queue() {
  const { data, loading, error, reload } = useLoad(loadQueue, []);
  const [tab, setTab] = useState("open");
  const [q, setQ] = useState("");
  const [type, setType] = useState("");

  if (loading) return <p className="state">Loading assignments…</p>;
  if (!data)
    return (
      <div className="state">
        <p className="error" role="alert">{error.message}</p>
        <button onClick={reload}>Retry</button>
      </div>
    );

  const inTab = (a, key) => TABS.find((t) => t[0] === key)[2].includes(a.status);
  const needle = q.trim().toLowerCase();
  const rows = data
    .filter((a) => inTab(a, tab))
    .filter((a) => !type || a.incident?.claim_type === type)
    .filter((a) =>
      !needle ||
      [a.claim_id, a.vehicle?.make_model, a.vehicle?.reg_no, a.incident?.description, a.instructions]
        .join(" ").toLowerCase().includes(needle))
    .sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999") || a.created_at.localeCompare(b.created_at));
  const types = [...new Set(data.map((a) => a.incident?.claim_type).filter(Boolean))];

  return (
    <>
      <div className="head">
        <h1>Assignments</h1>
        <button onClick={reload}>Refresh</button>
      </div>
      {error && <p className="error" role="alert">{error.message}</p>}
      <nav className="tabs" aria-label="Workload">
        {TABS.map(([key, label]) => (
          <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
            {label} <b>{data.filter((a) => inTab(a, key)).length}</b>
          </button>
        ))}
      </nav>
      <div className="filters">
        <input type="search" aria-label="Search assignments" placeholder="Search claim, vehicle, registration, incident" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="Incident type" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All incident types</option>
          {types.map((t) => <option key={t} value={t}>{words(t)}</option>)}
        </select>
      </div>
      {rows.length === 0 ? (
        <p className="state">{data.length ? "No assignments match this view." : "No assignments yet. They appear here when a claims officer assigns one to your garage."}</p>
      ) : (
        <ul className="queue">
          {rows.map((a) => (
            <li key={a.assignment_id}>
              <a href={`#/assignment/${a.assignment_id}`}>
                <div>
                  <strong>{a.vehicle ? `${a.vehicle.make_model} · ${a.vehicle.reg_no}` : a.claim_id}</strong>
                  <span className="muted">{a.claim_id}{a.incident && ` · ${words(a.incident.claim_type)} on ${day(a.incident.date)}`}</span>
                  {a.incident?.description && <span className="clip">{a.incident.description}</span>}
                  {a.instructions && <span className="clip"><em>Officer:</em> {a.instructions}</span>}
                </div>
                <div className="meta">
                  <span className={`badge ${STATUS[a.status]?.tone}`}>{STATUS[a.status]?.label ?? a.status}</span>
                  <span>{a.due_date ? `Due ${day(a.due_date)}` : "No deadline"}</span>
                  <span className="muted">Assigned {day(a.created_at)}</span>
                </div>
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
