import React, { useCallback, useEffect, useState } from "react";
import { Link } from "../lib/router.jsx";
import { api } from "../lib/api.js";
import { useMeta } from "../App.jsx";
import UploadSlot, { StoredFile, fileMap } from "../components/Uploader.jsx";
import { ErrorNote, useBusy } from "../components/ClaimParts.jsx";
import SignIn from "../components/SignIn.jsx";
import { needsGarage } from "../lib/draft.js";
import { GARAGE_PROMISE, STATUS, TERMINAL, TYPES, docLabel, formatDate, formatDateTime, inr } from "../lib/format.js";

const ASSESSMENT = {
  NOT_REQUESTED: ["A claims officer is preparing the garage assignment.", "assign"],
  REQUESTED: ["Your garage has been assigned. We're waiting for them to accept.", "assign"],
  IN_PROGRESS: ["Inspection in progress: your garage has accepted and will report its findings.", "inspect"],
  DECLINED: ["The garage couldn't take this on. A claims officer is arranging what happens next.", "assign"],
  SUBMITTED: ["The assessment is in. A claims officer is reviewing it.", "review"],
  REVISION_REQUESTED: ["The officer asked the garage to revise its assessment.", "inspect"],
  ACCEPTED: ["The officer has accepted the assessment. A decision comes next.", "review"],
};

/** Only stages the backend's state can actually tell apart. */
function stagesFor(claim, repair) {
  const stages = [
    ["filed", "Claim filed"],
    ["documents", "Documents"],
    ...(repair ? [["assign", "Garage assigned"], ["inspect", "Inspection"], ["review", "Officer review"]] : [["review", "Senior review"]]),
    ["decision", "Decision"],
  ];
  let now = "review";
  if (TERMINAL.includes(claim.status)) now = "decision";
  else if (claim.documents.missing.length || claim.document_requests.some((r) => r.status === "OPEN")) now = "documents";
  else if (claim.status === "REJECT_RECOMMENDED") now = "review";
  else if (repair) now = ASSESSMENT[claim.assessment_state]?.[1] ?? "assign";
  return { stages, at: stages.findIndex(([k]) => k === now) };
}

function headline(claim, repair) {
  const open = claim.document_requests.find((r) => r.status === "OPEN");
  if (claim.status === "APPROVED" || claim.status === "SETTLED" || claim.status === "FAST_TRACK_APPROVED")
    return ["Your claim is approved.", "Nothing more is needed from you."];
  if (claim.status === "REJECTED") return ["This claim was not approved.", "No payout is made. The officer's explanation is in the history below."];
  if (claim.status === "AUTO_CLOSED") return ["This claim was closed.", "The required documents didn't arrive in time."];
  if (open) return ["Your claims officer needs something from you.", "Upload the items below and send them back. Your claim stays where it is."];
  if (claim.documents.missing.length) return ["Upload your remaining documents.", "Your claim can't move forward until these arrive."];
  if (claim.status === "CUSTOMER_CONFIRMATION_PENDING") return ["Decide whether to go ahead.", "Claiming would affect your no-claim bonus."];
  const none = "No action needed from you.";
  if (claim.document_requests.some((r) => r.status === "SUBMITTED"))
    return ["Your documents are waiting to be checked.", `${none} A claims officer will verify what you sent.`];
  if (claim.status === "REJECT_RECOMMENDED") return ["Your claim is in final checks.", `${none} A person reviews it before any decision.`];
  if (!repair) return ["A senior claims officer is reviewing your theft claim.", `${none} They may contact you, for example to see both keys.`];
  return [ASSESSMENT[claim.assessment_state]?.[0] ?? "Your claim is being reviewed.", none];
}

export default function ClaimTracking({ claimId, session, justFiled }) {
  if (!session)
    return (
      <div className="page narrow">
        <h1>Track claim {claimId}</h1>
        <SignIn heading="Sign in to see this claim" />
      </div>
    );
  return <Tracker key={claimId} claimId={claimId} justFiled={justFiled} />;
}

