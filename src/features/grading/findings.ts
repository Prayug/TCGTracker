import type { GradingClaim, GradingResult } from '../../types/grading';

const SEVERITY_ORDER: Record<string, number> = { severe: 0, major: 1, moderate: 2, minor: 3 };

/** Findings that change the score first, then by severity; ties keep the service's order. */
export function orderedClaims(result: GradingResult): GradingClaim[] {
  const claims = Array.isArray(result.claims) ? result.claims : [];
  return claims
    .map((claim, index) => ({ claim, index }))
    .sort(
      (a, b) =>
        Number(b.claim.affectsScore) - Number(a.claim.affectsScore) ||
        (SEVERITY_ORDER[a.claim.severity] ?? 9) - (SEVERITY_ORDER[b.claim.severity] ?? 9) ||
        a.index - b.index
    )
    .map((entry) => entry.claim);
}
