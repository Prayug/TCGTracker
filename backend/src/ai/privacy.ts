/**
 * What may leave the process.
 *
 * Market data is public. Anything built from one account's collection is
 * private: it is processed locally and reaches a model provider only when the
 * person has said yes to sending those specific items. Images, scans and
 * account identifiers have no path out at all.
 */
import type { EvidenceItem } from './types';
import { containsBinaryPayload } from './untrusted';

/** A person's explicit, per-request agreement to send named private items. */
export interface PrivateConsent {
  sendPrivateSubset: true;
  /** Exactly which private evidence ids may be sent. Nothing else is. */
  evidenceIds: string[];
}

export class OutboundBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OutboundBlockedError';
  }
}

export interface OutboundSelection {
  /** Evidence a provider may see. */
  outbound: EvidenceItem[];
  /** Private items held back for lack of consent. */
  withheldPrivate: number;
  /** True when there is private evidence and none of it may be sent. */
  blocked: boolean;
}

export function selectOutboundEvidence(
  evidence: EvidenceItem[],
  consent: PrivateConsent | undefined
): OutboundSelection {
  const allowed = new Set(consent?.sendPrivateSubset === true ? consent.evidenceIds : []);
  const outbound: EvidenceItem[] = [];
  let privateItems = 0;
  let withheldPrivate = 0;
  for (const item of evidence) {
    // Suspicious outside text never goes into a prompt, cited or not.
    if (item.suspicious) continue;
    if (!item.private) {
      outbound.push(item);
      continue;
    }
    privateItems += 1;
    if (allowed.has(item.id)) outbound.push(item);
    else withheldPrivate += 1;
  }
  return {
    outbound,
    withheldPrivate,
    blocked: privateItems > 0 && withheldPrivate === privateItems,
  };
}

/**
 * The cache and budget scope. Private evidence always belongs to an account;
 * building it without one is a programming error, not something to guess at.
 */
export function scopeFor(evidence: EvidenceItem[], userId: number | null | undefined): string {
  const hasPrivate = evidence.some((item) => item.private);
  if (!hasPrivate) return 'public';
  if (userId == null || !Number.isInteger(userId)) {
    throw new OutboundBlockedError('Private evidence needs the account it belongs to');
  }
  return `user:${userId}`;
}

/** Last check on the exact text about to be sent. */
export function assertOutboundSafe(payload: string): void {
  if (containsBinaryPayload(payload)) {
    throw new OutboundBlockedError('Images and files are never sent to a model provider');
  }
}
