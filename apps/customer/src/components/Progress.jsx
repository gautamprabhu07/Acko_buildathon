import React from "react";
import { Check } from "./icons.jsx";

export default function Progress({ steps, current }) {
  const percent = ((current + 1) / steps.length) * 100;
  return (
    <div className="progress">
      <div className="progress-meta">
        <span>
          Step {current + 1} of {steps.length}
        </span>
        <span className="progress-current">{steps[current].label}</span>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-valuenow={current + 1}
        aria-valuemin={1}
        aria-valuemax={steps.length}
        aria-label={`Filing progress: step ${current + 1} of ${steps.length}`}
      >
        <span className="progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <ol className="progress-steps">
        {steps.map((step, index) => (
          <li
            key={step.key}
            className={`progress-step ${
              index < current ? "is-done" : index === current ? "is-current" : ""
            }`}
            aria-current={index === current ? "step" : undefined}
          >
            <span className="progress-dot" aria-hidden="true">
              {index < current ? <Check size={12} /> : index + 1}
            </span>
            <span className="progress-label">{step.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
