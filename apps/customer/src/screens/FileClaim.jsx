import React, { useEffect, useRef, useState } from "react";
import { Link, navigate } from "../lib/router.jsx";
import { api } from "../lib/api.js";
import { useMeta } from "../App.jsx";
import {
  CLAIM_TYPE_HINTS,
  CLAIM_TYPE_LABELS,
  DOC_HINTS,
  PART_LABELS,
  PART_OPTIONS,
  docLabel,
  formatDate,
  formatDateTime,
  inr,
  requiredDocs,
  titleCase,
  todayISO,
} from "../lib/format.js";
import { rememberClaim } from "../lib/store.js";
import Progress from "../components/Progress.jsx";
import {
  ArrowRight,
  Check,
  ChevronLeft,
  Info,
} from "../components/icons.jsx";

const STEPS = [
  { key: "policy", label: "Policy" },
  { key: "incident", label: "Incident" },
  { key: "garage", label: "Garage" },
  { key: "documents", label: "Documents" },
  { key: "estimate", label: "Estimate" },
  { key: "review", label: "Review" },
];

const STEP_TITLES = [
  "Let's find your policy",
  "Tell us what happened",
  "Where will your car be repaired?",
  "What documents do you have?",
  "Add the repair estimate",
  "Check everything looks right",
];

const STEP_LEDES = [
  "We'll use these details to check your cover, so there are no surprises later.",
  "A few plain questions. Approximate details are okay — you can correct anything before you send.",
  "Choose the garage you'd like to use. Network garages are cashless.",
  "Share what's handy now. You can add the rest later from your claim page.",
  "Use the garage's written estimate. Add each item on its own line.",
  "Take a moment. You can change anything before you send it to us.",
];

const EMPTY_LINE = { item: "", part_type: "metal", amount_inr: "" };

const CAUSE_OPTIONS = [
  { value: "collision", label: "A collision or impact" },
  { value: "mechanical_breakdown", label: "Mechanical breakdown" },
  { value: "electrical_breakdown", label: "Electrical breakdown" },
  { value: "wear_and_tear", label: "Wear and tear" },
  { value: "other", label: "Something else" },
];

