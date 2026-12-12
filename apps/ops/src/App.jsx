import React, { useCallback, useEffect, useRef, useState } from "react";
import { api, session, onSessionExpired } from "./api.js";
import { Queue } from "./Queue.jsx";
import { Detail } from "./Detail.jsx";
import { Login } from "./Login.jsx";

const REFRESH_MS = 20000;

export default function App() {
  const [user, setUser] = useState(() => session.get());
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    onSessionExpired(() => {
      session.clear();
      setNotice("Your session ended. Sign in again.");
      setUser(null);
    });
  }, []);

  const signOut = () => {
    api.logout().catch(() => {});
    session.clear();
    setNotice(null);
    setUser(null);
  };

  if (!user) return <Login notice={notice} onSignedIn={setUser} />;
  return <Workspace user={user} onSignOut={signOut} />;
}

function Workspace({ user, onSignOut }) {
  const [claims, setClaims] = useState(null);
  const [meta, setMeta] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [detailError, setDetailError] = useState(null);
  const [toast, setToast] = useState(null);
  // Guards every async result against a claim switch.
  const selectedRef = useRef(null);
  const toastTimer = useRef(null);

  const showToast = useCallback((msg, error = false) => {
    setToast({ msg, error });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), error ? 7000 : 3500);
  }, []);

  useEffect(() => {
    api.meta().then(setMeta).catch(() => {});
  }, []);

  const loadQueue = useCallback(async () => {
    try {
      setClaims((await api.opsClaims()).claims);
      setLoadError(null);
    } catch (e) {
      setLoadError(e.message);
    }
  }, []);

  // Keeps the newest version: a slow poll must not overwrite a fresher write.
  const applyDetail = useCallback((claim) => {
    if (claim.claim_id !== selectedRef.current) return;
    setDetail((d) => (d?.claim_id === claim.claim_id && d.version > claim.version ? d : claim));
    setDetailError(null);
  }, []);

  const loadDetail = useCallback(
    async (claimId) => {
      try {
        applyDetail(await api.opsClaim(claimId));
      } catch (e) {
        if (claimId === selectedRef.current) setDetailError(e.message);
      }
    },
    [applyDetail]
  );

  useEffect(() => {
    const tick = () => {
      loadQueue();
      if (selectedRef.current) loadDetail(selectedRef.current);
    };
    tick();
    const t = setInterval(tick, REFRESH_MS);
    window.addEventListener("focus", tick);
    return () => {
      clearInterval(t);
      window.removeEventListener("focus", tick);
    };
  }, [loadQueue, loadDetail]);

  const openClaim = useCallback(
    (claimId) => {
      selectedRef.current = claimId;
      setSelectedId(claimId);
      setDetail((d) => (d?.claim_id === claimId ? d : null));
      setDetailError(null);
      if (claimId) loadDetail(claimId);
    },
    [loadDetail]
  );

  /** Run a write. On a failure (including a version conflict) reload both views. */
  const act = useCallback(
    async (claimId, fn, successMsg) => {
      try {
        const fresh = await fn();
        if (fresh?.version !== undefined && fresh.claim_id === claimId) applyDetail(fresh);
        else await loadDetail(claimId);
        showToast(successMsg);
        loadQueue();
        return { ok: true };
      } catch (e) {
        showToast(e.message, true);
        loadDetail(claimId);
        loadQueue();
        return { ok: false, error: e.message };
      }
    },
    [applyDetail, loadDetail, loadQueue, showToast]
  );

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand">
          <strong>ClaimDesk</strong>
          <span>Claims Operations</span>
        </div>
        <div className="spacer" />
        <div className="conn">
          <span className={`conn-dot ${loadError ? "bad" : ""}`} />
          {loadError ? "API problem" : user.display_name}
        </div>
        <button className="btn-top" onClick={onSignOut}>
          Sign out
        </button>
      </header>

      <div className="workspace">
        <Queue claims={claims} meta={meta} loadError={loadError} activeClaimId={selectedId} onOpen={openClaim} onRetry={loadQueue} overview={!selectedId} />
        {selectedId && (
          // Keyed by claim: dialogs, forms and copilot state never cross claims.
          <Detail key={selectedId} claimId={selectedId} detail={detail?.claim_id === selectedId ? detail : null} error={detailError} meta={meta} act={act} onClear={() => openClaim(null)} />
        )}
      </div>

      {toast && (
        <div className={`toast ${toast.error ? "error" : ""}`} role="status">
          {toast.msg}
        </div>
      )}
    </div>
  );
}
