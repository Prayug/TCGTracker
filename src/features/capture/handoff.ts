/**
 * The capture in progress, carried between the scanner and the grading page.
 *
 * One draft per tab: the active game, the front and back photos, the exact
 * print the collector picked, whether they confirmed it, and where they were
 * headed. It survives a route change and a reload (session storage), so a
 * collector who photographs a card while the service is down can come back
 * and send the same photos.
 */
import type { IdentifyCandidate, VisionGame } from '../../services/cardScannerApi';

export type CaptureDestination = 'scanner' | 'grading';

export interface CaptureDraft {
  game: VisionGame;
  front: string | null;
  back: string | null;
  /** The exact print, as picked. Never swapped for a "close enough" card. */
  candidate: IdentifyCandidate | null;
  /** True only after the collector confirmed the print. Prices need this. */
  confirmed: boolean;
  /** The finish (price key) picked for that print; null reads the card's default finish. */
  finish: string | null;
  destination: CaptureDestination | null;
  /**
   * The print these photos were saved to the vault as. One photographed copy is
   * one lot, so a later screen with the same photos does not offer to save it again.
   */
  savedToVault: string | null;
  updatedAt: number;
}

const KEY = 'tcg_capture_draft_v1';
/** Photos of a card on a table are not kept around longer than a working session. */
export const DRAFT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function emptyDraft(game: VisionGame, now: number): CaptureDraft {
  return {
    game,
    front: null,
    back: null,
    candidate: null,
    confirmed: false,
    finish: null,
    destination: null,
    savedToVault: null,
    updatedAt: now,
  };
}

const isPhoto = (value: unknown): value is string =>
  typeof value === 'string' && value.startsWith('data:image/');

export function loadDraft(storage: Store | null, now: number): CaptureDraft | null {
  try {
    const raw = storage?.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CaptureDraft>;
    if (typeof parsed.updatedAt !== 'number' || now - parsed.updatedAt > DRAFT_MAX_AGE_MS) {
      storage?.removeItem(KEY);
      return null;
    }
    const candidate =
      parsed.candidate && typeof parsed.candidate.cardId === 'string' ? parsed.candidate : null;
    return {
      game: parsed.game === 'onepiece' ? 'onepiece' : 'pokemon',
      front: isPhoto(parsed.front) ? parsed.front : null,
      back: isPhoto(parsed.back) ? parsed.back : null,
      candidate,
      // A confirmation without a print to confirm means nothing.
      confirmed: candidate != null && parsed.confirmed === true,
      finish: candidate != null && typeof parsed.finish === 'string' ? parsed.finish : null,
      destination:
        parsed.destination === 'scanner' || parsed.destination === 'grading'
          ? parsed.destination
          : null,
      savedToVault: typeof parsed.savedToVault === 'string' ? parsed.savedToVault : null,
      updatedAt: parsed.updatedAt,
    };
  } catch {
    return null;
  }
}

/**
 * Save the draft. When the photos do not fit in session storage the identity
 * and destination are still saved, and the caller is told the photos are held
 * in memory only.
 */
export function saveDraft(storage: Store | null, draft: CaptureDraft): 'saved' | 'memory-only' {
  if (!storage) return 'memory-only';
  try {
    storage.setItem(KEY, JSON.stringify(draft));
    return 'saved';
  } catch {
    try {
      storage.setItem(KEY, JSON.stringify({ ...draft, front: null, back: null }));
    } catch {
      // Nothing fits: the in-memory copy is all there is.
    }
    return 'memory-only';
  }
}

export function clearDraft(storage: Store | null): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // Storage is unavailable; there is nothing to clear.
  }
}

/** Changing the photos or the game invalidates what was said about them. */
export function withPhoto(
  draft: CaptureDraft,
  side: 'front' | 'back',
  photo: string | null,
  now: number
): CaptureDraft {
  const next = { ...draft, [side]: photo, updatedAt: now };
  // A new front is a different card until the collector says otherwise.
  return side === 'front'
    ? { ...next, candidate: null, confirmed: false, finish: null, savedToVault: null }
    : next;
}

/** The finish the collector picked for the confirmed print. */
export function withFinish(draft: CaptureDraft, finish: string | null, now: number): CaptureDraft {
  return { ...draft, finish: draft.candidate ? finish : null, updatedAt: now };
}

/** These photos became a vault lot for `cardId`. */
export function withSavedToVault(draft: CaptureDraft, cardId: string, now: number): CaptureDraft {
  return { ...draft, savedToVault: cardId, updatedAt: now };
}

export function withSwappedSides(draft: CaptureDraft, now: number): CaptureDraft {
  return {
    ...draft,
    front: draft.back,
    back: draft.front,
    candidate: null,
    confirmed: false,
    finish: null,
    updatedAt: now,
  };
}

export function withCandidate(
  draft: CaptureDraft,
  candidate: IdentifyCandidate | null,
  confirmed: boolean,
  now: number
): CaptureDraft {
  // A finish belongs to one print: another print starts from its own default.
  const finish = candidate && candidate.cardId === draft.candidate?.cardId ? draft.finish : null;
  return { ...draft, candidate, confirmed: candidate != null && confirmed, finish, updatedAt: now };
}

/**
 * A price may be attached only to a print the collector confirmed. Without
 * that, condition notes are fine but an exact price is not.
 */
export function priceableCardId(
  draft: Pick<CaptureDraft, 'candidate' | 'confirmed'>
): string | null {
  return draft.confirmed && draft.candidate ? draft.candidate.cardId : null;
}

// ── In-tab copy ──────────────────────────────────────────────────────────────

let memory: CaptureDraft | null = null;
const listeners = new Set<() => void>();

const sessionStore = (): Store | null => {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
};

export const draftStore = {
  get(now: number): CaptureDraft | null {
    if (!memory) memory = loadDraft(sessionStore(), now);
    return memory;
  },
  set(draft: CaptureDraft): 'saved' | 'memory-only' {
    memory = draft;
    const outcome = saveDraft(sessionStore(), draft);
    listeners.forEach((listener) => listener());
    return outcome;
  },
  clear(): void {
    memory = null;
    clearDraft(sessionStore());
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