function Tracker({ claimId, justFiled }) {
  const { meta } = useMeta();
  const [claim, setClaim] = useState(null);
  const [error, setError] = useState("");

  const load = useCallback(
    () =>
      api.claim(claimId).then(
        (c) => {
          setClaim(c);
          setError("");
        },
        (e) => setError(e.status === 404 ? "We couldn't find that claim on your policy." : e.message)
      ),
    [claimId]
  );

  // Drop ?filed=1 so a reload doesn't announce the submission again.
  useEffect(() => {
    if (justFiled) window.history.replaceState({}, "", window.location.pathname);
  }, [justFiled]);

  // The officer and garage act elsewhere; keep the page current.
  useEffect(() => {
    load();
    const timer = setInterval(() => document.visibilityState === "visible" && load(), 15000);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
    };
  }, [load]);

  if (!claim)
    return (
      <div className="page narrow">
        <h1>Claim {claimId}</h1>
        {error ? <ErrorNote onRetry={load}>{error}</ErrorNote> : <p className="hint" role="status">Loading your claim…</p>}
        <p><Link to="/" className="link">Back to your claims</Link></p>
      </div>
    );

  const repair = needsGarage(meta, claim.claim_type);
  const closed = TERMINAL.includes(claim.status);
  const [title, sub] = headline(claim, repair);
  const { stages, at } = stagesFor(claim, repair);
  const [statusLabel, tone] = STATUS[claim.status] ?? [claim.status, "grey"];
  const open = closed ? null : claim.document_requests.find((r) => r.status === "OPEN");
  const acting = !closed && (open || claim.documents.missing.length > 0 || claim.status === "CUSTOMER_CONFIRMATION_PENDING");

  return (
    <div className="page tracking">
      {justFiled && <p className="notice green wide" role="status">Claim submitted. Your claim number is <strong>{claim.claim_id}</strong>.</p>}
      <header className="claim-head wide">
        <p>
          <Link to="/" className="link">Your claims</Link> / {claim.claim_id} · {TYPES[claim.claim_type]?.label} on {formatDate(claim.incident_date)}
          <span className={`chip ${tone}`}>{statusLabel}</span>
        </p>
        <h1>{title}</h1>
        <p className={`next${acting ? " act" : ""}`}>{sub}</p>
        {error && <ErrorNote onRetry={load}>Couldn't refresh: {error}</ErrorNote>}
      </header>

      <ol className="stages wide" aria-label="Claim progress">
        {stages.map(([key, label], i) => {
          const done = i < at || (closed && claim.status !== "AUTO_CLOSED" && i === at);
          return (
            <li key={key} className={done ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}>
              {closed && i > 0 && i < at ? <span className="skipped">{label}</span> : label}
            </li>
          );
        })}
      </ol>

      <div className="main-col">
        {open && <RequestCard key={open.request_id} claim={claim} request={open} onDone={setClaim} onStale={load} />}
        {!closed && claim.documents.missing.length > 0 && <MissingCard claim={claim} onDone={setClaim} />}
        {claim.status === "CUSTOMER_CONFIRMATION_PENDING" && <NcbCard claim={claim} onDone={setClaim} />}

        <Payout claim={claim} repair={repair} />

        <section>
          <h2>History</h2>
          <ol className="timeline">
            {[...claim.timeline].reverse().map((t, i) => (
              <li key={i}>
                <time>{formatDateTime(t.occurred_at)}</time>
                <p className="sentence">{t.note ?? t.action.replace(/_/g, " ").toLowerCase()}</p>
              </li>
            ))}
          </ol>
        </section>
      </div>

      <aside className="side-col">
        {repair && (
          <section>
            <h2>Garage</h2>
            {claim.garage ? (
              <p>
                <strong>{claim.garage.name}</strong><br />
                {claim.garage.city} · {claim.garage.network ? "Network, cashless" : "Non-network, you pay and are reimbursed"}
              </p>
            ) : (
              <p className="hint">No garage yet.</p>
            )}
          </section>
        )}
        <section>
          <h2>Your evidence</h2>
          {claim.files.length === 0 && <p className="hint">Nothing uploaded yet.</p>}
          <ul className="files">
            {claim.files.filter((f) => f.uploader_role === "customer").map((f) => (
              <StoredFile
                key={f.file_id}
                file={f}
                caption={`${docLabel(f.doc_type, meta)}${
                  f.verification_status === "ACCEPTED" ? " · Accepted" : f.verification_status === "REPLACEMENT_REQUESTED" ? " · Replacement asked" : " · Not yet verified"
                }`}
              />
            ))}
          </ul>
        </section>
        {claim.document_requests.filter((r) => r.status !== "OPEN").map((r) => (
          <section key={r.request_id}>
            <h2>Officer's request</h2>
            <p>{r.items.map((i) => docLabel(i.doc_type, meta)).join(", ")}</p>
            <p className="hint">{r.reason}</p>
            <p><span className={`chip ${r.status === "ACCEPTED" ? "green" : "blue"}`}>{r.status === "ACCEPTED" ? "Verified" : "Sent, waiting for verification"}</span></p>
          </section>
        ))}
        <section>
          <h2>What you told us</h2>
          <p>{claim.description}</p>
        </section>
      </aside>
    </div>
  );
}

