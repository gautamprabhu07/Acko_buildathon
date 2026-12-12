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
  STATUS_TONE,
  STAGES,
  stageOf,
  nextOwner,
  words,
  isOpen,
} from "./format.js";

const HOT_FLAGS = new Set(["POLICY_INACTIVE", "EXCLUSION", "TOTAL_LOSS_CANDIDATE"]);

// Chart colour per status family (compact, consistent with badges)
const STATUS_BAR_COLOR = {
  DOCS_PENDING: "#d99a1b",
  GARAGE_ASSESSMENT_PENDING: "#e6bd63",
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
  ["incident_date", "Incident date"],
  ["estimated_payable_inr", "Payout"],
  ["claim_id", "Claim ID"],
];

const URGENCY_EXPLAIN =
  "Ranking: 1pt per 24h in current status + 3 for a B5 SLA breach + 1 when due soon + 1 per flag + 2 when documents are missing + 1 for high value. Hover a row to see its reasons.";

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

export function Queue({ claims, meta, loadError, activeClaimId, onOpen, onRetry, overview }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [claimType, setClaimType] = useState("");
  const [flag, setFlag] = useState("");
  const [stage, setStage] = useState("");
  const [openOnly, setOpenOnly] = useState(true);
  const [sort, setSort] = useState("urgency");
  const [order, setOrder] = useState("desc");

  const statuses = meta?.statuses ?? [];
  const claimTypes = meta?.claim_types ?? [];
  const flagMeanings = meta?.flag_meanings ?? {};
  const flagNames = useMemo(() => [...new Set((claims ?? []).flatMap((c) => c.flags ?? []))].sort(), [claims]);

  const counts = useMemo(() => {
    const m = {};
    for (const c of claims ?? []) m[stageOf(c)] = (m[stageOf(c)] ?? 0) + 1;
    return m;
  }, [claims]);
  const breaches = (claims ?? []).filter((c) => slaState(c) === "breach").length;

  // Press "/" to search.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "/" || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      e.preventDefault();
      document.querySelector("[data-search]")?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const rows = useMemo(() => {
    if (!claims) return null;
    const needle = q.trim().toLowerCase();
    const r = claims.filter(
      (c) =>
        (!needle || [c.claim_id, c.holder_first_name, c.vehicle_reg_no, c.policy_no, c.garage?.name].some((v) => v?.toLowerCase().includes(needle))) &&
        (!status || c.status === status) &&
        (!claimType || c.claim_type === claimType) &&
        (!flag || (c.flags ?? []).includes(flag)) &&
        (!stage || stageOf(c) === stage) &&
        (!openOnly || stage === "decided" || status || isOpen(c.status))
    );
    const key =
      sort === "urgency" ? (c) => urgencyScore(c).score
      : sort === "status_updated_at" ? (c) => c.updated_at
      : (c) => c[sort] ?? (sort === "estimated_payable_inr" ? -1 : "");
    r.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : a.claim_id.localeCompare(b.claim_id)));
    if (order === "desc") r.reverse();
    return r;
  }, [claims, q, status, claimType, flag, stage, openOnly, sort, order]);

  const hasFilters = q || status || claimType || flag || stage;
  const clear = () => {
    setQ("");
    setStatus("");
    setClaimType("");
    setFlag("");
    setStage("");
  };

  return (
    <main className={`queue-pane ${overview ? "overview" : "compact"}`}>
      {claims && (
        <nav className="stages" aria-label="Claim lifecycle">
          {STAGES.filter(([k]) => k !== "customer" || counts[k]).map(([k, label]) => (
            <button key={k} className={`stage ${stage === k ? "active" : ""}`} aria-pressed={stage === k} onClick={() => setStage(stage === k ? "" : k)}>
              <b>{counts[k] ?? 0}</b>
              <span>{label}</span>
            </button>
          ))}
        </nav>
      )}

      {overview && claims && claims.length > 0 && <StatusDistribution claims={claims} />}

      <div className="toolbar">
        <input type="search" placeholder="Search claim, holder, reg no, garage  (/)" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search claims" data-search />
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status filter">
          <option value="">All statuses</option>
          {statuses.map((s) => (
            <option key={s} value={s}>{words(s)}</option>
          ))}
        </select>
        <select value={claimType} onChange={(e) => setClaimType(e.target.value)} aria-label="Claim type filter">
          <option value="">All types</option>
          {claimTypes.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
        <select value={flag} onChange={(e) => setFlag(e.target.value)} aria-label="Flag filter">
          <option value="">All flags</option>
          {flagNames.map((f) => (
            <option key={f} value={f}>{words(f)}</option>
          ))}
        </select>
        <select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort" title={URGENCY_EXPLAIN}>
          {SORTS.map(([v, l]) => (
            <option key={v} value={v}>Sort: {l}</option>
          ))}
        </select>
        <button className="btn ghost" onClick={() => setOrder(order === "desc" ? "asc" : "desc")}>
          {order === "desc" ? "↓ desc" : "↑ asc"}
        </button>
        <label className="check">
          <input type="checkbox" checked={openOnly} onChange={(e) => setOpenOnly(e.target.checked)} />
          Open only
        </label>
        {hasFilters && (
          <button className="chip clear" onClick={clear}>Clear filters</button>
        )}
        <span className="count">
          {rows ? `${rows.length} shown` : "…"}
          {breaches > 0 && <b className="breach-count"> · {breaches} B5 breach{breaches > 1 ? "es" : ""}</b>}
        </span>
      </div>

      {loadError && (
        <div className="error-box">
          <div>{loadError}</div>
          <button className="btn" onClick={onRetry}>Retry</button>
        </div>
      )}
      {!loadError && !rows && <div className="empty">Loading queue…</div>}
      {rows && rows.length === 0 && <div className="empty">No claims match these filters.</div>}

      {rows && rows.length > 0 && (
        <div className="table-wrap">
          <table className="claims">
            <thead>
              <tr>
                <th>Claim</th>
                <th>Status</th>
                <th>Next step</th>
                <th className="wide-only" title="B5 job rules: 72h reminders, 15-day auto-close, 48h review limit">SLA (B5)</th>
                <th className="wide-only">Flags</th>
                <th className="wide-only">Documents</th>
                <th className="num money" title="Engine estimate">Payable</th>
                <th className="wide-only">Garage</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const sla = slaState(c);
                const missing = c.missing_documents ?? [];
                const flags = c.flags ?? [];
                const urgency = sort === "urgency" ? urgencyScore(c) : null;
                const payout = payoutCell(c.estimated_payable_inr);
                const active = activeClaimId === c.claim_id;
                return (
                  <tr
                    key={c.claim_id}
                    className={`${active ? "selected" : ""} ${sla === "closed" ? "closed" : ""}`}
                    onClick={() => onOpen(c.claim_id)}
                    title={urgency?.reasons.length ? `Why this rank: ${urgency.reasons.join(" · ")}` : undefined}
                  >
                    <td>
                      <button className="claim-id" onClick={(e) => { e.stopPropagation(); onOpen(c.claim_id); }} aria-current={active || undefined}>
                        {c.claim_id}
                      </button>
                      <span className="sub">{c.holder_first_name} · {c.vehicle_reg_no} · {c.claim_type}</span>
                    </td>
                    <td>
                      <span className={`status-badge ${STATUS_TONE[c.status] ?? "st-closed"}`}>{words(c.status)}</span>
                      <span className="sub">{formatDate(c.incident_date)}</span>
                    </td>
                    <td className="wrap next">
                      {nextOwner(c)}
                      {c.document_request_status === "OPEN" && <span className="sub docs-miss">Documents requested</span>}
                      {sla === "breach" && <span className="sub breach-count">B5 breach</span>}
                    </td>
                    <td className="wide-only">
                      <span className={`sla-dot sla-${sla}`} />
                      {SLA_LABEL[sla]}
                      <span className="sub clip" title={slaReason(c)}>{slaReason(c)}</span>
                    </td>
                    <td className="wide-only">
                      {flags.length === 0
                        ? "—"
                        : flags.map((f) => (
                            <span key={f} className={`flag-pill ${HOT_FLAGS.has(f) ? "hot" : ""}`} title={flagMeanings[f] ?? f}>
                              {words(f)}
                            </span>
                          ))}
                    </td>
                    <td className="wide-only">
                      {missing.length === 0 ? <span className="docs-ok">Complete</span> : <span className="docs-miss">{missing.length} missing</span>}
                    </td>
                    <td className="num money">
                      {payout ?? <span className="payout-pending">Not calculated</span>}
                      {c.approved_amount_inr != null && <span className="sub">approved {formatINR(c.approved_amount_inr)}</span>}
                    </td>
                    <td className="wide-only">
                      {c.garage ? (
                        <>
                          {c.garage.name}
                          <span className="sub">{c.garage.network ? "network" : "non-network"}</span>
                        </>
                      ) : "—"}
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
