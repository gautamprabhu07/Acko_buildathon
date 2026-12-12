import React, { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "../lib/router.jsx";
import { api } from "../lib/api.js";
import { useMeta } from "../App.jsx";
import {
  CLAIM_TYPE_LABELS,
  PART_LABELS,
  docLabel,
  formatDate,
  formatDateTime,
  inr,
  signedInr,
  statusCopy,
  titleCase,
} from "../lib/format.js";
import { calculatePayout, serverBreakdownToCalc } from "../lib/payout.js";
import {
  Check,
  CheckCircle,
  ChevronLeft,
  Info,
} from "../components/icons.jsx";

const FINAL_STATUSES = [
  "APPROVED",
  "FAST_TRACK_APPROVED",
  "SETTLED",
  "REJECTED",
  "AUTO_CLOSED",
  "REJECT_RECOMMENDED",
];

const ACTION_LABELS = {
  CLAIM_FILED: "Claim filed",
  DOCUMENTS_SUBMITTED: "Documents shared",
  NCB_DECISION: "Your choice was recorded",
  STATUS_CHANGED: "Claim status updated",
  NOTE_ADDED: "Update from the claims team",
};

function actorLabel(actor) {
  if (actor === "CUSTOMER") return "You";
  if (actor === "OPS") return "Claims team";
  return "ClaimDesk";
}

function isInternalNote(note) {
  return /imported from seed|level\s*2|stub/i.test(note ?? "");
}

function timelineNote(entry) {
  const note = entry.note;
  if (!note) return null;
  if (/^claim filed$/i.test(note)) return null;
  if (isInternalNote(note)) return null;
  // These records repeat what the page already says, in internal shorthand.
  if (entry.action === "DOCUMENTS_SUBMITTED" && /submitted:/i.test(note)) {
    return null;
  }
  if (entry.action === "NCB_DECISION") return null;
  return note;
}

function isWithdrawn(entry) {
  return /withdrew|not claim|keep the ncb|keep my ncb/i.test(entry?.note ?? "");
}

export default function ClaimTracking({ claimId }) {
  const { meta } = useMeta();
  const { search } = useLocation();
  const filed = new URLSearchParams(search).get("filed") === "1";

  const [claim, setClaim] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);

  const [fullPolicy, setFullPolicy] = useState(null);
  const [policyClaims, setPolicyClaims] = useState(null);

  const [docPanelOpen, setDocPanelOpen] = useState(false);
  const [docSelection, setDocSelection] = useState([]);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState("");
  const [notice, setNotice] = useState("");

  const [ncbChoice, setNcbChoice] = useState(null);
  const [ncbSubmitting, setNcbSubmitting] = useState(false);
  const [ncbError, setNcbError] = useState("");

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError(null);
    api
      .getClaim(claimId)
      .then((data) => {
        if (!live) return;
        setClaim(data);
        setLoading(false);
      })
      .catch((err) => {
        if (!live) return;
        setError(err);
        setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [claimId, reloadKey]);

  useEffect(() => {
    if (!claim?.policy?.policy_no) return;
    let live = true;
    setFullPolicy(null);
    setPolicyClaims(null);
    Promise.allSettled([
      api.getPolicy(claim.policy.policy_no),
      api.getClaims(claim.policy.policy_no),
    ]).then(([policyResult, claimsResult]) => {
      if (!live) return;
      if (policyResult.status === "fulfilled") {
        setFullPolicy(policyResult.value.policy ?? null);
      }
      if (claimsResult.status === "fulfilled") {
        setPolicyClaims(claimsResult.value.claims ?? []);
      }
    });
    return () => {
      live = false;
    };
  }, [claim?.claim_id, claim?.policy?.policy_no, reloadKey]);

  const approvedBefore = useMemo(() => {
    if (!claim || !policyClaims) return 0;
    const start = fullPolicy?.start_date ?? claim.policy?.start_date;
    const end = fullPolicy?.end_date ?? claim.policy?.end_date;
    return policyClaims.filter(
      (row) =>
        row.claim_id !== claim.claim_id &&
        ["FAST_TRACK_APPROVED", "APPROVED", "SETTLED"].includes(row.status) &&
        (!start || row.incident_date >= start) &&
        (!end || row.incident_date <= end)
    ).length;
  }, [claim, policyClaims, fullPolicy]);

  const calc = useMemo(() => {
    if (!claim) return null;
    const sourcePolicy = fullPolicy ?? claim.policy;
    return calculatePayout({
      policy: sourcePolicy,
      estimate: claim.estimate ?? [],
      claimType: claim.claim_type,
      incidentDate: claim.incident_date,
      approvedClaimsBefore: approvedBefore,
    });
  }, [claim, fullPolicy, approvedBefore]);

  const serverCalc = serverBreakdownToCalc(claim?.payout?.breakdown);
  const displayCalc = serverCalc ?? calc;
  const approvedAmount = claim?.payout?.approved_amount_inr;
  const estimatedAmount = claim?.payout?.estimated_payable_inr;
  const payoutAmount =
    approvedAmount ?? estimatedAmount ?? displayCalc?.total ?? null;
  const missing = claim?.documents?.missing ?? [];
  const copy = claim ? statusCopy(claim.status) : null;

  const decisionEntry = useMemo(() => {
    if (!claim?.timeline) return null;
    return [...claim.timeline]
      .reverse()
      .find((entry) => entry.action === "NCB_DECISION");
  }, [claim]);

  const ncbAmount = claim?.ncb_at_stake_inr ?? 0;
  const ncbPercent = fullPolicy?.ncb_percent ?? null;
  const ncbEligible = Boolean(
    claim &&
      !decisionEntry &&
      ncbAmount > 0 &&
      payoutAmount != null &&
      payoutAmount > 0 &&
      payoutAmount < ncbAmount &&
      missing.length === 0 &&
      !FINAL_STATUSES.includes(claim.status)
  );
  const ncbDifference = Math.max(0, ncbAmount - (payoutAmount ?? 0));

  async function refreshClaim() {
    const data = await api.getClaim(claimId);
    setClaim(data);
    setReloadKey((key) => key + 1);
  }

  function openDocPanel() {
    setDocPanelOpen(true);
    setDocSelection([]);
    setShareError("");
    requestAnimationFrame(() => {
      document
        .getElementById("documents")
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  async function shareDocuments() {
    if (docSelection.length === 0) {
      setShareError("Choose at least one document to share.");
      return;
    }
    setSharing(true);
    setShareError("");
    try {
      await api.submitDocuments(claim.claim_id, docSelection);
      setDocPanelOpen(false);
      setDocSelection([]);
      setNotice(
        "Thanks — we've added your documents. Your claim has been updated."
      );
      await refreshClaim();
    } catch (err) {
      setShareError(err.message);
    } finally {
      setSharing(false);
    }
  }

  async function confirmNcb() {
    if (ncbChoice === null) return;
    setNcbSubmitting(true);
    setNcbError("");
    try {
      await api.ncbDecision(claim.claim_id, ncbChoice);
      setNotice(
        ncbChoice
          ? "Thanks — we've recorded that you want to continue with the claim."
          : "Thanks — we've recorded that you'd like to keep your no-claim bonus."
      );
      await refreshClaim();
    } catch (err) {
      setNcbError(err.message);
    } finally {
      setNcbSubmitting(false);
    }
  }

  if (loading) {
    return (
      <div className="container tracking">
        <Link to="/" className="back-link">
          <ChevronLeft size={16} /> Home
        </Link>
        <div className="claim-loading" aria-live="polite">
          <span className="loading-bar" />
          <span className="loading-bar short" />
          <span className="loading-bar medium" />
          <p>Opening claim {claimId}…</p>
        </div>
      </div>
    );
  }

  if (error || !claim) {
    const notFound = error?.status === 404;
    return (
      <div className="container narrow-page tracking-error">
        <Link to="/" className="back-link">
          <ChevronLeft size={16} /> Home
        </Link>
        <p className="eyebrow">Claim {claimId}</p>
        <h1 className="page-title">
          {notFound ? "We couldn't find that claim." : "We couldn't open this claim."}
        </h1>
        <p className="lede">
          {notFound
            ? "Check the claim ID from your confirmation. It usually looks like CL-0111."
            : error?.message ||
              "Something went wrong while loading your claim. Please try again."}
        </p>
        <div className="actions">
          <button
            type="button"
            className="btn"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            Try again
          </button>
          <Link to="/" className="btn btn-secondary">
            Go home
          </Link>
        </div>
      </div>
    );
  }

  const vehicle = claim.policy
    ? `${claim.policy.vehicle_make_model} · ${claim.policy.vehicle_reg_no}`
    : "Car claim";
  const isApproved = approvedAmount != null;
  const difference =
    displayCalc && payoutAmount != null
      ? payoutAmount - displayCalc.total
      : null;
  const timelineEntries = [...(claim.timeline ?? [])]
    .filter((entry) => entry.action !== "TRIAGE_DECISION")
    .sort((a, b) => String(b.occurred_at).localeCompare(String(a.occurred_at)));

  return (
    <div className="container tracking">
      <div className="tracking-top">
        <Link to="/" className="back-link">
          <ChevronLeft size={16} /> Home
        </Link>
        <span className="tracking-top-id">Claim {claim.claim_id}</span>
      </div>

      {filed && (
        <div className="success-banner" role="status">
          <CheckCircle />
          <div>
            <strong>Your claim has been sent.</strong>
            <p>
              We've got it from here. This page will update as it moves — save
              the link if you'd like to come back.
            </p>
          </div>
        </div>
      )}

      {notice && (
        <div className="notice-banner" role="status">
          <CheckCircle />
          <span>{notice}</span>
        </div>
      )}

      <header className="claim-heading">
        <div>
          <p className="eyebrow">
            {CLAIM_TYPE_LABELS[claim.claim_type] ?? titleCase(claim.claim_type)}{" "}
            claim · {formatDate(claim.incident_date)}
          </p>
          <h1>{vehicle}</h1>
        </div>
        <span className={`status-pill tone-${copy.tone}`}>{copy.short}</span>
      </header>

      <div className="tracking-grid">
        <div className="tracking-main">
          <section className="status-section" aria-labelledby="status-heading">
            <div className="status-eyebrow">
              <span className={`status-dot tone-${copy.tone}`} aria-hidden="true" />
              <span className="eyebrow">Current status</span>
            </div>
            <h2 id="status-heading">{copy.title}</h2>
            <p className="status-description">{copy.description}</p>
            <p className="status-updated">
              Updated {formatDateTime(claim.status_updated_at)}
            </p>
          </section>

          <NextAction
            claim={claim}
            copy={copy}
            missing={missing}
            onOpenDocs={openDocPanel}
            hasDecision={Boolean(decisionEntry)}
          />

          <section className="section payout-section" aria-labelledby="payout-heading">
            <div className="section-heading-row">
              <div>
                <p className="eyebrow">Payout</p>
                <h2 id="payout-heading">What you can expect</h2>
              </div>
            </div>

            <div className="payout-head">
              <span className="payout-label">
                {isApproved
                  ? "Approved payout"
                  : estimatedAmount != null
                    ? "Estimated payout"
                    : displayCalc
                      ? "Indicative payout"
                      : "Payout"}
              </span>
              <strong className="payout-amount">
                {payoutAmount != null ? inr(payoutAmount) : "—"}
              </strong>
              <p className="payout-sub">
                {isApproved
                  ? "This is the amount approved by the claims team."
                  : payoutAmount != null
                    ? "An estimate based on your figures. The claims team confirms the final amount."
                    : "We'll show the payout breakdown once we have the repair estimate."}
              </p>
            </div>

            {displayCalc ? (
              <PayoutBreakdown
                calc={displayCalc}
                payoutAmount={payoutAmount}
                isApproved={isApproved}
                difference={difference}
              />
            ) : (
              <div className="soft-note">
                <Info />
                <p>
                  Add your repair estimate and we'll explain every deduction
                  here — depreciation, the ₹1,000 deductible, and the most your
                  policy can pay.
                </p>
              </div>
            )}

            <p className="cashless-note">
              <span className="cashless-dot" aria-hidden="true" />
              {claim.payout?.customer_pays_garage
                ? `You'll pay ${claim.garage?.name || "the garage"} first, then we'll reimburse the approved amount. Keep the invoice.`
                : `Cashless at ${claim.garage?.name || "your network garage"} — we settle the approved repair bill with them.`}
            </p>
          </section>

          {decisionEntry && (
            <section className="section ncb-section" id="ncb">
              <div className="ncb-outcome">
                <CheckCircle />
                <div>
                  <p className="eyebrow">Your no-claim bonus choice</p>
                  <h2>
                    {isWithdrawn(decisionEntry)
                      ? "You chose to keep your no-claim bonus."
                      : "You chose to continue with the claim."}
                  </h2>
                  <p>
                    Recorded {formatDateTime(decisionEntry.occurred_at)}.{" "}
                    {isWithdrawn(decisionEntry)
                      ? "A claims executive will close the claim and confirm; nothing has been paid."
                      : "We've recorded your choice on the claim. You'll see the next update here."}
                  </p>
                </div>
              </div>
            </section>
          )}

          {ncbEligible && (
            <section className="section ncb-section" id="ncb" aria-labelledby="ncb-heading">
              <p className="eyebrow">Your no-claim bonus</p>
              <h2 id="ncb-heading">
                A small payout now, or a bigger discount later?
              </h2>
              <p className="section-note">
                If this claim is paid, your no-claim bonus resets at renewal.
                Compare what you'd receive now with what you'd keep by not
                claiming.
              </p>

              <div className="ncb-compare">
                <div className="ncb-option">
                  <p className="ncb-option-label">If you claim</p>
                  <strong className="ncb-amount">{inr(payoutAmount)}</strong>
                  <p className="ncb-amount-label">paid towards your repair</p>
                  <p className="ncb-detail">
                    Your no-claim bonus drops to 0%
                    {ncbPercent != null ? ` from ${ncbPercent}%` : ""}, which
                    costs <strong>{inr(ncbAmount)}</strong> more at renewal.
                  </p>
                </div>
                <div className="ncb-divider" aria-hidden="true">
                  <span>or</span>
                </div>
                <div className="ncb-option keep">
                  <p className="ncb-option-label">If you don't claim</p>
                  <strong className="ncb-amount">₹0</strong>
                  <p className="ncb-amount-label">paid for this claim</p>
                  <p className="ncb-detail">
                    Your {ncbPercent != null ? `${ncbPercent}% ` : ""}no-claim
                    bonus stays, so you keep <strong>{inr(ncbAmount)}</strong>{" "}
                    at renewal.
                  </p>
                </div>
              </div>

              <p className="ncb-maths">
                Claiming leaves you <strong>{inr(ncbDifference)}</strong> worse
                off compared with keeping the discount.
              </p>

              <fieldset className="ncb-choice">
                <legend>What would you like to do?</legend>
                <label
                  className={`choice-row ${ncbChoice === true ? "is-selected" : ""}`}
                >
                  <input
                    type="radio"
                    name="ncb-choice"
                    checked={ncbChoice === true}
                    onChange={() => setNcbChoice(true)}
                  />
                  <span>
                    <strong>Continue with the claim</strong>
                    <span>
                      I'd rather have the repair covered now, even though I'll
                      lose the bonus.
                    </span>
                  </span>
                </label>
                <label
                  className={`choice-row ${ncbChoice === false ? "is-selected" : ""}`}
                >
                  <input
                    type="radio"
                    name="ncb-choice"
                    checked={ncbChoice === false}
                    onChange={() => setNcbChoice(false)}
                  />
                  <span>
                    <strong>Don't claim — keep my no-claim bonus</strong>
                    <span>
                      I'll cover this repair myself and keep the discount.
                    </span>
                  </span>
                </label>
              </fieldset>

              {ncbError && (
                <p className="field-error" role="alert">
                  {ncbError}
                </p>
              )}

              <div className="ncb-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={confirmNcb}
                  disabled={ncbChoice === null || ncbSubmitting}
                >
                  {ncbSubmitting ? "Saving your choice…" : "Confirm my choice"}
                </button>
                <p className="hint">
                  This records your choice on the claim. Nothing is paid out
                  until it's reviewed.
                </p>
              </div>
            </section>
          )}

          <section
            className="section documents-section"
            id="documents"
            aria-labelledby="documents-heading"
          >
            <div className="section-heading-row">
              <div>
                <p className="eyebrow">Documents</p>
                <h2 id="documents-heading">What we have, and what we need</h2>
              </div>
              <span
                className={`doc-state-pill ${
                  missing.length === 0 ? "is-complete" : ""
                }`}
              >
                {missing.length === 0
                  ? "All received"
                  : `${missing.length} still needed`}
              </span>
            </div>

            <ul className="doc-status-list">
              {(claim.documents?.required ?? []).map((doc) => {
                const have = (claim.documents?.submitted ?? []).includes(doc);
                return (
                  <li key={doc} className={have ? "have" : "need"}>
                    <span className="doc-status-icon" aria-hidden="true">
                      {have ? <Check size={13} /> : ""}
                    </span>
                    <span className="doc-status-name">{docLabel(doc, meta)}</span>
                    <span className="doc-status-note">
                      {have ? "Received" : "Still needed"}
                    </span>
                  </li>
                );
              })}
            </ul>

            {missing.length > 0 && !docPanelOpen && (
              <button type="button" className="btn" onClick={openDocPanel}>
                Share documents
              </button>
            )}

            {docPanelOpen && (
              <div className="doc-panel">
                <h3>Which of these can you share now?</h3>
                <p className="hint">
                  Choose what you have. You can come back for the rest later.
                </p>
                <div className="doc-choice-list">
                  {missing.map((doc) => (
                    <label
                      key={doc}
                      className={`doc-choice ${
                        docSelection.includes(doc) ? "is-checked" : ""
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={docSelection.includes(doc)}
                        onChange={() =>
                          setDocSelection((current) =>
                            current.includes(doc)
                              ? current.filter((item) => item !== doc)
                              : [...current, doc]
                          )
                        }
                      />
                      <span className="doc-check" aria-hidden="true">
                        {docSelection.includes(doc) && <Check size={12} />}
                      </span>
                      <span>
                        <strong>{docLabel(doc, meta)}</strong>
                        <span className="hint">
                          {doc === "PHOTOS"
                            ? "Clear photos from a few angles."
                            : doc === "REPAIR_ESTIMATE"
                              ? "The garage's written estimate."
                              : "A copy or a photo is fine."}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
                {shareError && (
                  <p className="field-error" role="alert">
                    {shareError}
                  </p>
                )}
                <div className="doc-panel-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={shareDocuments}
                    disabled={sharing}
                  >
                    {sharing ? "Adding documents…" : "Share these documents"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setDocPanelOpen(false);
                      setShareError("");
                    }}
                    disabled={sharing}
                  >
                    Not now
                  </button>
                </div>
              </div>
            )}

            {missing.length === 0 && (
              <p className="soft-text">
                Everything we need is here. If one of these needs replacing, a
                claims executive will ask you.
              </p>
            )}
          </section>

          <section className="section timeline-section" aria-labelledby="timeline-heading">
            <div className="section-heading">
              <p className="eyebrow">Timeline</p>
              <h2 id="timeline-heading">What's happened so far</h2>
            </div>
            {timelineEntries.length === 0 ? (
              <p className="empty-note">
                Updates will appear here as your claim moves.
              </p>
            ) : (
              <ol className="timeline">
                {timelineEntries.map((entry, index) => (
                  <li
                    key={`${entry.occurred_at}-${entry.action}-${index}`}
                    className="timeline-item"
                  >
                    <span className="timeline-dot" aria-hidden="true" />
                    <div className="timeline-content">
                      <div className="timeline-head">
                        <strong>
                          {entry.action === "STATUS_CHANGED"
                            ? `Moved to ${statusCopy(entry.to_status).short.toLowerCase()}`
                            : ACTION_LABELS[entry.action] ?? titleCase(entry.action)}
                        </strong>
                        <span>{formatDateTime(entry.occurred_at)}</span>
                      </div>
                      <p className="timeline-actor">{actorLabel(entry.actor)}</p>
                      {timelineNote(entry) && (
                        <p className="timeline-note">{timelineNote(entry)}</p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>

        <aside className="tracking-side">
          <section className="side-section">
            <p className="eyebrow">Your claim</p>
            <dl className="side-dl">
              <div>
                <dt>Claim</dt>
                <dd>{claim.claim_id}</dd>
              </div>
              <div>
                <dt>Type</dt>
                <dd>{CLAIM_TYPE_LABELS[claim.claim_type] ?? titleCase(claim.claim_type)}</dd>
              </div>
              <div>
                <dt>Incident</dt>
                <dd>{formatDate(claim.incident_date)}</dd>
              </div>
              <div>
                <dt>Garage</dt>
                <dd>
                  {claim.garage?.name}
                  <span className="side-sub">
                    {claim.garage?.city}
                    {claim.garage?.network ? " · network" : " · non-network"}
                  </span>
                </dd>
              </div>
            </dl>
          </section>

          <section className="side-section">
            <p className="eyebrow">Your policy</p>
            <dl className="side-dl">
              <div>
                <dt>Policy</dt>
                <dd>{claim.policy?.policy_no}</dd>
              </div>
              <div>
                <dt>Insured value</dt>
                <dd>{inr(claim.policy?.idv_inr)}</dd>
              </div>
              <div>
                <dt>Cover</dt>
                <dd>
                  {claim.policy?.active_on_incident_date ? "Active" : "Not active"}
                  <span className="side-sub">
                    {claim.policy?.zero_dep_addon
                      ? "Zero-depreciation included"
                      : "Standard depreciation"}
                  </span>
                </dd>
              </div>
              {fullPolicy?.ncb_percent != null && (
                <div>
                  <dt>No-claim bonus</dt>
                  <dd>{fullPolicy.ncb_percent}%</dd>
                </div>
              )}
            </dl>
          </section>

          {claim.next_steps?.length > 0 && (
            <section className="side-section">
              <p className="eyebrow">What happens next</p>
              <ul className="side-steps">
                {claim.next_steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="side-section side-help">
            <p className="eyebrow">Need a hand?</p>
            <p>
              Reply to any message from us and a claims executive will pick it
              up. Please don't send bank details in a message.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}

function NextAction({ claim, copy, missing, onOpenDocs, hasDecision }) {
  const status = claim.status;
  let eyebrow = "Next action";
  let title = "Nothing needed from you right now.";
  let body =
    "We'll message you here as soon as something changes. You can close this page and come back any time.";
  let action = null;

  if (missing.length > 0 && (status === "DOCS_PENDING" || status === "AUTO_CLOSED")) {
    title = `Share ${missing.length} document${missing.length === 1 ? "" : "s"} to move your claim forward`;
    body =
      status === "AUTO_CLOSED"
        ? "This claim auto-closed because the documents didn't arrive. Share them and ask us to reopen it."
        : "These are the only things holding your claim up. You can share what you have now.";
    action = (
      <button type="button" className="btn" onClick={onOpenDocs}>
        Share documents
      </button>
    );
  } else if (status === "DOCS_PENDING") {
    title = "We've got your documents.";
    body =
      "A claims executive will check them next. There's nothing you need to do right now.";
  } else if (status === "CUSTOMER_CONFIRMATION_PENDING" && !hasDecision) {
    title = "Your no-claim bonus choice is the next step.";
    body =
      "The claim will cost you more in lost discount than it pays out. Compare the two options and tell us what you'd like.";
    action = (
      <a href="#ncb" className="btn">
        Compare the two options
      </a>
    );
  } else if (status === "FAST_TRACK_APPROVED" || status === "APPROVED") {
    title = "Book your repair with the garage.";
    body = `Call ${claim.garage?.name || "your garage"} to agree a service date. ${
      claim.payout?.customer_pays_garage
        ? "You'll pay them first and we'll reimburse the approved amount."
        : "The approved repair is cashless."
    }`;
  } else if (status === "REJECTED") {
    title = "If something has changed, tell us.";
    body =
      "Reply to our last message and a claims executive can explain the decision or look at your claim again.";
  } else if (status === "AUTO_CLOSED") {
    title = "This claim is closed.";
    body =
      "We didn't receive the documents we asked for. If you'd still like to claim, get in touch with a claims executive.";
  } else if (status === "SETTLED") {
    eyebrow = "All done";
    title = "There's nothing more to do.";
    body = "This claim has been settled. Thank you for your patience.";
  } else if (status === "MANUAL_REVIEW" || status === "SENIOR_REVIEW") {
    title = "No action needed right now.";
    body =
      "A claims executive is reviewing your claim. They may call if they need anything; otherwise we'll update you here.";
  } else if (status === "REJECT_RECOMMENDED") {
    title = "Your claim is in final checks.";
    body =
      "A reviewer is making sure the decision is right. We won't send a rejection without a person checking it first.";
  } else if (claim.next_steps?.[0]) {
    body = claim.next_steps[0];
  }

  return (
    <section className={`next-action tone-${copy.tone}`} aria-labelledby="next-action-heading">
      <p className="eyebrow">{eyebrow}</p>
      <h2 id="next-action-heading">{title}</h2>
      <p className="next-action-body">{body}</p>
      {missing.length > 0 && (
        <ul className="next-action-docs">
          {missing.map((doc, index) => (
            <li key={doc}>
              <span className="doc-bullet" aria-hidden="true" />
              {claim.documents.missing_labels?.[index] || titleCase(doc)}
            </li>
          ))}
        </ul>
      )}
      {action && <div className="next-action-cta">{action}</div>}
    </section>
  );
}

function PayoutBreakdown({ calc, payoutAmount, isApproved, difference }) {
  const hasAdjustment =
    difference != null && payoutAmount != null && Math.abs(difference) > 1;
  return (
    <div className="breakdown">
      <p className="breakdown-title">How this is worked out</p>
      <div className="breakdown-row">
        <span>{calc.lines.length === 0 ? "Insured value (IDV)" : "Repair estimate"}</span>
        <span>{inr(calc.gross)}</span>
      </div>
      {calc.zeroDep && (
        <p className="breakdown-tag">Zero-depreciation cover applied</p>
      )}
      {calc.depreciation > 0 && (
        <div className="breakdown-row">
          <span>Depreciation on parts</span>
          <span>−{inr(calc.depreciation)}</span>
        </div>
      )}
      <div className="breakdown-row">
        <span>Compulsory deductible</span>
        <span>−{inr(calc.deductible)}</span>
      </div>
      {calc.capLoss > 0 && (
        <div className="breakdown-row">
          <span>Limited to your insured value (IDV)</span>
          <span>−{inr(calc.capLoss)}</span>
        </div>
      )}
      {hasAdjustment && (
        <div className="breakdown-row breakdown-adjustment">
          <span>Adjustments from review</span>
          <span>{signedInr(difference)}</span>
        </div>
      )}
      <div className="breakdown-row breakdown-total">
        <span>{isApproved ? "Approved amount" : "Estimate after deductions"}</span>
        <span>{inr(payoutAmount ?? calc.total)}</span>
      </div>

      {calc.lines.length > 0 && (
        <details className="breakdown-details">
          <summary>See the item-by-item working</summary>
          <div className="breakdown-table">
            <div className="breakdown-table-head" aria-hidden="true">
              <span>Item</span>
              <span>Estimate</span>
              <span>After depreciation</span>
            </div>
            {calc.lines.map((line, index) => (
              <div className="breakdown-table-row" key={`${line.item}-${index}`}>
                <span>
                  {line.item}
                  <span className="breakdown-part">
                    {PART_LABELS[line.partType] ?? titleCase(line.partType)}
                    {line.rate > 0 ? ` · ${Math.round(line.rate * 100)}%` : ""}
                  </span>
                </span>
                <span>{inr(line.amount)}</span>
                <span>{inr(line.payable)}</span>
              </div>
            ))}
          </div>
        </details>
      )}

      {calc.metalUnknown && (
        <p className="hint">
          We're still checking the age-based depreciation on metal parts.
        </p>
      )}
      {!isApproved && (
        <p className="hint">
          This is an estimate based on the figures on your claim. The final
          amount is confirmed by the claims team.
        </p>
      )}
    </div>
  );
}
