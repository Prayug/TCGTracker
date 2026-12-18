import { useCallback, useEffect, useState } from 'react';
import type { IdentifyCandidate, VisionGame } from '../../services/cardScannerApi';
import {
  CaptureDestination,
  CaptureDraft,
  draftStore,
  emptyDraft,
  withCandidate,
  withFinish,
  withPhoto,
  withSavedToVault,
  withSwappedSides,
} from './handoff';

/**
 * The capture draft for this tab. A draft made under another game is not
 * silently re-labelled: the page that opens it switches to the draft's game.
 */
export function useCaptureDraft(game: VisionGame): {
  draft: CaptureDraft;
  /** False when the photos could not be saved for a reload and live in memory only. */
  persisted: boolean;
  setPhoto: (side: 'front' | 'back', photo: string | null) => void;
  swapSides: () => void;
  setCandidate: (candidate: IdentifyCandidate | null, confirmed: boolean) => void;
  setDestination: (destination: CaptureDestination | null) => void;
  /** The finish (price key) picked for the confirmed print. */
  setFinish: (finish: string | null) => void;
  /** These photos were saved to the vault as `cardId`: one copy, one lot. */
  markSavedToVault: (cardId: string) => void;
  reset: () => void;
} {
  const read = useCallback(() => {
    const now = Date.now();
    const existing = draftStore.get(now);
    return existing && existing.game === game ? existing : emptyDraft(game, now);
  }, [game]);

  const [draft, setDraft] = useState<CaptureDraft>(read);
  const [persisted, setPersisted] = useState(true);

  useEffect(() => {
    setDraft(read());
    return draftStore.subscribe(() => setDraft(read()));
  }, [read]);

  const commit = useCallback((next: CaptureDraft) => {
    setPersisted(draftStore.set(next) === 'saved');
  }, []);

  return {
    draft,
    persisted,
    setPhoto: (side, photo) => commit(withPhoto(read(), side, photo, Date.now())),
    swapSides: () => commit(withSwappedSides(read(), Date.now())),
    setCandidate: (candidate, confirmed) =>
      commit(withCandidate(read(), candidate, confirmed, Date.now())),
    setDestination: (destination) => commit({ ...read(), destination, updatedAt: Date.now() }),
    setFinish: (finish) => commit(withFinish(read(), finish, Date.now())),
    markSavedToVault: (cardId) => commit(withSavedToVault(read(), cardId, Date.now())),
    reset: () => {
      draftStore.clear();
      setPersisted(true);
    },
  };
}
