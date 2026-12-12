import React, { useEffect, useState } from "react";
import { Link, navigate } from "../lib/router.jsx";
import { readRecentClaims } from "../lib/store.js";
import { statusCopy, formatShortDate, inr } from "../lib/format.js";
import {
  ArrowRight,
  ChartIcon,
  CheckCircle,
  RouteIcon,
  ShieldCheck,
} from "../components/icons.jsx";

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
          <div className="hero-copy">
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
              Start with your policy number · Share documents later · Correct
              anything before you send
            </p>
          </div>
          <ClaimJourney />
        </section>

        <section className="ai-entry" aria-labelledby="ai-entry-heading">
          <div className="ai-entry-orb" aria-hidden="true">
            <ShieldCheck size={26} />
          </div>
          <div className="ai-entry-copy">
            <p className="eyebrow">New · Filing assistant</p>
            <h2 id="ai-entry-heading">Just tell us what happened.</h2>
            <p>
              Describe the incident in a sentence or two. Our AI assistant fills
              in the claim, checks your policy and shows you the draft as it goes.
              You still review and send it yourself.
            </p>
          </div>
          <div className="ai-entry-actions">
            <Link to="/file/ai" className="btn ai-entry-btn">
              File with AI <ArrowRight />
            </Link>
            <Link to="/file" className="text-link text-link-quiet">
              Use the guided form instead
            </Link>
          </div>
        </section>

        <Pillars />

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

function ClaimJourney() {
  const steps = [
    ["Tell us what happened", "Policy, incident and garage, in plain questions."],
    ["See the maths", "Every deduction explained before you decide."],
    ["Share what you have", "Add documents now, or from your claim page later."],
    ["Track the outcome", "The next action and final payout stay on one page."],
  ];
  const payoutRows = [
    { label: "Repair estimate", value: 10000, width: 100, tone: "" },
    { label: "Depreciation", value: 2500, width: 25, tone: "loss", negative: true },
    { label: "Deductible", value: 1000, width: 10, tone: "loss", negative: true },
    { label: "You receive", value: 6500, width: 65, tone: "total" },
  ];

  return (
    <aside className="journey" aria-labelledby="journey-title">
      <div className="journey-head">
        <p className="eyebrow" id="journey-title">
          Your claim, end to end
        </p>
        <span className="journey-tag">Guided</span>
      </div>
      <ol className="journey-steps">
        {steps.map(([title, body], index) => (
          <li key={title} className={index === 0 ? "is-current" : ""}>
            <span className="journey-marker" aria-hidden="true">
              {index + 1}
            </span>
            <div>
              <strong>{title}</strong>
              <p>{body}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="journey-payout">
        <div className="journey-payout-head">
          <p className="eyebrow">Payout, explained</p>
          <span>Example</span>
        </div>
        {payoutRows.map((row) => (
          <div className={`journey-money ${row.tone}`} key={row.label}>
            <div className="journey-money-line">
              <span>{row.label}</span>
              <span>
                {row.negative ? "−" : ""}
                {inr(row.value)}
              </span>
            </div>
            <span className="journey-bar" aria-hidden="true">
              <span style={{ width: `${row.width}%` }} />
            </span>
          </div>
        ))}
      </div>
    </aside>
  );
}

function Pillars() {
  const items = [
    {
      icon: <ChartIcon />,
      title: "Every rupee explained",
      body: "From the garage estimate to the amount you receive. Depreciation, the deductible and the insured-value cap are shown, not hidden.",
    },
    {
      icon: <ShieldCheck />,
      title: "Your bonus, protected",
      body: "When a payout is smaller than the no-claim bonus you'd lose, we show both numbers side by side and let you choose.",
    },
    {
      icon: <RouteIcon />,
      title: "Know the next step",
      body: "Missing documents and the next action sit at the top of your claim. No fine print, no guessing what happens now.",
    },
  ];

  return (
    <section className="pillars" aria-label="How ClaimDesk is different">
      {items.map((item) => (
        <article className="pillar" key={item.title}>
          <span className="pillar-icon" aria-hidden="true">
            {item.icon}
          </span>
          <h2>{item.title}</h2>
          <p>{item.body}</p>
        </article>
      ))}
    </section>
  );
}
