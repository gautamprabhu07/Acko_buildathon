import React, { useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import {
  formatINR,
  ageLabel,
  slaState,
  SLA_LABEL,
  urgencyScore,
  formatDate,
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

const SORTS = [
  ["status_updated_at", "Last update"],
  ["urgency", "Urgency (SLA + flags)"],
  ["reported_at", "Reported date"],
  ["estimated_payable_inr", "Payout"],
  ["claim_id", "Claim ID"],
];

function Metric({ value, label, hint, tone }) {
  return (
    <div className={`metric ${tone ?? ""}`}>
      <div className="m-value">{value}</div>
      <div className="m-label">{label}</div>
      {hint && <div className="m-hint">{hint}</div>}
    </div>
  );
}

export function Queue({ claims, metrics, meta, loadError, selectedId, onOpen, onQueryChange, onRetry }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [claimType, setClaimType] = useState("");
  const [flag, setFlag] = useState("");
  const [docsMissing, setDocsMissing] = useState(false);
  const [openOnly, setOpenOnly] = useState(true);
  const [sort, setSort] = useState("urgency");
  const [order, setOrder] = useState("desc");

  const statuses = meta?.statuses ?? [];
  const claimTypes = meta?.claim_types ?? [];
  const flagMeanings = meta?.flag_meanings ?? {};
  const flagNames = Object.keys(flagMeanings);

  const query = useMemo(
    () => ({
      q: q.trim() || undefined,
      status: status || undefined,
      claim_type: claimType || undefined,
      flag: flag || undefined,
      docs_missing: docsMissing ? "true" : undefined,
      sort: sort === "urgency" ? "status_updated_at" : sort,
      order,
    }),
    [q, status, claimType, flag, docsMissing, sort, order]
  );

  // debounce server queries — App refetches the filtered list against /api/ops/claims
  useEffect(() => {
    const t = setTimeout(() => onQueryChange(query), 250);
    return () => clearTimeout(t);
  }, [query, onQueryChange]);

  // server fetches with the same params via App's poller; the table rows come
  // from props, but urgency sorting happens here (client-side).
  const rows = useMemo(() => {
    if (!claims) return null;
    let r = [...claims];
    if (openOnly) r = r.filter((c) => slaState(c) !== "closed");
    if (sort === "urgency") {
      r.sort((a, b) => urgencyScore(b) - urgencyScore(a));
      if (order === "asc") r.reverse();
    }
    return r;
  }, [claims, openOnly, sort, order]);

  const hasFilters = q || status || claimType || flag || docsMissing;

  return (
    <main className="queue-pane">
      {metrics && (
        <div className="metrics">
          <Metric value={metrics.open} label="Open claims" hint={`of ${metrics.total} total`} />
          <Metric
            value={metrics.breach}
            label="SLA breach"
            tone={metrics.breach ? "tone-danger" : ""}
            hint={metrics.warn ? `+${metrics.warn} at risk` : "none at risk"}
          />
          <Metric value={metrics.docsPending} label="Awaiting docs" hint="open, documents missing" />
          <Metric
            value={metrics.approvedToday}
            label="Approved"
            tone="tone-teal"
            hint="approved / fast-tracked"
          />
          <Metric
            value={formatINR(metrics.payable)}
            label="Est. payable (all)"
            hint="engine estimate, queue-wide"
          />
        </div>
      )}

      <div className="toolbar">
        <input
          type="search"
          placeholder="Search claim ID, reg no, holder, description…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-label="Search claims"
        />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
          <option value="">All statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {s.replaceAll("_", " ")}
            </option>
          ))}
        </select>
        <select value={claimType} onChange={(e) => setClaimType(e.target.value)} aria-label="Claim type filter">
          <option value="">All types</option>
          {claimTypes.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort">
          {SORTS.map(([v, l]) => (
            <option key={v} value={v}>
              Sort: {l}
            </option>
          ))}
        </select>
        <button className="btn ghost" onClick={() => setOrder(order === "desc" ? "asc" : "desc")}>
          {order === "desc" ? "↓ desc" : "↑ asc"}
        </button>
        <label style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12 }}>
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Open only
        </label>
        <span className="count">{rows ? `${rows.length} shown` : "…"}</span>
      </div>

      <div className="filter-row">
        <div className="chips">
          <span className="lbl">Flag</span>
          {flagNames.map((f) => (
            <button
              key={f}
              className={`chip ${flag === f ? "active" : ""}`}
              onClick={() => setFlag(flag === f ? "" : f)}
              title={flagMeanings[f]}
            >
              {f.replaceAll("_", " ")}
            </button>
          ))}
          <button
            className={`chip ${docsMissing ? "active" : ""}`}
            onClick={() => setDocsMissing(!docsMissing)}
          >
            Docs missing
          </button>
          {hasFilters && (
            <button
              className="chip clear"
              onClick={() => {
                setQ("");
                setStatus("");
                setClaimType("");
                setFlag("");
                setDocsMissing(false);
              }}
            >
              Clear all
            </button>
          )}
        </div>
      </div>

      {loadError && (
        <div className="error-box">
          <div>{loadError}</div>
          <button className="btn" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      {!loadError && !rows && <div className="empty">Loading queue…</div>}

      {!loadError && rows && rows.length === 0 && (
        <div className="empty">No claims match these filters.</div>
      )}

      {!loadError && rows && rows.length > 0 && (
        <div className="table-wrap">
          <table className="claims">
            <thead>
              <tr>
                <th>Claim</th>
                <th>Status</th>
                <th>SLA</th>
                <th>Age</th>
                <th>Flags</th>
                <th>Documents</th>
                <th className="num">Payout ₹</th>
                <th>Garage</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const sla = slaState(c);
                const missing = c.missing_documents ?? [];
                const flags = c.flags ?? [];
                const closed = sla === "closed";
                return (
                  <tr
                    key={c.claim_id}
                    className={`${selectedId === c.claim_id ? "selected" : ""} ${closed ? "closed" : ""}`}
                    onClick={() => onOpen(c.claim_id)}
                  >
                    <td>
                      <span className="claim-id">{c.claim_id}</span>
                      <span className="sub">
                        {c.holder_first_name} · {c.vehicle_reg_no} · {c.claim_type}
                      </span>
                    </td>
                    <td>
                      <span className={`status-badge ${STATUS_TONE[c.status] ?? "st-closed"}`}>
                        {c.status.replaceAll("_", " ")}
                      </span>
                      <span className="sub">{formatDate(c.incident_date)} incident</span>
                    </td>
                    <td>
                      <span className={`sla-dot sla-${sla}`} title={SLA_LABEL[sla]} />
                      {SLA_LABEL[sla]}
                      <span className="sub">
                        upd. {ageLabel(c.status_updated_at)} ago
                      </span>
                    </td>
                    <td>{ageLabel(c.reported_at)}</td>
                    <td>
                      {flags.length === 0
                        ? "—"
                        : flags.map((f) => (
                            <span key={f} className={`flag-pill ${HOT_FLAGS.has(f) ? "hot" : ""}`} title={flagMeanings[f] ?? f}>
                              {f.replaceAll("_", " ")}
                            </span>
                          ))}
                    </td>
                    <td>
                      {missing.length === 0 ? (
                        <span className="docs-ok">Complete</span>
                      ) : (
                        <span className="docs-miss">{missing.length} missing</span>
                      )}
                    </td>
                    <td className="num">
                      {c.estimated_payable_inr ?? "—"}
                      {c.approved_amount_inr != null && (
                        <span className="sub">app. {formatINR(c.approved_amount_inr)}</span>
                      )}
                    </td>
                    <td>
                      {c.garage_name}
                      <span className="sub">{c.garage_network ? "network" : "non-network"}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
