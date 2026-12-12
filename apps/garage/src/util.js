import { useCallback, useEffect, useState } from "react";

export const inr = (n) => (n == null ? "—" : `₹${Number(n).toLocaleString("en-IN")}`);
export const day = (s) =>
  s ? new Date(s).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "—";
export const words = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase().replaceAll("_", " ") : "");

export const STATUS = {
  REQUESTED: { label: "New request", tone: "warn", next: "Accept or decline" },
  ACCEPTED: { label: "Inspection in progress", tone: "info", next: "Inspect and submit assessment" },
  REVISION_REQUESTED: { label: "Revision requested", tone: "warn", next: "Submit a revised assessment" },
  SUBMITTED: { label: "With claims officer", tone: "info", next: "Officer review" },
  COMPLETED: { label: "Completed", tone: "ok", next: "Nothing to do" },
  DECLINED: { label: "Declined", tone: "closed", next: "Nothing to do" },
  SUPERSEDED: { label: "Reassigned", tone: "closed", next: "Nothing to do" },
};

export function useLoad(fn, deps) {
  const [state, setState] = useState({ loading: true });
  const reload = useCallback(async () => {
    try {
      const data = await fn();
      setState({ data });
    } catch (error) {
      setState((s) => ({ data: s.data, error }));
    }
  }, deps);
  useEffect(() => {
    setState({ loading: true });
    reload();
  }, [reload]);
  return { ...state, reload };
}
