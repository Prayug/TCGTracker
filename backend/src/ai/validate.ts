/**
 * Turns raw provider output into claims that may be shown.
 *
 * The provider returns one JSON object in a versioned shape. It is parsed
 * strictly (no fishing a JSON blob out of prose), checked against the schema,
 * the subject it names must be the one it was asked about, and each claim is
 * then checked on its own. Rejected claims are counted, never displayed.
 */
import { z } from 'zod';
import { checkClaim, contestedGroups, normalizeClaimText } from './claimCheck';
import type {
  Claim,
  EvidenceItem,
  EvidenceTag,
  FallbackReason,
  SubjectRef,
  WithheldClaim,
} from './types';

export const MAX_CLAIMS = 6;
export const MAX_CLAIM_LENGTH = 320;
const MAX_RAW_LENGTH = 8_000;

const claimSchema = z
  .object({
    text: z.string().min(1).max(1_000),
    evidence: z.array(z.string().min(1).max(80)).max(12),
    role: z.enum(['summary', 'driver', 'context']),
  })
  .strict();

const outputSchema = z
  .object({
    schema: z.string().min(1).max(80),
    subject: z.string().min(1).max(200),
    claims: z.array(claimSchema).max(24),
    cannot_explain: z.boolean().optional(),
  })
  .strict();

export type ModelOutput = z.infer<typeof outputSchema>;

/** The JSON shape a provider is asked for, written out for the prompt. */
export function describeOutputContract(schemaVersion: string, subjectId: string): string {
  return [
    'Return one JSON object and nothing else:',
    `{"schema":"${schemaVersion}","subject":"${subjectId}","claims":[{"text":"one plain sentence","evidence":["evidence id"],"role":"summary|driver|context"}],"cannot_explain":false}`,
    `At most ${MAX_CLAIMS} claims, each at most ${MAX_CLAIM_LENGTH} characters.`,
  ].join('\n');
}

export interface ValidationPolicy {
  schemaVersion: string;
  subject: SubjectRef;
  evidence: EvidenceItem[];
  causalTags?: readonly EvidenceTag[];
  /** Fewer accepted claims than this and the whole output is discarded. */
  minAcceptedClaims?: number;
}

export type ValidationOutcome =
  | {
      ok: true;
      claims: Claim[];
      withheld: WithheldClaim[];
      cannotExplain: boolean;
    }
  | { ok: false; reason: FallbackReason; withheld: WithheldClaim[] };

export const DEFAULT_CAUSAL_TAGS: readonly EvidenceTag[] = ['basis', 'proved_driver'];

function normalizeForCompare(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function validateClaims(
  claims: Claim[],
  policy: ValidationPolicy
): { accepted: Claim[]; withheld: WithheldClaim[] } {
  const evidence = new Map(policy.evidence.map((item) => [item.id, item]));
  const contested = contestedGroups(policy.evidence);
  const accepted: Claim[] = [];
  const withheld: WithheldClaim[] = [];
  const seen = new Set<string>();

  claims.forEach((claim, index) => {
    if (accepted.length >= MAX_CLAIMS) {
      withheld.push({ index, codes: ['too_long'] });
      return;
    }
    const result = checkClaim(claim, {
      subject: policy.subject,
      evidence,
      causalTags: policy.causalTags ?? DEFAULT_CAUSAL_TAGS,
      maxClaimLength: MAX_CLAIM_LENGTH,
      contested,
    });
    const key = normalizeForCompare(normalizeClaimText(claim.text));
    if (result.accepted && seen.has(key)) {
      withheld.push({ index, codes: ['duplicate'] });
      return;
    }
    if (!result.accepted) {
      withheld.push({ index, codes: result.codes });
      return;
    }
    seen.add(key);
    accepted.push({
      text: normalizeClaimText(claim.text),
      evidence: result.evidence,
      role: claim.role,
    });
  });

  return { accepted, withheld };
}

export function validateModelOutput(raw: unknown, policy: ValidationPolicy): ValidationOutcome {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return { ok: false, reason: 'empty_output', withheld: [] };
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_RAW_LENGTH) {
    return { ok: false, reason: 'malformed_json', withheld: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, reason: 'malformed_json', withheld: [] };
  }

  const shaped = outputSchema.safeParse(parsed);
  if (!shaped.success || shaped.data.schema !== policy.schemaVersion) {
    return { ok: false, reason: 'schema_invalid', withheld: [] };
  }
  if (shaped.data.subject !== policy.subject.id) {
    return { ok: false, reason: 'subject_mismatch', withheld: [] };
  }

  const { accepted, withheld } = validateClaims(shaped.data.claims, policy);
  const cannotExplain = shaped.data.cannot_explain === true;
  // "Cannot explain" still has to say something checkable; with nothing left
  // to show, the deterministic copy (which states what is known) is used.
  if (
    accepted.length === 0 ||
    (accepted.length < (policy.minAcceptedClaims ?? 1) && !cannotExplain)
  ) {
    return {
      ok: false,
      reason: shaped.data.claims.length === 0 ? 'empty_output' : 'validation_failed',
      withheld,
    };
  }
  return { ok: true, claims: accepted, withheld, cannotExplain };
}