function useSubmit(onDone, onStale) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(call) {
    setBusy(true);
    setError("");
    try {
      onDone(await call());
    } catch (err) {
      setError(err.message);
      setBusy(false);
      onStale?.();
    }
  }
  return { busy, error, run };
}

/** Uploads made for an existing claim survive a refresh until they're sent. */
function usePendingFiles(key) {
  const [files, setFiles] = useState(() => {
    try {
      return JSON.parse(sessionStorage.getItem(key)) ?? {};
    } catch {
      return {};
    }
  });
  useEffect(() => sessionStorage.setItem(key, JSON.stringify(files)), [key, files]);
  return [files, fileMap(setFiles), () => sessionStorage.removeItem(key)];
}

function RequestCard({ claim, request, onDone, onStale }) {
  const [files, map, forget] = usePendingFiles(`claimdesk.v2.request.${request.request_id}`);
  const [note, setNote] = useState("");
  const [uploading, onBusy] = useBusy();
  const { busy, error, run } = useSubmit((c) => { forget(); onDone(c); }, onStale);
  const ready = request.items.every((i) => files[i.doc_type]?.length);

  return (
    <section className="action-card" aria-labelledby="request-heading">
      <h2 id="request-heading">Requested by your claims officer</h2>
      <blockquote>{request.reason}</blockquote>
      {request.items.map((i) => (
        <UploadSlot key={i.doc_type} doc={i.doc_type} claimId={claim.claim_id} files={files[i.doc_type] ?? []} onBusy={onBusy} {...map} />
      ))}
      <label className="field">
        <span>Note for the officer (optional)</span>
        <textarea rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <ErrorNote>{error}</ErrorNote>}
      <button
        type="button"
        className="btn"
        disabled={!ready || busy || uploading}
        onClick={() =>
          run(() =>
            api.respond(
              claim.claim_id,
              request.request_id,
              request.items.map((i) => ({ doc_type: i.doc_type, file_ids: files[i.doc_type].map((f) => f.file_id) })),
              note
            )
          )
        }
      >
        {busy ? "Sending…" : "Send to my claims officer"}
      </button>
      {!ready && <p className="hint">Upload every requested item to send.</p>}
    </section>
  );
}

function MissingCard({ claim, onDone }) {
  const [files, map, forget] = usePendingFiles(`claimdesk.v2.missing.${claim.claim_id}`);
  const [uploading, onBusy] = useBusy();
  const { busy, error, run } = useSubmit((c) => { forget(); onDone(c); });
  const ids = claim.documents.missing.flatMap((d) => (files[d] ?? []).map((f) => f.file_id));

  return (
    <section className="action-card" aria-labelledby="missing-heading">
      <h2 id="missing-heading">Still required</h2>
      {claim.documents.missing.map((d) => (
        <UploadSlot key={d} doc={d} claimId={claim.claim_id} files={files[d] ?? []} onBusy={onBusy} {...map} />
      ))}
      {error && <ErrorNote>{error}</ErrorNote>}
      <button type="button" className="btn" disabled={!ids.length || busy || uploading} onClick={() => run(() => api.addDocuments(claim.claim_id, ids))}>
        {busy ? "Sending…" : "Add to my claim"}
      </button>
    </section>
  );
}

