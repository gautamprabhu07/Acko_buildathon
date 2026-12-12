const KEY = "claimdesk.customer.recentClaims.v1";

export function readRecentClaims() {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function rememberClaim(claim) {
  try {
    const existing = readRecentClaims();
    const next = [
      {
        claim_id: claim.claim_id,
        vehicle: claim.vehicle ?? null,
        status: claim.status ?? null,
        filed_at: new Date().toISOString(),
      },
      ...existing.filter((c) => c.claim_id !== claim.claim_id),
    ].slice(0, 5);
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Local storage is a convenience, never a dependency.
  }
}