function Field({ id, label, hint, error, children, className = "" }) {
  return (
    <div className={`field ${className}`}>
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && !error && (
        <p className="hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      {error && (
        <p className="field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}

function YesNo({ id, value, onChange, yesLabel = "Yes", noLabel = "No" }) {
  return (
    <div className="segmented" role="group" aria-label={id}>
      <button
        type="button"
        className={value === true ? "on" : ""}
        aria-pressed={value === true}
        onClick={() => onChange(true)}
      >
        {yesLabel}
      </button>
      <button
        type="button"
        className={value === false ? "on" : ""}
        aria-pressed={value === false}
        onClick={() => onChange(false)}
      >
        {noLabel}
      </button>
    </div>
  );
}

function friendlyPolicyError(error) {
  if (error.status === 404) {
    return "We couldn't find a policy with that number. Check it against your policy document and try again.";
  }
  if (error.status === 400) {
    return "The policy number and vehicle registration don't match. Check both and try again.";
  }
  return error.message;
}

export default function FileClaim() {
  const { meta } = useMeta();
  const [step, setStep] = useState(0);
  const [error, setError] = useState("");
  const errorRef = useRef(null);

  // Policy
  const [policyNo, setPolicyNo] = useState("");
  const [regNo, setRegNo] = useState("");
  const [policy, setPolicy] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState("");

  // Incident
  const [claimType, setClaimType] = useState("accident");
  const [incidentDate, setIncidentDate] = useState(todayISO());
  const [description, setDescription] = useState("");
  const [declarations, setDeclarations] = useState({
    driver_had_valid_licence: true,
    alcohol_involved: false,
    commercial_use: false,
  });
  const [cause, setCause] = useState("collision");

  // Garage
  const [garages, setGarages] = useState([]);
  const [garagesLoading, setGaragesLoading] = useState(true);
  const [garagesError, setGaragesError] = useState("");
  const [garageId, setGarageId] = useState("");
  const [nearOnly, setNearOnly] = useState(true);

  // Documents
  const [documents, setDocuments] = useState([]);

  // Estimate
  const [estimate, setEstimate] = useState([{ ...EMPTY_LINE }]);

  // Review
  const [consent, setConsent] = useState(false);
  const [consentError, setConsentError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const claimTypes =
    meta?.claim_types?.length > 0
      ? meta.claim_types
      : ["accident", "theft", "flood", "glass"];
  const selectedGarage = garages.find((garage) => garage.garage_id === garageId);
  const required = requiredDocs(claimType, meta);
  const chosenDocs = required.filter((doc) => documents.includes(doc));
  const missingDocs = required.filter((doc) => !documents.includes(doc));
  const estimateTotal = estimate.reduce(
    (sum, line) => sum + (Number(line.amount_inr) || 0),
    0
  );

  useEffect(() => {
    let live = true;
    setGaragesLoading(true);
    api
      .getGarages()
      .then((data) => {
        if (live) {
          setGarages(data.garages ?? []);
          setGaragesError("");
        }
      })
      .catch((err) => {
        if (live) setGaragesError(err.message);
      })
      .finally(() => {
        if (live) setGaragesLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    setError("");
    window.scrollTo({ top: 0, left: 0 });
  }, [step]);

  function showError(message) {
    setError(message);
    requestAnimationFrame(() => errorRef.current?.focus());
  }

  async function verifySelectedPolicy(nextPolicyNo = policyNo, nextRegNo = regNo) {
    const p = nextPolicyNo.trim().toUpperCase();
    const r = nextRegNo.trim().toUpperCase();
    if (!p || !r) {
      setVerifyError("Enter both your policy number and vehicle registration.");
      return;
    }
    setVerifying(true);
    setVerifyError("");
    try {
      const data = await api.verifyPolicy(p, r);
      setPolicy(data.policy);
      setGarageId("");
      setNearOnly(true);
    } catch (err) {
      setPolicy(null);
      setVerifyError(friendlyPolicyError(err));
    } finally {
      setVerifying(false);
    }
  }

  function useDemoDetails() {
    const p = "MP-1006";
    const r = "KA-03-LM-4321";
    setPolicyNo(p);
    setRegNo(r);
    setPolicy(null);
    verifySelectedPolicy(p, r);
  }

  function next() {
    if (!validateStep()) return;
    setStep((current) => Math.min(current + 1, STEPS.length - 1));
  }

  function back() {
    setStep((current) => Math.max(current - 1, 0));
  }

  function validateStep() {
    if (step === 0) {
      if (!policy) {
        showError("Find your policy first, then continue.");
        return false;
      }
      return true;
    }
    if (step === 1) {
      if (!incidentDate) {
        showError("Add the date the incident happened.");
        return false;
      }
      if (incidentDate > todayISO()) {
        showError("The incident date can't be in the future.");
        return false;
      }
      if (description.trim().length < 10) {
        showError(
          "Tell us a little more about what happened — one sentence is enough."
        );
        return false;
      }
      return true;
    }
    if (step === 2) {
      if (!garageId) {
        showError("Choose the garage you'd like to use.");
        return false;
      }
      return true;
    }
    if (step === 3) return true;
    if (step === 4) {
      if (claimType === "theft") return true;
      const lines = estimate.filter(
        (line) => line.item.trim() || String(line.amount_inr).trim()
      );
      if (lines.length === 0) {
        showError(
          "Add at least one repair item. If you don't have an estimate yet, add a rough figure and we can check it."
        );
        return false;
      }
      const incomplete = lines.find(
        (line) => !line.item.trim() || !(Number(line.amount_inr) > 0)
      );
      if (incomplete) {
        showError(
          "Each repair item needs a name and an amount. Please complete the line or remove it."
        );
        return false;
      }
      return true;
    }
    return true;
  }

  function updateLine(index, patch) {
    setEstimate((lines) =>
      lines.map((line, i) => (i === index ? { ...line, ...patch } : line))
    );
  }

  function addLine() {
    setEstimate((lines) => [...lines, { ...EMPTY_LINE }]);
  }

  function removeLine(index) {
    setEstimate((lines) =>
      lines.length === 1 ? [{ ...EMPTY_LINE }] : lines.filter((_, i) => i !== index)
    );
  }

  function declarationSummary() {
    const bits = [
      declarations.driver_had_valid_licence
        ? "Valid licence"
        : "No valid licence",
      declarations.alcohol_involved ? "Alcohol involved" : "No alcohol involved",
      declarations.commercial_use ? "Commercial use" : "Private use",
    ];
    return bits.join(" · ");
  }

  async function submitClaim(event) {
    event?.preventDefault();
    if (submitting) return;
    if (!consent) {
      setConsentError("Tick this box to confirm your details, then send your claim.");
      const box = document.getElementById("claim-consent");
      box?.scrollIntoView({ block: "center", behavior: "smooth" });
      requestAnimationFrame(() => box?.focus());
      return;
    }
    setConsentError("");
    if (!policy || !garageId) {
      showError("Some details are missing. Go back and check your policy and garage.");
      return;
    }
    setSubmitting(true);
    setError("");
    const cleanEstimate =
      claimType === "theft"
        ? [
            {
              item: "Vehicle (theft)",
              part_type: "total",
              amount_inr: Number(policy.idv_inr),
            },
          ]
        : estimate
            .filter(
              (line) => line.item.trim() && Number(line.amount_inr) > 0
            )
            .map((line) => ({
              item: line.item.trim(),
              part_type: line.part_type,
              amount_inr: Math.round(Number(line.amount_inr)),
            }));

    try {
      const result = await api.fileClaim({
        policy_no: policy.policy_no,
        claim_type: claimType,
        incident_date: incidentDate,
        garage_id: garageId,
        description: description.trim(),
        declarations: {
          driver_had_valid_licence:
            declarations.driver_had_valid_licence,
          alcohol_involved: declarations.alcohol_involved,
          commercial_use: declarations.commercial_use,
          cause,
        },
        documents_submitted: chosenDocs,
        estimate: cleanEstimate,
      });
      rememberClaim({
        claim_id: result.claim_id,
        vehicle: `${policy.vehicle_make_model} · ${policy.vehicle_reg_no}`,
        status: result.status,
      });
      navigate(`/claim/${result.claim_id}?filed=1`);
    } catch (err) {
      setSubmitting(false);
      showError(err.message);
    }
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (step === STEPS.length - 1) {
      submitClaim();
    } else {
      next();
    }
  }

  const primaryLabel =
    step === STEPS.length - 1
      ? submitting
        ? "Sending your claim…"
        : "Send my claim"
      : step === 4
        ? "Review my claim"
        : "Continue";

  return (
    <div className="container filing">
      <div className="filing-top">
        <Link to="/" className="back-link">
          <ChevronLeft size={16} /> Home
        </Link>
        <p className="filing-kicker">
          Car claim <span aria-hidden="true">·</span> Guided filing
        </p>
      </div>

      <Progress steps={STEPS} current={step} />

      <div className="filing-heading">
        <p className="eyebrow">Step {step + 1}</p>
        <h1>{STEP_TITLES[step]}</h1>
        <p className="lede">{STEP_LEDES[step]}</p>
      </div>

      <form className="filing-form" onSubmit={handleSubmit} noValidate>
        {error && (
          <div
            className="form-error"
            role="alert"
            tabIndex={-1}
            ref={errorRef}
          >
            <Info />
            <span>{error}</span>
          </div>
        )}

        {step === 0 && (
          <StepPolicy
            policyNo={policyNo}
            setPolicyNo={(value) => {
              setPolicyNo(value.toUpperCase());
              setPolicy(null);
              setVerifyError("");
            }}
            regNo={regNo}
            setRegNo={(value) => {
              setRegNo(value.toUpperCase());
              setPolicy(null);
              setVerifyError("");
            }}
            policy={policy}
            verifying={verifying}
            verifyError={verifyError}
            onVerify={() => verifySelectedPolicy()}
            onDemo={useDemoDetails}
          />
        )}

        {step === 1 && (
          <StepIncident
            claimTypes={claimTypes}
            claimType={claimType}
            setClaimType={setClaimType}
            incidentDate={incidentDate}
            setIncidentDate={setIncidentDate}
            description={description}
            setDescription={setDescription}
            declarations={declarations}
            setDeclarations={setDeclarations}
            cause={cause}
            setCause={setCause}
          />
        )}

        {step === 2 && (
          <StepGarage
            policy={policy}
            garages={garages}
            loading={garagesLoading}
            error={garagesError}
            onRetry={() => {
              setGaragesLoading(true);
              api
                .getGarages()
                .then((data) => {
                  setGarages(data.garages ?? []);
                  setGaragesError("");
                })
                .catch((err) => setGaragesError(err.message))
                .finally(() => setGaragesLoading(false));
            }}
            garageId={garageId}
            setGarageId={setGarageId}
            nearOnly={nearOnly}
            setNearOnly={setNearOnly}
          />
        )}

        {step === 3 && (
          <StepDocuments
            claimType={claimType}
            required={required}
            documents={documents}
            setDocuments={setDocuments}
            meta={meta}
          />
        )}

        {step === 4 && (
          <StepEstimate
            claimType={claimType}
            policy={policy}
            estimate={estimate}
            updateLine={updateLine}
            addLine={addLine}
            removeLine={removeLine}
            total={estimateTotal}
          />
        )}

        {step === 5 && (
          <StepReview
            policy={policy}
            claimType={claimType}
            incidentDate={incidentDate}
            description={description}
            declarationSummary={declarationSummary()}
            cause={cause}
            selectedGarage={selectedGarage}
            required={required}
            chosenDocs={chosenDocs}
            missingDocs={missingDocs}
            meta={meta}
            claimType_={claimType}
            estimate={estimate}
            estimateTotal={estimateTotal}
            consent={consent}
            setConsent={(value) => {
              setConsent(value);
              if (value) setConsentError("");
            }}
            consentError={consentError}
            submitting={submitting}
            goToStep={setStep}
          />
        )}

        <div className="filing-actions">
          {step === 0 ? (
            <Link to="/" className="btn btn-secondary">
              Cancel
            </Link>
          ) : (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={back}
              disabled={submitting}
            >
              <ChevronLeft size={16} /> Back
            </button>
          )}
          <div className="filing-action-primary">
            {step === 0 && policy && (
              <span className="verified-inline">
                <Check size={14} /> Policy verified
              </span>
            )}
            <button
              type="submit"
              className="btn"
              disabled={submitting || (step === 0 && !policy)}
            >
              {primaryLabel}
              {step < STEPS.length - 1 && !submitting && <ArrowRight />}
            </button>
          </div>
        </div>
        <p className="filing-safety">
          Your details are only used to process this claim. You can go back and
          change anything before sending.
        </p>
      </form>
    </div>
  );
}

function StepPolicy({
  policyNo,
  setPolicyNo,
  regNo,
  setRegNo,
  policy,
  verifying,
  verifyError,
  onVerify,
  onDemo,
}) {
  const active =
    policy && todayISO() >= policy.start_date && todayISO() <= policy.end_date;
  return (
    <div className="step-body">
      <div className="two-fields">
        <Field
          id="policy-no"
          label="Policy number"
          hint="You'll find it on your policy document."
        >
          <input
            id="policy-no"
            className="input"
            value={policyNo}
            onChange={(event) => setPolicyNo(event.target.value)}
            placeholder="MP-1006"
            autoComplete="off"
            aria-describedby="policy-no-hint"
          />
        </Field>
        <Field
          id="reg-no"
          label="Vehicle registration"
          hint="For example, KA-03-LM-4321."
        >
          <input
            id="reg-no"
            className="input"
            value={regNo}
            onChange={(event) => setRegNo(event.target.value)}
            placeholder="KA-03-LM-4321"
            autoComplete="off"
            aria-describedby="reg-no-hint"
          />
        </Field>
      </div>

      <div className="verify-row">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onVerify}
          disabled={verifying}
        >
          {verifying ? "Checking…" : "Find my policy"}
        </button>
        <button type="button" className="text-link text-link-quiet" onClick={onDemo}>
          Use demo details
        </button>
      </div>

      {verifyError && (
        <p className="form-error form-error-inline" role="alert">
          <Info /> <span>{verifyError}</span>
        </p>
      )}

      {policy && (
        <div className="verified-panel">
          <div className="verified-head">
            <span className="badge badge-teal">
              <Check size={12} /> Policy found
            </span>
            <span className={`cover-state ${active ? "is-active" : "is-inactive"}`}>
              <span className="cover-dot" aria-hidden="true" />
              {active ? "Cover active" : "Outside current policy period"}
            </span>
          </div>
          <h2 className="car-title">
            {policy.vehicle_make_model}
            <span className="car-reg">{policy.vehicle_reg_no}</span>
          </h2>
          <dl className="detail-grid">
            <div>
              <dt>Policy holder</dt>
              <dd>{policy.holder_first_name}</dd>
            </div>
            <div>
              <dt>Policy number</dt>
              <dd>{policy.policy_no}</dd>
            </div>
            <div>
              <dt>Insured value (IDV)</dt>
              <dd>{inr(policy.idv_inr)}</dd>
            </div>
            <div>
              <dt>Policy period</dt>
              <dd>
                {formatDate(policy.start_date)} – {formatDate(policy.end_date)}
              </dd>
            </div>
            <div>
              <dt>Zero-depreciation cover</dt>
              <dd>{policy.zero_dep_addon ? "Included" : "Not included"}</dd>
            </div>
            <div>
              <dt>No-claim bonus</dt>
              <dd>{policy.ncb_percent}%</dd>
            </div>
          </dl>
          <p className="hint">
            Is this your car? If not, change the details above and find your
            policy again.
          </p>
        </div>
      )}
    </div>
  );
}

function StepIncident({
  claimTypes,
  claimType,
  setClaimType,
  incidentDate,
  setIncidentDate,
  description,
  setDescription,
  declarations,
  setDeclarations,
  cause,
  setCause,
}) {
  function updateDeclaration(key, value) {
    setDeclarations((current) => ({ ...current, [key]: value }));
  }

  return (
    <div className="step-body">
      <fieldset className="field-group">
        <legend>What kind of claim is this?</legend>
        <div className="type-grid" role="radiogroup" aria-label="Claim type">
          {claimTypes.map((type) => (
            <button
              key={type}
              type="button"
              className={`type-option ${claimType === type ? "is-selected" : ""}`}
              role="radio"
              aria-checked={claimType === type}
              onClick={() => setClaimType(type)}
            >
              <span className="type-name">
                {CLAIM_TYPE_LABELS[type] ?? titleCase(type)}
              </span>
              <span className="type-hint">
                {CLAIM_TYPE_HINTS[type] ?? "Tell us more"}
              </span>
            </button>
          ))}
        </div>
      </fieldset>

      <div className="two-fields two-fields-date">
        <Field
          id="incident-date"
          label="When did it happen?"
          hint="If you're not sure, use the closest date."
        >
          <input
            id="incident-date"
            className="input"
            type="date"
            value={incidentDate}
            max={todayISO()}
            onChange={(event) => setIncidentDate(event.target.value)}
            aria-describedby="incident-date-hint"
          />
        </Field>
        <Field
          id="incident-cause"
          label="What led to the damage?"
          hint="This helps us route your claim. It doesn't decide it."
        >
          <select
            id="incident-cause"
            className="input"
            value={cause}
            onChange={(event) => setCause(event.target.value)}
            aria-describedby="incident-cause-hint"
          >
            {CAUSE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <Field
        id="description"
        label="What happened?"
        hint="A sentence or two is enough. Please don't share bank details here."
        error={
          description.length > 0 && description.trim().length < 10
            ? "A few more words will help us understand."
            : undefined
        }
      >
        <textarea
          id="description"
          className="input textarea"
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="e.g. I reversed into a pole in a parking lot. The rear bumper is cracked."
          rows={4}
          maxLength={600}
          aria-describedby="description-hint"
        />
        <span className="char-count">{description.length}/600</span>
      </Field>

      <fieldset className="field-group declarations">
        <legend>A few things we have to ask</legend>
        <p className="field-note">
          These are standard questions for every claim. There are no wrong
          answers.
        </p>
        <div className="question">
          <span>Was the person driving holding a valid licence?</span>
          <YesNo
            id="valid-licence"
            value={declarations.driver_had_valid_licence}
            onChange={(value) =>
              updateDeclaration("driver_had_valid_licence", value)
            }
          />
        </div>
        <div className="question">
          <span>Had the driver had alcohol or drugs?</span>
          <YesNo
            id="alcohol"
            value={declarations.alcohol_involved}
            onChange={(value) => updateDeclaration("alcohol_involved", value)}
          />
        </div>
        <div className="question">
          <span>Was the car being used for hire or business?</span>
          <YesNo
            id="commercial"
            value={declarations.commercial_use}
            onChange={(value) => updateDeclaration("commercial_use", value)}
          />
        </div>
      </fieldset>
    </div>
  );
}

function StepGarage({
  policy,
  garages,
  loading,
  error,
  onRetry,
  garageId,
  setGarageId,
  nearOnly,
  setNearOnly,
}) {
  const city = policy?.city;
  const inCity = garages.filter((garage) => garage.city === city);
  const showCityFilter = Boolean(
    city && inCity.length > 0 && inCity.length < garages.length
  );
  const filterByCity = nearOnly && inCity.length > 0;
  const visible = garages
    .filter((garage) => !filterByCity || !city || garage.city === city)
    .sort((a, b) => {
      if (a.network !== b.network) return a.network ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  const selected = garages.find((garage) => garage.garage_id === garageId);

  return (
    <div className="step-body">
      {loading && (
        <div className="loading-block" aria-live="polite">
          <span className="loading-bar" />
          <span className="loading-bar short" />
          <p>Finding garages…</p>
        </div>
      )}

      {error && !loading && (
        <div className="form-error form-error-inline" role="alert">
          <Info />
          <div>
            <p>{error}</p>
            <button type="button" className="text-link" onClick={onRetry}>
              Try again
            </button>
          </div>
        </div>
      )}

      {!loading && !error && (
        <>
          <div className="garage-toolbar">
            <p className="field-note">
              {city && inCity.length > 0
                ? `Showing garages in ${city} first.`
                : city
                  ? `No garages listed in ${city} yet, so here are all our garages.`
                  : "Choose a garage you trust."}
            </p>
            {showCityFilter && (
              <div className="segmented" role="group" aria-label="Garage area">
                <button
                  type="button"
                  className={nearOnly ? "on" : ""}
                  aria-pressed={nearOnly}
                  onClick={() => setNearOnly(true)}
                >
                  Near me
                </button>
                <button
                  type="button"
                  className={!nearOnly ? "on" : ""}
                  aria-pressed={!nearOnly}
                  onClick={() => setNearOnly(false)}
                >
                  All cities
                </button>
              </div>
            )}
          </div>

          {visible.length === 0 ? (
            <p className="empty-note">
              We couldn't find any garages right now. Please try again in a
              moment.
            </p>
          ) : (
            <div className="garage-list" role="radiogroup" aria-label="Garage">
              {visible.map((garage) => (
                <label
                  key={garage.garage_id}
                  className={`garage-row ${
                    garageId === garage.garage_id ? "is-selected" : ""
                  }`}
                >
                  <input
                    type="radio"
                    name="garage"
                    value={garage.garage_id}
                    checked={garageId === garage.garage_id}
                    onChange={() => setGarageId(garage.garage_id)}
                  />
                  <span className="garage-copy">
                    <span className="garage-name">{garage.name}</span>
                    <span className="garage-meta">
                      {garage.city}
                      {garage.network
                        ? " · Cashless with us"
                        : " · You pay, we reimburse"}
                    </span>
                  </span>
                  <span
                    className={`badge ${
                      garage.network ? "badge-teal" : "badge-plain"
                    }`}
                  >
                    {garage.network ? "Network" : "Non-network"}
                  </span>
                  <span className="radio-dot" aria-hidden="true" />
                </label>
              ))}
            </div>
          )}

          {selected && (
            <div className="garage-note">
              <Info />
              <p>
                {selected.network
                  ? `${selected.name} is a network garage. We settle the approved repair bill directly with them, so you don't pay upfront.`
                  : `${selected.name} is outside our network. You'll pay the garage first and we'll reimburse the approved amount. Keep the invoice.`}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function StepDocuments({
  claimType,
  required,
  documents,
  setDocuments,
  meta,
}) {
  function toggle(doc) {
    setDocuments((current) =>
      current.includes(doc)
        ? current.filter((item) => item !== doc)
        : [...current, doc]
    );
  }
  const count = required.filter((doc) => documents.includes(doc)).length;
  return (
    <div className="step-body">
      <div className="doc-summary">
        <span className="doc-count">
          <strong>{count}</strong> of {required.length} ready
        </span>
        <span className="hint">
          {claimType === "theft"
            ? "For a theft claim, these help us verify the vehicle and the report."
            : "You don't need everything to send your claim."}
        </span>
      </div>

      <div className="doc-list">
        {required.map((doc) => {
          const checked = documents.includes(doc);
          return (
            <label key={doc} className={`doc-row ${checked ? "is-checked" : ""}`}>
              <input
                type="checkbox"
                checked={checked}
                onChange={() => toggle(doc)}
              />
              <span className="doc-check" aria-hidden="true">
                {checked && <Check size={12} />}
              </span>
              <span className="doc-copy">
                <span className="doc-name">{docLabel(doc, meta)}</span>
                <span className="doc-hint">{DOC_HINTS[doc] ?? ""}</span>
              </span>
              <span className="doc-state">{checked ? "Ready" : "Add later"}</span>
            </label>
          );
        })}
      </div>

      <div className="soft-note">
        <Info />
        <p>
          Missing something? Send the claim anyway. We'll remind you, and you
          can add documents from your claim page at any time.
        </p>
      </div>
    </div>
  );
}

function StepEstimate({
  claimType,
  policy,
  estimate,
  updateLine,
  addLine,
  removeLine,
  total,
}) {
  if (claimType === "theft") {
    const idv = Number(policy?.idv_inr) || 0;
    return (
      <div className="step-body">
        <div className="theft-panel">
          <p className="eyebrow">Theft claims work differently</p>
          <h2>We work from your car's insured value.</h2>
          <p>
            You don't need repair lines for a stolen car. We'll use the IDV on
            your policy, less the compulsory ₹1,000 deductible, subject to our
            claim checks.
          </p>
          <dl className="mini-summary">
            <div>
              <dt>Insured value (IDV)</dt>
              <dd>{inr(idv)}</dd>
            </div>
            <div>
              <dt>Compulsory deductible</dt>
              <dd>−{inr(1000)}</dd>
            </div>
            <div className="mini-total">
              <dt>Indicative payout</dt>
              <dd>{inr(Math.max(0, idv - 1000))}</dd>
            </div>
          </dl>
          <p className="hint">
            The final amount is confirmed after the claim is reviewed.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="step-body">
      <div className="estimate-table">
        <div className="estimate-head" aria-hidden="true">
          <span>Item</span>
          <span>Part type</span>
          <span>Amount (₹)</span>
          <span />
        </div>
        <div className="estimate-rows">
          {estimate.map((line, index) => (
            <div className="estimate-row" key={index}>
              <div className="estimate-cell">
                <label className="sr-only" htmlFor={`item-${index}`}>
                  Repair item {index + 1}
                </label>
                <input
                  id={`item-${index}`}
                  className="input"
                  value={line.item}
                  onChange={(event) =>
                    updateLine(index, { item: event.target.value })
                  }
                  placeholder="e.g. Rear bumper"
                  autoComplete="off"
                />
              </div>
              <div className="estimate-cell">
                <label className="sr-only" htmlFor={`part-${index}`}>
                  Part type for item {index + 1}
                </label>
                <select
                  id={`part-${index}`}
                  className="input"
                  value={line.part_type}
                  onChange={(event) =>
                    updateLine(index, { part_type: event.target.value })
                  }
                >
                  {PART_OPTIONS.map((part) => (
                    <option key={part} value={part}>
                      {PART_LABELS[part]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="estimate-cell amount-cell">
                <label className="sr-only" htmlFor={`amount-${index}`}>
                  Amount for item {index + 1}
                </label>
                <span className="rupee-prefix" aria-hidden="true">
                  ₹
                </span>
                <input
                  id={`amount-${index}`}
                  className="input amount-input"
                  type="number"
                  min="0"
                  step="1"
                  inputMode="numeric"
                  value={line.amount_inr}
                  onChange={(event) =>
                    updateLine(index, { amount_inr: event.target.value })
                  }
                  placeholder="0"
                />
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => removeLine(index)}
                aria-label={`Remove item ${index + 1}`}
                disabled={estimate.length === 1}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="estimate-footer">
        <button type="button" className="text-link" onClick={addLine}>
          + Add another item
        </button>
        <div className="estimate-total">
          <span>Estimate total</span>
          <strong>{inr(total)}</strong>
        </div>
      </div>

      <div className="soft-note">
        <Info />
        <p>
          This isn't your payout. Depreciation and the ₹1,000 deductible are
          applied afterwards — you'll see the full breakdown on your claim
          page.
          {policy?.zero_dep_addon
            ? " Your policy includes zero-depreciation cover, which may increase what we pay."
            : ""}
        </p>
      </div>
    </div>
  );
}

function ReviewSection({ title, onEdit, children }) {
  return (
    <section className="review-section">
      <div className="review-section-head">
        <h2>{title}</h2>
        <button type="button" className="text-link" onClick={onEdit}>
          Edit
        </button>
      </div>
      {children}
    </section>
  );
}

function StepReview({
  policy,
  claimType,
  incidentDate,
  description,
  declarationSummary,
  cause,
  selectedGarage,
  required,
  chosenDocs,
  missingDocs,
  meta,
  estimate,
  estimateTotal,
  consent,
  setConsent,
  consentError,
  submitting,
  goToStep,
}) {
  const causeLabel =
    CAUSE_OPTIONS.find((option) => option.value === cause)?.label ??
    titleCase(cause);
  const usableEstimate =
    claimType === "theft"
      ? [
          {
            item: "Vehicle (theft)",
            part_type: "total",
            amount_inr: Number(policy?.idv_inr) || 0,
          },
        ]
      : estimate.filter((line) => line.item.trim() || Number(line.amount_inr) > 0);

  const readyDocs = required.length - missingDocs.length;

  return (
    <div className="step-body review-body">
      <div className="review-main">
        <ReviewSection title="Policy and car" onEdit={() => goToStep(0)}>
          <dl className="review-dl">
            <div>
              <dt>Car</dt>
              <dd>
                {policy?.vehicle_make_model} · {policy?.vehicle_reg_no}
              </dd>
            </div>
            <div>
              <dt>Policy</dt>
              <dd>
                {policy?.policy_no} · {policy?.holder_first_name}
              </dd>
            </div>
            <div>
              <dt>Cover</dt>
              <dd>
                IDV {inr(policy?.idv_inr)}
                {policy?.zero_dep_addon ? " · zero-dep included" : ""}
              </dd>
            </div>
          </dl>
        </ReviewSection>

        <ReviewSection title="What happened" onEdit={() => goToStep(1)}>
          <dl className="review-dl">
            <div>
              <dt>Claim type</dt>
              <dd>{CLAIM_TYPE_LABELS[claimType] ?? titleCase(claimType)}</dd>
            </div>
            <div>
              <dt>Date</dt>
              <dd>{formatDate(incidentDate)}</dd>
            </div>
            <div>
              <dt>Cause</dt>
              <dd>{causeLabel}</dd>
            </div>
            <div>
              <dt>Description</dt>
              <dd className="review-description">{description}</dd>
            </div>
            <div>
              <dt>Declarations</dt>
              <dd>{declarationSummary}</dd>
            </div>
          </dl>
        </ReviewSection>

        <ReviewSection title="Garage" onEdit={() => goToStep(2)}>
          {selectedGarage ? (
            <dl className="review-dl">
              <div>
                <dt>Garage</dt>
                <dd>{selectedGarage.name}</dd>
              </div>
              <div>
                <dt>City</dt>
                <dd>{selectedGarage.city}</dd>
              </div>
              <div>
                <dt>Payment</dt>
                <dd>
                  {selectedGarage.network
                    ? "Cashless with the garage"
                    : "You pay, then we reimburse"}
                </dd>
              </div>
            </dl>
          ) : (
            <p className="empty-note">No garage selected.</p>
          )}
        </ReviewSection>

        <ReviewSection title="Documents" onEdit={() => goToStep(3)}>
          <ul className="review-doc-list">
            {required.map((doc) => {
              const have = chosenDocs.includes(doc);
              return (
                <li key={doc} className={have ? "have" : "missing"}>
                  <span className="review-doc-icon" aria-hidden="true">
                    {have ? <Check size={12} /> : "–"}
                  </span>
                  <span>{docLabel(doc, meta)}</span>
                  <span className="review-doc-state">
                    {have ? "Ready" : "Sharing later"}
                  </span>
                </li>
              );
            })}
          </ul>
          {missingDocs.length > 0 && (
            <p className="hint">
              We'll ask for the missing documents on your claim page.
            </p>
          )}
        </ReviewSection>

        <ReviewSection title="Repair estimate" onEdit={() => goToStep(4)}>
          {claimType === "theft" ? (
            <dl className="review-dl">
              <div>
                <dt>Basis</dt>
                <dd>Car's insured value (IDV)</dd>
              </div>
              <div>
                <dt>IDV</dt>
                <dd>{inr(policy?.idv_inr)}</dd>
              </div>
              <div>
                <dt>Compulsory deductible</dt>
                <dd>−{inr(1000)}</dd>
              </div>
            </dl>
          ) : (
            <>
              <div className="review-estimate">
                {usableEstimate.map((line, index) => (
                  <div key={index}>
                    <span>{line.item || "Untitled item"}</span>
                    <span className="review-part">
                      {PART_LABELS[line.part_type] ?? titleCase(line.part_type)}
                    </span>
                    <span>{inr(line.amount_inr)}</span>
                  </div>
                ))}
              </div>
              <div className="review-total">
                <span>Estimate total</span>
                <strong>{inr(estimateTotal)}</strong>
              </div>
            </>
          )}
        </ReviewSection>

        <div className={`consent-box${consentError ? " has-error" : ""}`}>
          <label className="consent">
            <input
              id="claim-consent"
              type="checkbox"
              checked={consent}
              aria-invalid={Boolean(consentError)}
              aria-describedby={consentError ? "consent-error" : undefined}
              onChange={(event) => setConsent(event.target.checked)}
            />
            <span>
              I confirm these details are true and complete to the best of my
              knowledge.
            </span>
          </label>
          {consentError && (
            <p className="consent-error" id="consent-error" role="alert">
              {consentError}
            </p>
          )}
          <p className="hint">
            Sending this doesn't approve the claim. We'll check it and tell you
            what happens next.
          </p>
        </div>
      </div>

      <aside className="review-aside" aria-label="Claim summary">
        <div className="review-summary">
          <p className="eyebrow">Your claim at a glance</p>
          <dl className="review-summary-list">
            <div>
              <dt>Car</dt>
              <dd>{policy?.vehicle_make_model || "—"}</dd>
            </div>
            <div>
              <dt>Garage</dt>
              <dd>{selectedGarage?.name || "Not chosen"}</dd>
            </div>
            <div>
              <dt>Documents</dt>
              <dd>
                {readyDocs} of {required.length} ready
              </dd>
            </div>
          </dl>
          <div className="review-summary-total">
            <span>{claimType === "theft" ? "Insured value" : "Repair estimate"}</span>
            <strong>
              {inr(claimType === "theft" ? policy?.idv_inr : estimateTotal)}
            </strong>
          </div>
          <p className="review-summary-note">
            Deductions and the final amount are shown after we check your
            documents. Nothing is approved until a claims executive reviews it.
          </p>
        </div>

        <div className="next-strip">
          <p className="eyebrow">After you send</p>
          <ol>
            <li>
              <span>1</span> We check your policy and documents.
            </li>
            <li>
              <span>2</span> A claims executive reviews anything that needs a
              person.
            </li>
            <li>
              <span>3</span> You get a repair date or a payout decision here.
            </li>
          </ol>
          {submitting && (
            <p className="hint" aria-live="polite">
              Sending your claim…
            </p>
          )}
        </div>
      </aside>
    </div>
  );
}
