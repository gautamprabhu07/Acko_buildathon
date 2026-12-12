import React, { useEffect, useState } from "react";
import { Link, navigate } from "../lib/router.jsx";
import { readRecentClaims } from "../lib/store.js";
import { statusCopy, formatShortDate } from "../lib/format.js";
import { ArrowRight, CheckCircle } from "../components/icons.jsx";

export default function Home() {
  const [claimId, setClaimId] = useState("");
  const [error, setError] = useState("");
  const [recent, setRecent] = useState([]);

  useEffect(() => {
    setRecent(readRecentClaims());
  }, []);

  function openClaim(event) {
    event.preventDefault();
    const id = claimId.trim().toUpperCase();
    if (!id) {
      setError("Enter the claim ID from your confirmation.");
      return;
    }
    if (!/^[A-Z]{2}-\d{3,}$/.test(id) && id.length < 4) {
      setError("That doesn't look like a claim ID. It usually starts with CL-.");
      return;
    }
    setError("");
    navigate(`/claim/${encodeURIComponent(id)}`);
  }

  return (
    <div className="home">
      <div className="container">
        <section className="hero">
          <p className="eyebrow">Car insurance claims</p>
          <h1>
            Something happened
            <br />
            to your car.
            <br />
            <em>We'll take it from here.</em>
          </h1>
          <p className="lede">
            File a claim in a few guided steps, or pick up where you left off.
            We'll tell you what's needed, what happens next, and exactly how
            your payout is worked out.
          </p>
          <div className="actions">
            <Link to="/file" className="btn">
              Start a claim <ArrowRight />
            </Link>
            <a href="#track" className="btn btn-secondary">
              Track an existing claim
            </a>
          </div>
          <p className="hero-note">
            About 5 minutes · You can share documents later · No need to have
            everything ready
          </p>
        </section>

        <div className="doorways">
          <section className="doorway">
            <p className="eyebrow">New claim</p>
            <h2>File a claim</h2>
            <p>
              We'll check your policy, ask what happened, and help you choose a
              garage. You can correct anything before you send.
            </p>
            <Link to="/file" className="text-link">
              Start filing <ArrowRight />
            </Link>
          </section>

          <section className="doorway" id="track">
            <p className="eyebrow">Already filed</p>
            <h2>Track a claim</h2>
            <p>
              See your status, what's needed from you, and what happens next.
            </p>
            <form className="track-form" onSubmit={openClaim} noValidate>
              <label className="sr-only" htmlFor="claim-id">
                Claim ID
              </label>
              <input
                id="claim-id"
                className="input"
                value={claimId}
                onChange={(event) => {
                  setClaimId(event.target.value);
                  setError("");
                }}
                placeholder="Claim ID, e.g. CL-0111"
                autoComplete="off"
                aria-describedby={error ? "claim-id-error" : "claim-id-hint"}
                aria-invalid={Boolean(error)}
              />
              <button type="submit" className="btn btn-compact">
                Open
              </button>
            </form>
            {error ? (
              <p className="field-error" id="claim-id-error" role="alert">
                {error}
              </p>
            ) : (
              <p className="hint" id="claim-id-hint">
                Trying the demo?{" "}
                <Link to="/claim/CL-0111" className="inline-link">
                  See a claim waiting on documents
                </Link>{" "}
                or{" "}
                <Link to="/claim/CL-0110" className="inline-link">
                  an approved claim
                </Link>
                .
              </p>
            )}
          </section>
        </div>

        {recent.length > 0 && (
          <section className="recent-section" aria-labelledby="recent-heading">
            <div className="section-heading-row">
              <p className="eyebrow" id="recent-heading">
                Claims on this device
              </p>
            </div>
            <ul className="recent-list">
              {recent.map((claim) => {
                const copy = statusCopy(claim.status);
                return (
                  <li key={claim.claim_id}>
                    <Link to={`/claim/${claim.claim_id}`} className="recent-row">
                      <span className="recent-id">{claim.claim_id}</span>
                      <span className="recent-vehicle">
                        {claim.vehicle || "Car claim"}
                      </span>
                      <span className={`status-chip tone-${copy.tone}`}>
                        {copy.short}
                      </span>
                      <span className="recent-date">
                        {formatShortDate(claim.filed_at?.slice(0, 10))}
                      </span>
                      <ArrowRight size={16} />
                    </Link>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="editorial-split block">
          <div>
            <p className="eyebrow">Before you claim</p>
            <h2>Small repairs can cost more than they pay out.</h2>
          </div>
          <div className="editorial-body">
            <p>
              If a claim is paid, your no-claim bonus resets at renewal. For
              small damage, that lost discount can be worth more than the
              payout itself.
            </p>
            <p>
              We'll put the two numbers side by side before you decide. You'll
              always see the maths — not just a status.
            </p>
          </div>
        </section>

        <section className="block home-info" aria-labelledby="nearby-heading">
          <div>
            <p className="eyebrow">A little prep</p>
            <h2 id="nearby-heading">Have these nearby, if you can.</h2>
            <p className="section-note">
              Don't have them all? Start anyway. We'll remind you what's
              missing and you can add it later.
            </p>
          </div>
          <ol className="prep-list">
            <li>
              <span>01</span>
              <div>
                <strong>Policy number and registration</strong>
                <p>Both are on your policy document. The registration is on the car.</p>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <strong>What happened</strong>
                <p>A sentence or two about the incident is enough.</p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <strong>Photos of the damage</strong>
                <p>A few clear photos from different angles help us move faster.</p>
              </div>
            </li>
            <li>
              <span>04</span>
              <div>
                <strong>The garage's estimate</strong>
                <p>If you have one. If not, we can still get started.</p>
              </div>
            </li>
          </ol>
        </section>

        <section className="block process" aria-labelledby="process-heading">
          <div className="section-heading">
            <p className="eyebrow">After you file</p>
            <h2 id="process-heading">Here's what happens next.</h2>
          </div>
          <ol className="process-steps">
            <li>
              <span className="process-number">1</span>
              <div>
                <strong>We check your cover</strong>
                <p>
                  Your policy and documents are checked automatically, then a
                  claims executive picks up anything that needs a person.
                </p>
              </div>
            </li>
            <li>
              <span className="process-number">2</span>
              <div>
                <strong>You see exactly what's needed</strong>
                <p>
                  If we need a document or a decision from you, it appears at
                  the top of your claim page.
                </p>
              </div>
            </li>
            <li>
              <span className="process-number">3</span>
              <div>
                <strong>Repair or payout</strong>
                <p>
                  At a network garage, the repair is cashless. At any other
                  garage, you pay and we reimburse the approved amount.
                </p>
              </div>
            </li>
          </ol>
        </section>

        <section className="closing-note">
          <CheckCircle />
          <p>
            No app to download, no forms to decipher. Keep this page — your
            claim stays here, with every update in one place.
          </p>
        </section>
      </div>
    </div>
  );
}
