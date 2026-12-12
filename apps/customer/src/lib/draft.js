// The claim being prepared. One draft per policy, shared by the guided form and
// the assistant so either can take over from the other. Uploaded files are real
// server records; only their metadata is kept here.
import { useEffect, useState } from "react";
import { FIXED_CAUSE } from "./format.js";

export const emptyDraft = () => ({
  claim_type: null,
  incident_date: "",
  description: "",
  declarations: {},
  garage_id: null,
  files: {},
  turns: [],
  token: null,
  step: "policy",
  submit: null,
});

const key = (policy) => `claimdesk.v2.draft.${policy}`;

export function useDraft(policy) {
  const [draft, setDraft] = useState(() => {
    try {
      return { ...emptyDraft(), ...JSON.parse(sessionStorage.getItem(key(policy))) };
    } catch {
      return emptyDraft();
    }
  });
  useEffect(() => {
    sessionStorage.setItem(key(policy), JSON.stringify(draft));
  }, [policy, draft]);
  return [draft, setDraft];
}

export const clearDraft = (policy) => sessionStorage.removeItem(key(policy));

export const needsGarage = (meta, type) => meta?.garage_required?.[type] ?? type !== "theft";
export const requiredDocs = (meta, type) => meta?.required_documents?.[type] ?? [];

/** Changing type drops whatever no longer applies, so it can never be submitted. */
export function withType(draft, type) {
  const wasFixed = draft.declarations.cause === FIXED_CAUSE[draft.claim_type];
  const cause = FIXED_CAUSE[type] ?? (wasFixed ? undefined : draft.declarations.cause);
  return {
    ...draft,
    claim_type: type,
    garage_id: type === "theft" ? null : draft.garage_id,
    declarations: { ...draft.declarations, cause },
    token: null,
  };
}

/** Exactly the fields the server validates (and the assistant seals). */
export function claimFields(meta, d) {
  const fields = {
    claim_type: d.claim_type,
    incident_date: d.incident_date,
    description: d.description.trim(),
    declarations: d.declarations,
  };
  if (needsGarage(meta, d.claim_type)) fields.garage_id = d.garage_id;
  return fields;
}

export const fileIds = (meta, d) =>
  requiredDocs(meta, d.claim_type).flatMap((doc) => (d.files[doc] ?? []).map((f) => f.file_id));

export function problems(meta, d) {
  const out = [];
  if (!d.claim_type) out.push("claim_type");
  if (!d.incident_date) out.push("incident_date");
  if (d.description.trim().length < 10) out.push("description");
  for (const k of ["driver_had_valid_licence", "alcohol_involved", "commercial_use"])
    if (typeof d.declarations[k] !== "boolean") out.push(k);
  if (d.claim_type && needsGarage(meta, d.claim_type) && !d.garage_id) out.push("garage_id");
  return out;
}
