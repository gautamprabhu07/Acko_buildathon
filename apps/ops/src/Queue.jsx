import React, { useEffect, useMemo, useState } from "react";
import {
  formatINR,
  payoutCell,
  ageLabel,
  slaState,
  slaReason,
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

// Chart colour per status family (compact, consistent with badges)
const STATUS_BAR_COLOR = {
  DOCS_PENDING: "#d99a1b",
  MANUAL_REVIEW: "#0e7268",
  SENIOR_REVIEW: "#24425a",
  CUSTOMER_CONFIRMATION_PENDING: "#7d9aa8",
  REJECT_RECOMMENDED: "#a13530",
  FAST_TRACK_APPROVED: "#3f9d63",
  APPROVED: "#3f9d63",
  SETTLED: "#2f6b3c",
  REJECTED: "#a13530",
  AUTO_CLOSED: "#c9c0ae",
};

const SORTS = [
  ["urgency", "Urgency (ranked, reasons shown)"],
  ["status_updated_at", "Last update"],
  ["reported_at", "Reported date"],
  ["estimated_payable_inr", "Payout"],
  ["claim_id", "Claim ID"],
];

const URGENCY_EXPLAIN =
  "Ranking: 1pt per 24h in current status + 3 for a B5 SLA breach + 1 when due soon + 1 per flag + 2 when documents are missing + 1 for high value. Hover a row to see its reasons.";

function Metric({ value, label, hint, tone }) {
  return (
    <div className={`metric ${tone ?? ""}`}>
      <div className="m-value">{value}</div>
      <div className="m-label">{label}</div>
      {hint && <div className="m-hint">{hint}</div>}
    </div>
  );
}

/** Compact single-bar status distribution — real counts from the queue. */
function StatusDistribution({ claims }) {
  const counts = useMemo(() => {
    const m = new Map();
    for (const c of claims) m.set(c.status, (m.get(c.status) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [claims]);
  const total = claims.length || 1;

  return (
    <div className="dist">
      <div className="dist-bar" role="img" aria-label="Claims by status">
        {counts.map(([s, n]) => (
          <span
            key={s}
            className="dist-seg"
            style={{ width: `${(n / total) * 100}%`, background: STATUS_BAR_COLOR[s] ?? "#888" }}
            title={`${s.replaceAll("_", " ")} — ${n} claim${n > 1 ? "s" : ""}`}
          />
        ))}
      </div>
      <div className="dist-legend">
        {counts.map(([s, n]) => (
          <span key={s} className="dist-item" title={s}>
            <i style={{ background: STATUS_BAR_COLOR[s] ?? "#888" }} />
            {s.replaceAll("_", " ").toLowerCase()} <b>{n}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

export function Queue({ claims, metrics, meta, loadError, selectedId, activeClaimId, onOpen, onQueryChange, onRetry, overview }) {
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

  const rows = useMemo(() => {
    if (!claims) return null;
    let r = [...claims];
    if (openOnly) r = r.filter((c) => slaState(c) !== "closed");
    if (sort === "urgency") {
      r.sort((a, b) => urgencyScore(b).score - urgencyScore(a).score);
      if (order === "asc") r.reverse();
    }
    return r;
  }, [claims, openOnly, sort, order]);

  const hasFilters = q || status || claimType || flag || docsMissing;

  return (
    <main className={`queue-pane ${overview ? "overview" : ""}`}>
      {metrics && (
        <div className="metrics" title="Counts cover the whole queue; SLA states follow the B5 job rules">
          <Metric value={metrics.open} label="Open claims" hint={`of ${metrics.total} total`} />
          <Metric
            value={metrics.breach}
            label="B5 breaches"
            tone={metrics.breach ? "tone-danger" : ""}
            hint={metrics.warn ? `+${metrics.warn} due within 12h` : "none due soon"}
          />
          <Metric value={metrics.docsPending} label="Awaiting docs" hint="open · documents missing" />
          <Metric
            value={metrics.approvedToday}
            label="In approved states"
            tone="tone-teal"
            hint="approved / fast-tracked now"
          />
          <Metric
            value={formatINR(metrics.payable)}
            label="Est. payable · all claims"
            hint="engine estimates, queue-wide"
          />
        </div>
      )}

      {overview && claims && claims.length > 0 && <StatusDistribution claims={claims} />}

      <div className="toolbar">
        <input
          type="search"
          placeholder="Search claim ID, reg no, holder, description…  (press /)"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setQ("")}
          aria-label="Search claims"
          data-search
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
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort" title={URGENCY_EXPLAIN}>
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
                <th title="Derived from the B5 job rules: 72h reminder clock, 15-day auto-close, 48h review limit">SLA (B5)</th>
                <th>Age</th>
                <th>Flags</th>
                <th>Documents</th>
                <th className="num" title="Engine estimate. “Pending” = not yet computed; ₹0 = computed and zero">
                  Payout ₹
                </th>
                <th>Garage</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const sla = slaState(c);
                const missing = c.missing_documents ?? [];
                const flags = c.flags ?? [];
                const closed = sla === "closed";
                const urgency = sort === "urgency" ? urgencyScore(c) : null;
                const payout = payoutCell(c.estimated_payable_inr);
                // Highlight only the claim whose detail is actually loaded.
                const active = activeClaimId === c.claim_id;
                return (
                  <tr
                    key={c.claim_id}
                    className={`${active ? "selected" : ""} ${closed ? "closed" : ""}`}
                    onClick={() => onOpen(c.claim_id)}
                    title={urgency && urgency.reasons.length ? `Why this rank: ${urgency.reasons.join(" · ")}` : undefined}
                  >
                    <td>
                      <span className="claim-id">{c.claim_id}</span>
                      {urgency && (
                        <span className="rank-badge" title={URGENCY_EXPLAIN}>
                          #{urgency.score.toFixed(1)}
                        </span>
                      )}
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
                      <span className={`sla-dot sla-${sla}`} title={slaReason(c)} />
                      {SLA_LABEL[sla]}
                      <span className="sub" title={slaReason(c)}>{slaReason(c)}</span>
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
                      {payout ?? <span className="payout-pending">Pending</span>}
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
