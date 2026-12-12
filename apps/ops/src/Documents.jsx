import React, { useState } from "react";
import { Card, Files, Modal } from "./ui.jsx";
import { ReasonDialog } from "./Assessment.jsx";
import { formatDateTime, sentence } from "./format.js";

const REQUEST_STATE = { OPEN: "Waiting for customer", SUBMITTED: "Received: needs review", ACCEPTED: "Closed" };

export function RequestDialog({ claim, meta, initialReason = "", onClose, submit }) {
  const labels = meta?.document_labels ?? {};
  const options = [...Object.keys(labels).filter((d) => d !== "REPAIR_ESTIMATE" && d !== "OTHER"), "OTHER"];
  const [items, setItems] = useState([]);
  const [reason, setReason] = useState(initialReason);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [version] = useState(claim.version);
  const toggle = (d) => setItems((x) => (x.includes(d) ? x.filter((y) => y !== d) : [...x, d]));
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    const res = await submit("document-requests", { expected_version: version, items, reason: reason.trim() }, "Document request sent to the customer");
    setBusy(false);
    if (res.ok) onClose();
    else setError(res.error);
  };
  return (
    <Modal title="Request documents" onClose={onClose}>
      <form onSubmit={send} className="stack">
        <fieldset>
          <legend>Required evidence</legend>
          {options.map((d) => (
            <label key={d} className="check">
              <input type="checkbox" checked={items.includes(d)} onChange={() => toggle(d)} />
              {labels[d] ?? "Other document"}
            </label>
          ))}
        </fieldset>
        <label>
          Instructions the customer will see
          <textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} required />
        </label>
        {error && <div className="inline-error" role="alert">{error}</div>}
        <button className="btn teal" disabled={busy || !items.length || !reason.trim()}>
          {busy ? "Sending…" : "Send request"}
        </button>
      </form>
    </Modal>
  );
}

export function DocumentsPanel({ claim, meta, submit, can, onRequest }) {
  const labels = meta?.document_labels ?? {};
  const [replace, setReplace] = useState(null);
  const [busy, setBusy] = useState(false);
  const { required, submitted, missing } = claim.documents;
  const requestFiles = new Set(claim.document_requests.flatMap((r) => r.files.map((f) => f.file_id)));
  const other = claim.files.filter((f) => f.uploader_role === "customer" && !requestFiles.has(f.file_id));
  const review = (requestId, body, msg) => submit(`document-requests/${requestId}/review`, body, msg);

  const accept = async (requestId) => {
    setBusy(true);
    await review(requestId, { expected_version: claim.version, decision: "ACCEPT", reason: "" }, "Documents accepted");
    setBusy(false);
  };

  return (
    <>
      {claim.document_requests.length > 0 && (
        <Card title="Additional document requests">
          {[...claim.document_requests].reverse().map((r) => (
            <div key={r.request_id} className="request">
              <div>
                <strong>{r.items.map((i) => i.label).join(", ")}</strong>
                <span className="tag">{REQUEST_STATE[r.status]}</span>
              </div>
              <div className="hint">
                Requested {formatDateTime(r.requested_at)}
                {r.responded_at ? ` · answered ${formatDateTime(r.responded_at)}` : " · no response yet"}
              </div>
              <div>{r.reason}</div>
              {r.response_note && <div className="quote">Customer: {r.response_note}</div>}
              <Files files={r.files} labels={labels} empty="Nothing received." />
              {r.status === "SUBMITTED" && can("REVIEW_DOCUMENTS") && (
                <div className="row-actions">
                  <button className="btn teal" disabled={busy} onClick={() => accept(r.request_id)}>
                    Accept documents
                  </button>
                  <button className="btn ghost" onClick={() => setReplace({ id: r.request_id, version: claim.version })}>
                    Ask for replacement
                  </button>
                </div>
              )}
            </div>
          ))}
        </Card>
      )}

      <Card title="Customer evidence" aside={missing.length ? `${missing.length} missing` : "Mandatory set complete"}>
        <div className="doc-list">
          {required.map((d) => {
            const have = submitted.includes(d);
            return (
              <span key={d} className={`doc-tag ${have ? "have" : "missing"}`}>
                {have ? "✓ " : "✗ "}
                {labels[d] ?? sentence(d)}
              </span>
            );
          })}
        </div>
        <Files files={other} labels={labels} empty={claim.intake_version === 2 ? "No files uploaded." : "Legacy claim: documents are recorded without files."} />
        {can("REQUEST_DOCUMENTS") && claim.intake_version === 2 && (
          <div className="row-actions">
            <button className="btn ghost" onClick={onRequest}>
              Request documents
            </button>
          </div>
        )}
      </Card>

      {replace && (
        <ReasonDialog
          title="Ask for replacement evidence"
          label="What is wrong with what they sent?"
          confirmLabel="Send back to customer"
          onClose={() => setReplace(null)}
          onSubmit={(reason) => review(replace.id, { expected_version: replace.version, decision: "REPLACE", reason }, "Replacement requested")}
        />
      )}
    </>
  );
}
