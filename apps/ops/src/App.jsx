import React, { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "./api.js";
import { Queue } from "./Queue.jsx";
import { Detail } from "./Detail.jsx";
import { slaState } from "./format.js";

const REFRESH_MS = 30000;

export default function App() {
  const [allClaims, setAllClaims] = useState(null); // unfiltered, for metrics
  const [claims, setClaims] = useState(null); // filtered rows for the table
  const [meta, setMeta] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [detailError, setDetailError] = useState(null);
  const [toast, setToast] = useState(null);
  const [healthy, setHealthy] = useState(true);

  const showToast = useCallback((msg, error = false) => {
    setToast({ msg, error });
    window.setTimeout(() => setToast(null), error ? 6000 : 3500);
  }, []);

  useEffect(() => {
    api.meta().then(setMeta).catch(() => {}); // statuses/labels degrade gracefully
  }, []);

  // currentQueryRef lets the refresher re-run the exact filtered query
  const currentQueryRef = React.useRef({});

  const loadQueue = useCallback(async () => {
    try {
      const [all, list] = await Promise.all([
        api.opsClaims({ sort: "status_updated_at", order: "desc" }),
        api.opsClaims(currentQueryRef.current),
      ]);
      setAllClaims(all.claims);
      setClaims(list.claims);
      setLoadError(null);
      setHealthy(true);
    } catch (e) {
      setLoadError(e.message);
      setHealthy(false);
    }
  }, []);

  // Called (debounced) by the Queue whenever filters/sort change.
  const applyQuery = useCallback(
    (query) => {
      currentQueryRef.current = query;
      loadQueue();
    },
    [loadQueue]
  );

  useEffect(() => {
    loadQueue();
    const t = setInterval(loadQueue, REFRESH_MS);
    return () => clearInterval(t);
  }, [loadQueue]);

  // "/" focuses search from anywhere (except while typing in a field).
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== "/" || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName)) return;
      e.preventDefault();
      document.querySelector("[data-search]")?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const openClaim = useCallback(async (claimId) => {
    setSelectedId(claimId);
    setDetailError(null);
    setDetail(null);
    try {
      setDetail(await api.opsClaim(claimId));
    } catch (e) {
      setDetailError(e.message);
    }
  }, []);

  const closeClaim = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
    setDetailError(null);
  }, []);

  const refreshDetail = useCallback(async () => {
    if (!selectedId) return;
    try {
      setDetail(await api.opsClaim(selectedId));
      setDetailError(null);
    } catch (e) {
      setDetailError(e.message);
    }
  }, [selectedId]);

  const act = useCallback(
    async (fn, successMsg) => {
      try {
        await fn();
        showToast(successMsg);
        await Promise.all([refreshDetail(), loadQueue()]);
        return true;
      } catch (e) {
        showToast(e.message, true);
        return false;
      }
    },
    [refreshDetail, loadQueue, showToast]
  );

  // ---- metrics over the whole queue (not the filtered slice) ----
  const metrics = useMemo(() => {
    if (!allClaims) return null;
    const open = allClaims.filter((c) => slaState(c) !== "closed");
    const breach = open.filter((c) => slaState(c) === "breach").length;
    const warn = open.filter((c) => slaState(c) === "warn").length;
    const docsPending = allClaims.filter(
      (c) => (c.missing_documents ?? []).length > 0 && slaState(c) !== "closed"
    ).length;
    const approvedNow = allClaims.filter(
      (c) => ["APPROVED", "FAST_TRACK_APPROVED"].includes(c.status)
    ).length;
    const payable = allClaims.reduce((s, c) => s + (c.estimated_payable_inr ?? 0), 0);
    return { total: allClaims.length, open: open.length, breach, warn, docsPending, approvedToday: approvedNow, payable };
  }, [allClaims]);

  // Highlight follows the claim whose detail is actually loaded, never a
  // stale selection from before a refresh/filter change.
  const activeClaimId = detail?.claim_id ?? null;

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <strong>ClaimDesk</strong>
          <span>Claims Operations</span>
        </div>
        <div className="spacer" />
        <div className="conn">
          <span className={`conn-dot ${healthy ? "" : "bad"}`} />
          {healthy ? "API connected" : "API unreachable"}
        </div>
      </header>

      <div className="workspace">
        <Queue
          claims={claims}
          metrics={metrics}
          meta={meta}
          loadError={loadError}
          selectedId={selectedId}
          activeClaimId={activeClaimId}
          onOpen={openClaim}
          onQueryChange={applyQuery}
          onRetry={loadQueue}
          overview={!selectedId}
        />
        <Detail
          detail={detail}
          error={detailError}
          selectedId={selectedId}
          meta={meta}
          onAct={act}
          onClear={closeClaim}
        />
      </div>

      {toast && <div className={`toast ${toast.error ? "error" : ""}`}>{toast.msg}</div>}
    </div>
  );
}
