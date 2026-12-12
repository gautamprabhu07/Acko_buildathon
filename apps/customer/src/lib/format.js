const INR = new Intl.NumberFormat("en-IN", {
  maximumFractionDigits: 0,
});

/** Indian-grouped rupees: 6750 -> ₹6,750, 100000 -> ₹1,00,000. */
export function inr(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) {
    return "—";
  }
  const n = Number(value);
  return `${n < 0 ? "−" : ""}₹${INR.format(Math.abs(n))}`;
}

export function signedInr(value) {
  const n = Number(value);
  if (!n) return "₹0";
  return `${n < 0 ? "−" : "+"}₹${INR.format(Math.abs(n))}`;
}

function parseDate(value) {
  if (!value) return null;
  const [datePart] = String(value).split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

export function formatDate(value) {
  const date = parseDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

export function formatShortDate(value) {
  const date = parseDate(value);
  if (!date) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
  }).format(date);
}

export function formatDateTime(value) {
  if (!value) return "—";
  const [datePart, timePart = "00:00:00"] = String(value).split("T");
  const date = parseDate(datePart);
  if (!date) return "—";
  const [h, m] = timePart.split(":").map(Number);
  return `${new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date)}, ${new Intl.DateTimeFormat("en-IN", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(date.getFullYear(), date.getMonth(), date.getDate(), h || 0, m || 0))}`;
}

export function todayISO() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function titleCase(value) {
  return String(value ?? "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export const CLAIM_TYPE_LABELS = {
  accident: "Accident",
  theft: "Theft",
  flood: "Flood",
  glass: "Broken glass",
};

export const CLAIM_TYPE_HINTS = {
  accident: "Collision or impact",
  theft: "Car stolen",
  flood: "Water damage",
  glass: "Windshield or window",
};

export const PART_LABELS = {
  metal: "Metal body",
  plastic: "Plastic",
  paint: "Paint",
  glass: "Glass",
  labour: "Labour",
  rubber: "Rubber",
  fibreglass: "Fibreglass",
  total: "Whole vehicle",
};

export const PART_OPTIONS = [
  "metal",
  "plastic",
  "paint",
  "glass",
  "labour",
  "rubber",
  "fibreglass",
];

const FALLBACK_DOC_LABELS = {
  RC: "Registration certificate (RC)",
  DRIVING_LICENCE: "Driving licence",
  REPAIR_ESTIMATE: "Garage repair estimate",
  PHOTOS: "Photos of the damage",
  FIR: "Police FIR",
  BOTH_KEYS: "Both car keys",
};

const FALLBACK_REQUIRED = {
  accident: ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
  theft: ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"],
  flood: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
  glass: ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
};

export const DOC_HINTS = {
  RC: "The registration certificate for your car.",
  DRIVING_LICENCE: "The licence of the person who was driving.",
  REPAIR_ESTIMATE: "A written estimate from the garage, if you have one.",
  PHOTOS: "A few clear photos of the damage from different angles.",
  FIR: "The police complaint or FIR copy.",
  BOTH_KEYS: "Both keys that came with the car.",
};

export function docLabel(code, meta) {
  return meta?.document_labels?.[code] ?? FALLBACK_DOC_LABELS[code] ?? titleCase(code);
}

export function requiredDocs(claimType, meta) {
  return meta?.required_documents?.[claimType] ?? FALLBACK_REQUIRED[claimType] ?? [];
}

export const STATUS_COPY = {
  DOCS_PENDING: {
    label: "Documents needed",
    title: "We need a few more documents.",
    description:
      "Your claim is safely with us. Once the documents below are in, a claims executive can pick it up.",
    tone: "action",
    short: "Action needed",
  },
  CUSTOMER_CONFIRMATION_PENDING: {
    label: "Your decision",
    title: "This one's your call.",
    description:
      "The payout on this claim is smaller than the no-claim bonus you'd lose at renewal. Compare the two below before you decide.",
    tone: "action",
    short: "Decision pending",
  },
  FAST_TRACK_APPROVED: {
    label: "Approved",
    title: "Approved — your repair is covered.",
    description:
      "Your claim passed our checks. Your network garage will carry out the repair cashless, so you only pay anything that isn't covered.",
    tone: "good",
    short: "Approved",
  },
  APPROVED: {
    label: "Approved",
    title: "Your claim is approved.",
    description:
      "We've approved your claim. Your garage will confirm a service date and we'll settle the repair with them.",
    tone: "good",
    short: "Approved",
  },
  SETTLED: {
    label: "Settled",
    title: "This claim is complete.",
    description:
      "The repair has been settled. There's nothing more for you to do on this claim.",
    tone: "done",
    short: "Settled",
  },
  MANUAL_REVIEW: {
    label: "With a claims executive",
    title: "A claims executive is looking at your claim.",
    description:
      "Most claims take a few working days to review. They may call you if they need anything, and we'll message you as soon as something changes.",
    tone: "wait",
    short: "In review",
  },
  SENIOR_REVIEW: {
    label: "With a senior reviewer",
    title: "A senior reviewer is checking your claim.",
    description:
      "This is normal for higher-value or theft claims. There's nothing you need to do right now — we'll update you here.",
    tone: "wait",
    short: "In review",
  },
  REJECT_RECOMMENDED: {
    label: "Final checks",
    title: "Your claim is in its final checks.",
    description:
      "A reviewer is making sure the decision is right. We won't send you a rejection without a person checking it first.",
    tone: "wait",
    short: "Final checks",
  },
  REJECTED: {
    label: "Not approved",
    title: "This claim wasn't approved.",
    description:
      "If you're not sure why, or something has changed, reply to our last message and a claims executive will explain the decision or look again.",
    tone: "bad",
    short: "Not approved",
  },
  AUTO_CLOSED: {
    label: "Closed",
    title: "We closed this claim.",
    description:
      "We didn't receive the documents we asked for, so the claim closed automatically. You can still share them below and ask us to reopen it.",
    tone: "muted",
    short: "Closed",
  },
};

export function statusCopy(status) {
  return (
    STATUS_COPY[status] ?? {
      label: titleCase(status),
      title: "Your claim is moving.",
      description: "We'll post every update on this page.",
      tone: "wait",
      short: titleCase(status),
    }
  );
}
