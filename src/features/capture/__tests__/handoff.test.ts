import { describe, expect, it } from 'vitest';
import type { IdentifyCandidate } from '../../../services/cardScannerApi';
import {
  clearDraft,
  DRAFT_MAX_AGE_MS,
  emptyDraft,
  loadDraft,
  priceableCardId,
  saveDraft,
  withCandidate,
  withFinish,
  withPhoto,
  withSavedToVault,
  withSwappedSides,
} from '../handoff';

const T0 = Date.UTC(2026, 11, 18, 18, 0, 0);
const FRONT = 'data:image/jpeg;base64,FRONT';
const BACK = 'data:image/jpeg;base64,BACK';

const charizard: IdentifyCandidate = {
  cardId: 'base1-4',
  game: 'pokemon',
  name: 'Charizard',
  setCode: 'base1',
  setName: 'Base',
  number: '4',
  denominator: '102',
  language: 'en',
  rarity: 'Rare Holo',
  score: 0.97,
  evidence: [],
};

function memoryStorage(capacity = Infinity) {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > capacity) throw new Error('QuotaExceededError');
      data.set(key, value);
    },
    removeItem: (key: string) => void data.delete(key),
  };
}

describe('capture hand-off', () => {
  it('carries the game, both photos, the exact print and the destination across a reload', () => {
    const storage = memoryStorage();
    let draft = emptyDraft('onepiece', T0);
    draft = withPhoto(draft, 'front', FRONT, T0);
    draft = withPhoto(draft, 'back', BACK, T0);
    draft = withCandidate(draft, { ...charizard, game: 'onepiece', cardId: 'OP01-001' }, true, T0);
    draft = { ...draft, destination: 'grading' };
    expect(saveDraft(storage, draft)).toBe('saved');

    expect(loadDraft(storage, T0 + 60_000)).toEqual(draft);
  });

  it('attaches a price only to a print the collector confirmed', () => {
    const picked = withCandidate(emptyDraft('pokemon', T0), charizard, false, T0);
    expect(priceableCardId(picked)).toBeNull();
    expect(priceableCardId(withCandidate(picked, charizard, true, T0))).toBe('base1-4');
    expect(priceableCardId(emptyDraft('pokemon', T0))).toBeNull();
  });

  it('does not accept a stored confirmation with no print behind it', () => {
    const storage = memoryStorage();
    storage.setItem(
      'tcg_capture_draft_v1',
      JSON.stringify({
        game: 'pokemon',
        front: FRONT,
        candidate: null,
        confirmed: true,
        updatedAt: T0,
      })
    );
    expect(loadDraft(storage, T0)).toMatchObject({
      confirmed: false,
      candidate: null,
      front: FRONT,
    });
  });

  it('treats a new front photo as a different card, and keeps the print when only the back changes', () => {
    const confirmed = withCandidate(
      withPhoto(emptyDraft('pokemon', T0), 'front', FRONT, T0),
      charizard,
      true,
      T0
    );
    expect(withPhoto(confirmed, 'back', BACK, T0)).toMatchObject({
      confirmed: true,
      candidate: charizard,
    });
    expect(withPhoto(confirmed, 'front', BACK, T0)).toMatchObject({
      confirmed: false,
      candidate: null,
    });
  });

  it('keeps the front when the back is removed', () => {
    const both = withPhoto(
      withPhoto(emptyDraft('pokemon', T0), 'front', FRONT, T0),
      'back',
      BACK,
      T0
    );
    expect(withPhoto(both, 'back', null, T0)).toMatchObject({ front: FRONT, back: null });
  });

  it('swaps the sides and drops the identification made from the old front', () => {
    const both = withPhoto(
      withPhoto(emptyDraft('pokemon', T0), 'front', FRONT, T0),
      'back',
      BACK,
      T0
    );
    const swapped = withSwappedSides(withCandidate(both, charizard, true, T0), T0);
    expect(swapped).toMatchObject({ front: BACK, back: FRONT, candidate: null, confirmed: false });
  });

  it('forgets a draft after six hours', () => {
    const storage = memoryStorage();
    saveDraft(storage, withPhoto(emptyDraft('pokemon', T0), 'front', FRONT, T0));
    expect(loadDraft(storage, T0 + DRAFT_MAX_AGE_MS)).not.toBeNull();
    expect(loadDraft(storage, T0 + DRAFT_MAX_AGE_MS + 1)).toBeNull();
    expect(storage.getItem('tcg_capture_draft_v1')).toBeNull();
  });

  it('when the photos do not fit, still saves the print and destination and says so', () => {
    const storage = memoryStorage(600);
    const big = `data:image/jpeg;base64,${'A'.repeat(2000)}`;
    const draft = {
      ...withCandidate(withPhoto(emptyDraft('pokemon', T0), 'front', big, T0), charizard, true, T0),
      destination: 'grading' as const,
    };
    expect(saveDraft(storage, draft)).toBe('memory-only');
    expect(loadDraft(storage, T0)).toMatchObject({
      front: null,
      confirmed: true,
      destination: 'grading',
      candidate: { cardId: 'base1-4' },
    });
  });

  it('ignores anything that is not a photo or is unreadable', () => {
    const storage = memoryStorage();
    storage.setItem(
      'tcg_capture_draft_v1',
      JSON.stringify({ game: 'pokemon', front: 'https://example.test/x.jpg', updatedAt: T0 })
    );
    expect(loadDraft(storage, T0)?.front).toBeNull();
    storage.setItem('tcg_capture_draft_v1', '{not json');
    expect(loadDraft(storage, T0)).toBeNull();
    clearDraft(storage);
    expect(loadDraft(null, T0)).toBeNull();
  });
});

