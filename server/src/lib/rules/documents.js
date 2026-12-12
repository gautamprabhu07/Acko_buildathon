import { REQUIRED_DOCUMENTS, DOC_LABELS } from "../constants.js";

/** B1: required documents for a claim type. */
export function requiredDocuments(claimType) {
  return REQUIRED_DOCUMENTS[claimType] ?? [];
}

/** B1: which required documents have not been submitted. Order follows the B1 table. */
export function missingDocuments(claimType, submitted = []) {
  const have = new Set(submitted);
  return requiredDocuments(claimType).filter((doc) => !have.has(doc));
}

export function labelDocuments(docs = []) {
  return docs.map((d) => DOC_LABELS[d] ?? d);
}
