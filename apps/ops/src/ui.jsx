import React, { useEffect, useRef, useState } from "react";
import { api } from "./api.js";
import { formatDateTime, sentence } from "./format.js";

export function Card({ title, aside, children, className = "" }) {
  return (
    <section className={`card ${className}`}>
      <h3>
        <span>{title}</span>
        {aside && <span className="card-aside">{aside}</span>}
      </h3>
      <div className="body">{children}</div>
    </section>
  );
}

export function KV({ rows }) {
  return (
    <dl className="kv">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Native dialog: focus trapping, Escape and backdrop come from the browser. */
export function Modal({ title, onClose, children, wide }) {
  const ref = useRef(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
    d?.querySelector("[data-autofocus]")?.focus();
  }, []);
  return (
    <dialog ref={ref} className={`modal ${wide ? "wide" : ""}`} onClose={onClose} aria-label={title}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="btn ghost" onClick={onClose}>
          Close
        </button>
      </header>
      <div className="modal-body">{children}</div>
    </dialog>
  );
}

const VERIFY_LABEL = { UNVERIFIED: "Not verified", ACCEPTED: "Accepted", REPLACEMENT_REQUESTED: "Replacement asked" };

/** File bytes need the auth header, so they are fetched as a blob. */
function useBlobUrl(fileId, enabled) {
  const [state, setState] = useState({ url: null, error: null });
  useEffect(() => {
    if (!enabled) return undefined;
    let url = null;
    let live = true;
    setState({ url: null, error: null });
    api
      .fileBlob(fileId)
      .then((blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setState({ url, error: null });
      })
      .catch((e) => live && setState({ url: null, error: e.message }));
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [fileId, enabled]);
  return state;
}

function FileTile({ file, label, onOpen }) {
  const image = file.mime_type?.startsWith("image/");
  const { url } = useBlobUrl(file.file_id, image);
  return (
    <button type="button" className="file-tile" onClick={onOpen} title={file.filename}>
      <span className="thumb">{image && url ? <img src={url} alt="" /> : <b>{image ? "…" : "PDF"}</b>}</span>
      <span className="file-meta">
        <strong>{label ?? sentence(file.doc_type)}</strong>
        <span className="sub">{file.filename}</span>
        <span className={`sub verify-${file.verification_status}`}>
          {VERIFY_LABEL[file.verification_status] ?? file.verification_status}
        </span>
      </span>
    </button>
  );
}

function Preview({ file, label, onClose }) {
  const { url, error } = useBlobUrl(file.file_id, true);
  return (
    <Modal title={file.filename} onClose={onClose} wide>
      <p className="hint">
        {label ?? sentence(file.doc_type)} · uploaded by {file.uploader_role} · {formatDateTime(file.created_at)}
        {file.doc_type === "BOTH_KEYS" && " · a photo is not physical verification of the keys"}
      </p>
      {error && <div className="inline-error">{error}</div>}
      {!error && !url && <p className="hint">Loading file…</p>}
      {url &&
        (file.mime_type === "application/pdf" ? (
          <iframe className="preview-frame" src={url} title={file.filename} />
        ) : (
          <img className="preview-img" src={url} alt={file.filename} />
        ))}
      {url && (
        <p>
          <a href={url} download={file.filename}>
            Download
          </a>
        </p>
      )}
    </Modal>
  );
}

export function Files({ files, labels = {}, empty = "No files uploaded." }) {
  const [open, setOpen] = useState(null);
  if (!files?.length) return <p className="hint">{empty}</p>;
  return (
    <div className="files">
      {files.map((f) => (
        <FileTile key={f.file_id} file={f} label={labels[f.doc_type]} onOpen={() => setOpen(f)} />
      ))}
      {open && <Preview file={open} label={labels[open.doc_type]} onClose={() => setOpen(null)} />}
    </div>
  );
}
