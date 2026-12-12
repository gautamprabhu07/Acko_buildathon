import React, { useEffect, useRef, useState } from "react";
import { api } from "./api.js";

export const size = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);

// Files need the auth header, so they are fetched as blobs; nothing is exposed by URL.
export function FileTile({ file, onRemove }) {
  const [url, setUrl] = useState(null);
  const [error, setError] = useState("");
  const dialog = useRef(null);
  const image = file.mime_type.startsWith("image/");
  const load = () => api(`/files/${file.file_id}`, { blob: true }).then(URL.createObjectURL);

  useEffect(() => {
    if (!image) return;
    let alive = true, made;
    load()
      .then((u) => { made = u; alive ? setUrl(u) : URL.revokeObjectURL(u); })
      .catch((e) => alive && setError(e.message));
    return () => { alive = false; if (made) URL.revokeObjectURL(made); };
  }, [file.file_id]);

  async function open() {
    if (image) return dialog.current.showModal();
    setError("");
    try {
      const u = await load();
      const a = document.createElement("a");
      a.href = u;
      a.download = file.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(u), 1000);
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <figure className="tile">
      <button type="button" className="thumb" onClick={open} disabled={image && !url}
        aria-label={`${image ? "Preview" : "Download"} ${file.filename}`}>
        {url ? <img src={url} alt="" /> : <span>{image ? "…" : "PDF"}</span>}
      </button>
      <figcaption>
        <span title={file.filename}>{file.filename}</span>
        <small>{file.doc_type.replaceAll("_", " ").toLowerCase()} · {size(file.size_bytes)}</small>
        {error && <small className="error">{error}</small>}
        {onRemove && <button type="button" className="link danger" onClick={onRemove}>Remove</button>}
      </figcaption>
      {image && (
        <dialog ref={dialog} onClick={() => dialog.current.close()}>
          {url && <img src={url} alt={file.filename} />}
          <button type="button">Close</button>
        </dialog>
      )}
    </figure>
  );
}

export function Uploader({ assignmentId, claimId, meta, label, docType, accept, onUploaded, onBusy }) {
  const [queue, setQueue] = useState([]); // pending and failed uploads only
  const limit = meta.upload.max_bytes;

  useEffect(() => onBusy(queue.some((q) => !q.error)), [queue]);

  async function send(item) {
    const form = new FormData();
    form.append("doc_type", docType);
    form.append("assignment_id", assignmentId);
    form.append("claim_id", claimId);
    form.append("file", item.file);
    setQueue((q) => q.map((x) => (x.key === item.key ? { ...x, error: "" } : x)));
    try {
      onUploaded(await api("/uploads", { method: "POST", body: form }));
      setQueue((q) => q.filter((x) => x.key !== item.key));
    } catch (e) {
      setQueue((q) => q.map((x) => (x.key === item.key ? { ...x, error: e.message, retry: true } : x)));
    }
  }

  function pick(e) {
    const items = [...e.target.files].map((file) => ({
      key: crypto.randomUUID(),
      file,
      error: !accept.includes(file.type) ? "Unsupported file type" : file.size > limit ? `Larger than ${size(limit)}` : "",
    }));
    e.target.value = "";
    setQueue((q) => [...q, ...items]);
    items.filter((i) => !i.error).forEach(send);
  }

  const drop = (key) => setQueue((q) => q.filter((x) => x.key !== key));

  return (
    <div className="uploader">
      <label className="button">
        {label}
        <input type="file" multiple accept={accept.join(",")} onChange={pick} />
      </label>
      <ul aria-live="polite">
        {queue.map((i) => (
          <li key={i.key} className={i.error ? "error" : ""}>
            {i.file.name}: {i.error || "uploading…"}
            {i.retry && i.error && <button type="button" className="link" onClick={() => send(i)}>Retry</button>}
            {i.error && <button type="button" className="link" onClick={() => drop(i.key)}>Dismiss</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
