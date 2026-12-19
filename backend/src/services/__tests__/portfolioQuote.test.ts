/**
 * Which price a lot is marked at. The quote has to be for the copy the
 * collector holds: its finish, its slab, its condition.
 */
import type { VaultLot } from '@tcgtracker/shared';
import { getCardQuote, settleQueries } from '../../pricing/quoteService';
import { getLatestCanonicalPriceByCardId } from '../canonicalPriceService';
import { resolveVaultQuote } from '../portfolioService';

jest.mock('../canonicalPriceService', () => ({
  getLatestCanonicalPriceByCardId: jest.fn(),
}));
jest.mock('../../pricing/quoteService', () => ({
  getCardQuote: jest.fn(),
  settleQueries: jest.fn(),
}));

const canonical = getLatestCanonicalPriceByCardId as jest.Mock;
const cardQuote = getCardQuote as jest.Mock;
const settle = settleQueries as jest.Mock;
const NOW = new Date('2026-12-18T09:00:00.000Z');

function lot(overrides: Partial<VaultLot> = {}): VaultLot {
  return {
    lotId: 'lot-1',
    game: 'pokemon',
    cardId: 'swsh7-95',
    cardName: 'Umbreon V',
    variant: null,
    condition: 'near-mint',
    quantity: 1,
    cost: { state: 'unknown' },
    acquisition: null,
    acquiredAt: null,
    notes: null,
    grade: null,
    card: null,
    extra: null,
    links: [],
    sales: [],
    origin: 'client',
    gameSource: 'explicit',
    version: 1,
    createdVersion: 1,
    deletedAt: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

const resolved = (minor: number, feed: string, observedDay: string) => ({
  quote: {
    status: 'resolved',
    amount: { minor, currency: 'USD', scale: 2 },
    basis: { feed },
    freshness: { observedDay },
  },
});
const unknown = { quote: { status: 'unknown', amount: null, basis: null, freshness: null } };

describe('resolveVaultQuote', () => {
  beforeEach(() => {
    canonical.mockReset().mockResolvedValue(null);
    cardQuote.mockReset().mockResolvedValue(null);
    settle
      .mockReset()
      .mockImplementation(async (queries: unknown[]) =>
        queries.map((query) => ({ kind: 'query', query }))
      );
  });

  it('settles a One Piece image id to its printing before quoting it', async () => {
    settle.mockImplementation(async (queries: Array<Record<string, unknown>>) =>
      queries.map((query) => ({
        kind: 'query',
        query: { ...query, cardId: 'OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel)' },
        requestedId: query.cardId,
      }))
    );
    cardQuote.mockResolvedValue(resolved(21999, 'tcgplayer', '2026-12-17'));
    const luffy = lot({ game: 'onepiece', cardId: 'OP05-119_p1', cardName: 'Monkey.D.Luffy' });

    await expect(resolveVaultQuote(luffy, NOW)).resolves.toEqual({
      unitCents: 21999,
      source: 'tcgplayer',
      asOf: '2026-12-17',
    });
    expect(cardQuote.mock.calls[0][0]).toMatchObject({
      game: 'onepiece',
      cardId: 'OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel)',
    });
  });

  it('has no quote for an image id shared by several printings', async () => {
    settle.mockResolvedValue([{ kind: 'ambiguous', requestedId: 'OP05-119', candidates: [] }]);
    cardQuote.mockResolvedValue(resolved(5000, 'tcgplayer', '2026-12-17'));
    const luffy = lot({ game: 'onepiece', cardId: 'OP05-119', cardName: 'Monkey.D.Luffy' });

    await expect(resolveVaultQuote(luffy, NOW)).resolves.toBeNull();
    expect(cardQuote).not.toHaveBeenCalled();
  });

  it('asks for the finish the lot holds, not the card default', async () => {
    canonical.mockResolvedValue({
      price: 4.37,
      uniqueIdentifier: 'u-reverse',
      date: '2026-12-17',
      source: 'tcgcsv',
    });

    await expect(resolveVaultQuote(lot({ variant: 'reverseHolofoil' }), NOW)).resolves.toEqual({
      unitCents: 437,
      source: 'tcgcsv',
      asOf: '2026-12-17',
    });
    expect(canonical).toHaveBeenCalledWith('swsh7-95', { variantKey: 'reverseHolofoil', now: NOW });
  });

  it('marks a slab at the slab price and never at the raw price', async () => {
    const slab = lot({
      grade: { company: 'PSA', grade: '10', certNumber: null },
      card: { marketPrice: 55 },
    });
    cardQuote.mockResolvedValue(resolved(323783, 'pricecharting', '2026-12-18'));

    await expect(resolveVaultQuote(slab, NOW)).resolves.toEqual({
      unitCents: 323783,
      source: 'pricecharting',
      asOf: '2026-12-18',
    });
    expect(cardQuote.mock.calls[0][0]).toMatchObject({
      game: 'pokemon',
      cardId: 'swsh7-95',
      purpose: 'market_mark',
      grader: 'PSA',
      grade: '10',
    });

    // No slab figure: the lot has no quote. The raw series and the raw snapshot are not asked.
    cardQuote.mockResolvedValue(unknown);
    await expect(resolveVaultQuote(slab, NOW)).resolves.toBeNull();
    expect(canonical).not.toHaveBeenCalled();
  });

  it('does not mark a played copy at the Near Mint price', async () => {
    const played = lot({ condition: 'lightly-played', card: { marketPrice: 55 } });
    cardQuote.mockResolvedValue(unknown);

    await expect(resolveVaultQuote(played, NOW)).resolves.toBeNull();
    expect(cardQuote.mock.calls[0][0]).toMatchObject({ condition: 'lightly_played' });
    expect(canonical).not.toHaveBeenCalled();
  });

  it('reads the legacy condition names as an ungraded Near Mint copy', async () => {
    canonical.mockResolvedValue({
      price: 12,
      uniqueIdentifier: 'u',
      date: '2026-12-17',
      source: '',
    });
    for (const condition of ['raw', 'near-mint', 'NM']) {
      await expect(resolveVaultQuote(lot({ condition }), NOW)).resolves.toEqual({
        unitCents: 1200,
        source: 'canonical',
        asOf: '2026-12-17',
      });
    }
    expect(cardQuote).not.toHaveBeenCalled();
  });

  it('prices a One Piece lot as One Piece, then falls back to the saved snapshot', async () => {
    const luffy = lot({
      game: 'onepiece',
      cardId: 'OP05-119',
      cardName: 'Monkey.D.Luffy',
      card: { marketPrice: 61.5 },
    });
    cardQuote.mockResolvedValue(resolved(7025, 'optcg', '2026-12-16'));
    await expect(resolveVaultQuote(luffy, NOW)).resolves.toEqual({
      unitCents: 7025,
      source: 'optcg',
      asOf: '2026-12-16',
    });
    expect(cardQuote.mock.calls[0][0]).toMatchObject({ game: 'onepiece', cardId: 'OP05-119' });
    expect(canonical).not.toHaveBeenCalled();

    cardQuote.mockRejectedValue(new Error('no such table'));
    await expect(resolveVaultQuote(luffy, NOW)).resolves.toEqual({
      unitCents: 6150,
      source: 'snapshot',
      asOf: null,
    });
  });

  it('has no quote when nothing prices the lot: not zero', async () => {
    await expect(resolveVaultQuote(lot(), NOW)).resolves.toBeNull();
    canonical.mockResolvedValue({
      price: 0,
      uniqueIdentifier: 'u',
      date: '2026-12-17',
      source: 'x',
    });
    await expect(resolveVaultQuote(lot({ card: { marketPrice: 0 } }), NOW)).resolves.toBeNull();
    canonical.mockRejectedValue(new Error('no such table'));
    await expect(resolveVaultQuote(lot(), NOW)).resolves.toBeNull();
  });
});
