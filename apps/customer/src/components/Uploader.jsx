import React, { useEffect, useRef, useState } from "react";
import { api } from "../lib/api.js";
import { docHint, docLabel } from "../lib/format.js";
import { useMeta } from "../App.jsx";

const DEFAULT_LIMITS = { max_bytes: 8 * 1024 * 1024, mime_types: ["image/jpeg", "image/png", "image/webp", "application/pdf"] };
const size = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** A stored file, fetched with the session token. Opens full size on click. */
export function StoredFile({ file, caption, onRemove, onGone }) {
  const [url, setUrl] = useState(null);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const image = file.mime_type?.startsWith("image/");

  useEffect(() => {
    let live = true;
    let made = null;
    setError("");
    api.fileBlob(file.file_id).then(
      (blob) => {
        if (!live) return;
        made = URL.createObjectURL(blob);
        setUrl(made);
      },
      (err) => {
        if (!live) return;
        setError(err.status === 404 ? "No longer on the server" : "Preview didn't load");
        if (err.status === 404) onGone?.();
      }
    );
    return () => {
      live = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [file.file_id, tries]);

  return (
    <li className="file">
      {url ? (
        <a className="file-thumb" href={url} target="_blank" rel="noreferrer" aria-label={`Open ${file.filename}`}>
          {image ? <img src={url} alt="" /> : <span>PDF</span>}
        </a>
      ) : (
        <span className="file-thumb">{error ? "!" : "…"}</span>
      )}
      <div className="file-info">
        <strong>{file.filename}</strong>
        <span>{caption ?? `Uploaded · ${size(file.size_bytes)}`}</span>
        {error && (
          <span className="error-text">
            {error}{" "}
            <button type="button" className="link" onClick={() => setTries((n) => n + 1)}>Try again</button>
          </span>
        )}
      </div>
      {onRemove && (
        <button type="button" className="link" onClick={onRemove} aria-label={`Remove ${file.filename}`}>
          Remove
        </button>
      )}
    </li>
  );
}

/**
 * One document type. A file counts as uploaded only once the server has
 * answered 201; failures stay visible with retry until dismissed.
 */
export default function UploadSlot({ doc, files, onAdd, onDrop, claimId, onBusy, title }) {
  const { meta } = useMeta();
  const limits = meta?.upload ?? DEFAULT_LIMITS;
  const [pending, setPending] = useState([]);
  const [rejected, setRejected] = useState([]);
  const [over, setOver] = useState(false);
  const [removing, setRemoving] = useState("");
  const next = useRef(0);
  const label = title ?? docLabel(doc, meta);
  const busy = pending.some((p) => !p.error);

  useEffect(() => {
    onBusy?.(doc, busy);
    return () => onBusy?.(doc, false);
  }, [busy]);

  const patch = (key, change) => setPending((list) => list.map((p) => (p.key === key ? { ...p, ...change } : p)));

  async function start(item) {
    patch(item.key, { error: "", progress: 0 });
    try {
      const saved = await api.upload(item.file, doc, claimId, (progress) => patch(item.key, { progress }));
      onAdd(doc, saved);
      setPending((list) => list.filter((p) => p.key !== item.key));
    } catch (err) {
      patch(item.key, { error: err.message });
    }
  }

  function take(list) {
    const bad = [];
    for (const file of Array.from(list)) {
      if (!limits.mime_types.includes(file.type)) bad.push(`${file.name}: use a JPG, PNG, WEBP or PDF file.`);
      else if (file.size > limits.max_bytes) bad.push(`${file.name}: ${size(file.size)} is over the ${size(limits.max_bytes)} limit.`);
      else if (!file.size) bad.push(`${file.name}: the file is empty.`);
      else {
        const item = { key: ++next.current, file, progress: 0, error: "" };
        setPending((p) => [...p, item]);
        start(item);
      }
    }
    setRejected(bad);
  }

  async function remove(file) {
    setRemoving(file.file_id);
    try {
      await api.deleteFile(file.file_id);
      onDrop(doc, file.file_id);
    } catch (err) {
      if (err.status === 404) onDrop(doc, file.file_id);
      else setRejected([err.message]);
    } finally {
      setRemoving("");
    }
  }

  const picker = (e) => {
    take(e.target.files);
    e.target.value = "";
  };

  return (
    <section className={`slot${files.length ? " is-done" : ""}`} aria-label={label}>
      <header>
        <h3>{label}</h3>
        <span className={`chip ${files.length ? "green" : "amber"}`}>
          {files.length ? `${files.length} uploaded` : busy ? "Uploading" : "Still required"}
        </span>
      </header>
      {docHint(doc) && <p className="hint">{docHint(doc)}</p>}
      <div
        className={`dropzone${over ? " is-over" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files);
        }}
      >
        <span className="drop-copy">Drag files here, or</span>
        <label className="btn secondary">
          Browse files
          <input className="sr-only" type="file" multiple accept={limits.mime_types.join(",")} onChange={picker} />
        </label>
        <label className="btn secondary camera">
          Take photo
          <input className="sr-only" type="file" accept="image/*" capture="environment" onChange={picker} />
        </label>
        <span className="hint">JPG, PNG, WEBP or PDF, up to {size(limits.max_bytes)} each</span>
      </div>
      {rejected.map((m) => (
        <p key={m} className="error-text" role="alert">{m}</p>
      ))}
      <ul className="files">
        {files.map((f) => (
          <StoredFile
            key={f.file_id}
            file={f}
            onRemove={removing === f.file_id ? undefined : () => remove(f)}
            onGone={() => onDrop(doc, f.file_id)}
          />
        ))}
        {pending.map((p) => (
          <li key={p.key} className={`file${p.error ? " has-error" : ""}`}>
            <span className="file-thumb">{p.error ? "!" : `${p.progress}%`}</span>
            <div className="file-info">
              <strong>{p.file.name}</strong>
              {p.error ? (
                <span className="error-text" role="alert">Not uploaded. {p.error}</span>
              ) : (
                <progress max="100" value={p.progress} aria-label={`Uploading ${p.file.name}`} />
              )}
            </div>
            {p.error && (
              <span className="file-actions">
                <button type="button" className="link" onClick={() => start(p)}>Retry</button>
                <button type="button" className="link" onClick={() => setPending((l) => l.filter((x) => x.key !== p.key))}>
                  Dismiss
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** onAdd/onDrop for a {doc: files[]} map held by the caller. */
export function fileMap(setFiles) {
  return {
    onAdd: (doc, file) => setFiles((m) => ({ ...m, [doc]: [...(m[doc] ?? []), file] })),
    onDrop: (doc, id) => setFiles((m) => ({ ...m, [doc]: (m[doc] ?? []).filter((f) => f.file_id !== id) })),
  };
}