function NcbCard({ claim, onDone }) {
  const [advisory, setAdvisory] = useState("");
  const { busy, error, run } = useSubmit(onDone);

  useEffect(() => {
    api.notifications().then(
      (d) => setAdvisory(d.notifications.find((n) => n.claim_id === claim.claim_id && n.template === "NCB_ADVISORY")?.message ?? ""),
      () => {}
    );
  }, [claim.claim_id]);

  return (
    <section className="action-card">
      <h2>Is this claim worth making?</h2>
      <p>{advisory || "This payout may be smaller than the no-claim bonus you would lose at renewal."}</p>
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="actions">
        <button type="button" className="btn" disabled={busy} onClick={() => run(() => api.ncb(claim.claim_id, true))}>Continue with the claim</button>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => run(() => api.ncb(claim.claim_id, false))}>Keep my bonus instead</button>
      </div>
    </section>
  );
}

function Payout({ claim, repair }) {
  if (claim.status === "REJECTED" || claim.status === "AUTO_CLOSED" || claim.status === "REJECT_RECOMMENDED") return null;
  const b = claim.breakdown;
  if (claim.payout_state !== "CALCULATED" || claim.estimated_payable_inr === null)
    return (
      <section>
        <h2>Your payout</h2>
        <p className="notice">{repair ? GARAGE_PROMISE : "Your payout has not been calculated yet."}</p>
      </section>
    );

  const approved = claim.approved_amount_inr !== null;
  const gross = b?.method === "theft" ? b.idv_inr : b?.gross_estimate_inr;
  const rows =
    b?.method === "theft"
      ? [["Insured value of your car (IDV)", b.idv_inr], ["Compulsory deductible", -b.deductible_inr]]
      : b
        ? [["Garage's estimate", b.gross_estimate_inr], ["Depreciation", -b.total_depreciation_inr], ["Compulsory deductible", -b.deductible_inr]]
        : [];
  const paid = approved ? claim.approved_amount_inr : claim.estimated_payable_inr;

  return (
    <section>
      <h2>{approved ? "Approved amount" : "Estimated payout"}</h2>
      <p className="amount">{inr(paid)}</p>
      {!approved && <p className="hint">Calculated{repair ? " from the garage's assessment" : ""}. Not approved yet, and it can change in review.</p>}
      {gross > 0 && (
        <div className="split" role="img" aria-label={`${inr(paid)} of ${inr(gross)} is payable`}>
          <span style={{ width: `${Math.min(100, (paid / gross) * 100)}%` }} />
        </div>
      )}
      <dl className="ledger">
        {rows.map(([label, v]) => (
          <div key={label}><dt>{label}</dt><dd>{v < 0 ? `− ${inr(-v)}` : inr(Math.abs(v))}</dd></div>
        ))}
        {b?.capped_by_idv && <div><dt>Limited to your insured value</dt><dd>{inr(b.idv_inr)}</dd></div>}
        <div className="total"><dt>Calculated payout</dt><dd>{inr(claim.estimated_payable_inr)}</dd></div>
      </dl>
      {b?.lines?.length > 0 && (
        <details>
          <summary>Line by line ({b.lines.length})</summary>
          <table>
            <thead><tr><th>Item</th><th>Estimate</th><th>Depreciation</th><th>Payable</th></tr></thead>
            <tbody>
              {b.lines.map((l, i) => (
                <tr key={i}>
                  <td>{l.item}</td>
                  <td>{inr(l.amount_inr)}</td>
                  <td>{l.depreciation_percent}%</td>
                  <td>{inr(l.payable_inr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </section>
  );
}