describe('one photographed copy is saved to the vault once', () => {
  it('remembers the save across screens and a reload, and forgets it for a new front photo', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    };
    const picked = withCandidate(
      withPhoto(emptyDraft('pokemon', T0), 'front', FRONT, T0),
      charizard,
      true,
      T0
    );
    const saved = withSavedToVault(picked, 'base1-4', T0 + 1);
    expect(saveDraft(storage, saved)).toBe('saved');
    expect(loadDraft(storage, T0 + 2)?.savedToVault).toBe('base1-4');

    // Adding the back is the same copy; a new front is a different card.
    expect(withPhoto(saved, 'back', BACK, T0 + 3).savedToVault).toBe('base1-4');
    expect(withPhoto(saved, 'front', BACK, T0 + 3).savedToVault).toBeNull();
  });

  it('reads an older stored draft without the field as not saved', () => {
    const storage = {
      getItem: () => JSON.stringify({ game: 'pokemon', front: FRONT, updatedAt: T0 }),
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    expect(loadDraft(storage, T0 + 1)?.savedToVault).toBeNull();
  });
});

describe('the finish picked for the confirmed print', () => {
  const pikachu: IdentifyCandidate = { ...charizard, cardId: 'swsh4-44', name: 'Pikachu' };

  it('travels with the draft and is dropped when the print changes', () => {
    const picked = withCandidate(
      withPhoto(emptyDraft('pokemon', T0), 'front', FRONT, T0),
      charizard,
      true,
      T0
    );
    const reverse = withFinish(picked, 'reverseHolofoil', T0 + 1);
    expect(reverse.finish).toBe('reverseHolofoil');
    // Confirming the same print again keeps it; another print starts from its default.
    expect(withCandidate(reverse, charizard, true, T0 + 2).finish).toBe('reverseHolofoil');
    expect(withCandidate(reverse, pikachu, true, T0 + 2).finish).toBeNull();
    expect(withPhoto(reverse, 'front', BACK, T0 + 2).finish).toBeNull();
    expect(withFinish(emptyDraft('pokemon', T0), 'holofoil', T0).finish).toBeNull();
  });
});
