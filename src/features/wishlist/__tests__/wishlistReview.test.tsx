import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { z } from 'zod';

/**
 * Adversarial checks on the wishlist promises: a hostile hand-off link, a
 * zero price from another surface, a want written by another surface that the
 * server would refuse, a print switch in the target hook, and the acquired
 * flow through the real vault dialog (one lot, matching wants only, nothing
 * resolved before the collector confirms).
 */

vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../../services/watchlistSyncService', () => ({
  syncLocalListsToServer: vi.fn(async () => undefined),
  syncListTypeWipe: vi.fn(async () => undefined),
}));
const addToVault = vi.fn();
vi.mock('../../../services/vaultService', () => ({
  vaultService: {
    addToVault: (...args: unknown[]) => addToVault(...args),
    updateVaultCard: vi.fn(),
  },
}));
vi.mock('../../vault/sync', () => ({ VaultLocalError: class extends Error {} }));
vi.mock('../../../components/common/OnboardingChecklist', () => ({
  markOnboardingStep: vi.fn(),
}));
vi.mock('../../card-research/quote', () => ({
  fetchCardQuotes: vi.fn(async (items: Array<{ cardId: string; finish?: string | null }>) =>
    items.map((i) => ({
      cardId: i.cardId,
      found: true,
      quote: {
        price: i.finish === 'holofoil' ? 12.5 : null,
        finish: i.finish ?? 'normal',
        finishDefaulted: !i.finish,
        kind: null,
        feed: null,
        freshness: null,
        observedDay: '2026-12-18',
        line: { finish: 'Holofoil', date: 'Dec 18, 2026' },
        traceRef: 't',
      },
    }))
  ),
}));
vi.mock('../../../contexts/GameContext', () => ({
  useGame: () => ({ game: 'pokemon', isPokemon: true, setGame: vi.fn() }),
}));
const toast = vi.fn();
vi.mock('../../../components/common/Toast', () => ({ useToast: () => ({ showToast: toast }) }));
vi.mock('../../../services/priceHistoryApi', () => ({
  PriceHistoryApi: { getPokemonCardPriceHistory: vi.fn(async () => []) },
}));
vi.mock('../../alerts', () => ({ createCardAlert: vi.fn() }));
vi.mock('../../../services/authService', () => ({
  authService: { getUser: () => null, getToken: () => null },
}));

import { cardWishlistService, toSyncItem } from '../../../services/cardWishlistService';
import type { WishlistItem } from '../../../services/cardWishlistService';
import { parseHandoff } from '../handoff';
import {
  buildWantRow,
  formatMinor,
  sortWantRows,
  summarizeWants,
  toWant,
  type WantQuote,
} from '../wantModel';
import { useWantTarget } from '../wants';
import { WishlistView } from '../components/WishlistView';

const card = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    id,
    name: `Card ${id}`,
    number: '1',
    set: { id: 's', name: 'Set' },
    ...extra,
  }) as WishlistItem['card'];

const stored = (id: string, extra: Partial<WishlistItem> = {}): WishlistItem => ({
  id,
  card: card('sv1-1'),
  addedAt: '2026-12-01T00:00:00.000Z',
  priority: 'medium',
  game: 'pokemon',
  ...extra,
});

const usd = (cents: number | null): WantQuote => ({
  cents,
  currency: 'USD',
  basis: 'Market',
  observedDay: '2026-12-18',
});

beforeEach(() => {
  localStorage.clear();
  addToVault.mockReset();
  toast.mockClear();
});

describe('a hand-off link cannot plant a want the server refuses', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])(
    'from=%s reads as an import with a string kind',
    (from) => {
      const h = parseHandoff(new URLSearchParams(`from=${from}&print=sv1-1|holofoil`));
      expect(h?.origin.kind).toBe('import');
    }
  );
});

describe('a zero or broken price from any caller is unknown, never at target', () => {
  const want = toWant(stored('w1', { targetCents: 500, targetCurrency: 'USD' }));
  it.each([0, -100, Number.NaN, 12.5])('cents %s', (cents) => {
    const row = buildWantRow(want, usd(cents));
    expect(row.status).toBe('no-price');
    expect(row.gapCents).toBeNull();
    const s = summarizeWants([row]);
    expect(s).toMatchObject({ priced: 0, unpriced: 1, atTarget: 0, knownCostCents: 0 });
  });

  it('sorts last by price, behind a real price', () => {
    const priced = buildWantRow(toWant(stored('w2', { card: card('sv1-2') })), usd(100));
    const zero = buildWantRow(want, usd(0));
    expect(sortWantRows([zero, priced], 'price').map((r) => r.want.id)).toEqual(['w2', 'w1']);
  });

  it('a yen gap reads in yen with its sign in front', () => {
    expect(formatMinor(-500, 'JPY')).toBe('-¥500');
    expect(formatMinor(1200, 'JPY')).toBe('¥1,200');
  });
});

// Mirror of the limits in backend/src/routes/watchlists.ts (syncSchema): one
// item outside them makes the server refuse the whole sync.
const serverItem = z.object({
  id: z.string(),
  cardId: z.string(),
  cardName: z.string(),
  game: z.string().optional(),
  listType: z.literal('wishlist'),
  priority: z.string().optional(),
  targetPrice: z.number().optional(),
  notes: z.string().optional(),
  card: z.record(z.unknown()).optional(),
  addedAt: z.string().optional(),
  finish: z.string().max(80).nullable().optional(),
  condition: z.enum(['NM', 'LP', 'MP', 'HP', 'DMG']).nullable().optional(),
  targetCents: z.number().int().positive().nullable().optional(),
  targetCurrency: z.enum(['USD', 'JPY']).optional(),
  priceWhenAdded: z
    .object({
      cents: z.number().int().positive(),
      currency: z.enum(['USD', 'JPY']),
      asOf: z.string().max(40),
      basis: z.enum(['quote', 'card-record']),
    })
    .nullable()
    .optional(),
  origin: z
    .object({
      kind: z.string().max(20),
      id: z.string().max(200).optional(),
      label: z.string().max(200).optional(),
    })
    .nullable()
    .optional(),
  alert: z
    .object({
      id: z.string().max(100),
      kind: z.string().max(40),
      thresholdCents: z.number().int().nullable(),
      createdAt: z.string().max(40),
    })
    .nullable()
    .optional(),
  acquired: z
    .object({
      at: z.string().max(40),
      via: z.enum(['vault', 'show', 'manual']),
      lotId: z.string().max(200).nullable().optional(),
    })
    .nullable()
    .optional(),
});

describe('a want written by another surface still syncs', () => {
  it('clips or drops what the server would refuse, keeping every readable field', () => {
    const odd = stored('w-odd', {
      card: card('sv1-9', { name: undefined }),
      targetCents: 0,
      targetPrice: Number.NaN,
      priceWhenAdded: { cents: 1234.5, currency: 'USD', asOf: '2026-12-01', basis: 'quote' },
      origin: { kind: 'binder', id: '7', label: 'x'.repeat(260) },
      condition: 'mint' as never,
      finish: 'holofoil',
      acquired: { at: undefined as never, via: 'vault', lotId: 'lot-1' },
    });
    const out = toSyncItem(odd);
    expect(serverItem.safeParse(JSON.parse(JSON.stringify(out))).success).toBe(true);
    expect(out).toMatchObject({
      cardName: 'sv1-9',
      finish: 'holofoil',
      targetCents: null,
      priceWhenAdded: null,
      condition: null,
      origin: { kind: 'binder', id: '7' },
      acquired: { via: 'vault', lotId: 'lot-1', at: '2026-12-01T00:00:00.000Z' },
    });
    expect((out.origin as { label: string }).label).toHaveLength(200);
  });

  it('a well-formed want goes out exactly as stored', () => {
    const good = stored('w-good', {
      finish: 'reverseHolofoil',
      condition: 'NM',
      targetCents: 250,
      targetCurrency: 'USD',
      targetPrice: 2.5,
      priceWhenAdded: { cents: 300, currency: 'USD', asOf: '2026-12-01', basis: 'quote' },
      origin: { kind: 'set', id: 'sv1', label: 'Set checklist: Scarlet & Violet' },
      alert: { id: '9', kind: 'below', thresholdCents: 250, createdAt: '2026-12-02' },
      acquired: null,
    });
    const out = toSyncItem(good);
    expect(serverItem.safeParse(out).success).toBe(true);
    expect(out).toMatchObject({
      finish: 'reverseHolofoil',
      condition: 'NM',
      targetCents: 250,
      targetCurrency: 'USD',
      targetPrice: 2.5,
      priceWhenAdded: good.priceWhenAdded,
      origin: good.origin,
      alert: good.alert,
      acquired: null,
    });
  });
});

describe('a price when added that was unknown stays unknown', () => {
  const priced = card('sv1-1', { tcgplayer: { prices: { holofoil: { market: 31.5 } } } });

  it('a want that recorded no price does not borrow the card record; a legacy entry still does', () => {
    const recordedNone = stored('w-none', {
      card: priced,
      finish: 'holofoil',
      priceWhenAdded: null,
    });
    expect(toWant(recordedNone, 3150).priceWhenAdded).toBeNull();
    const legacy = stored('w-old', { card: priced });
    expect(toWant(legacy, 3150).priceWhenAdded).toMatchObject({
      cents: 3150,
      basis: 'card-record',
    });
  });

  it('server hydration keeps a recorded null instead of turning it into a legacy entry', async () => {
    const { listWants } = await import('../wants');
    cardWishlistService.replaceWishlistFromRemote([
      {
        id: 'w-none',
        cardId: 'sv1-1',
        cardName: 'Card sv1-1',
        game: 'pokemon',
        listType: 'wishlist',
        priority: 'medium',
        addedAt: '2026-12-01T00:00:00.000Z',
        card: priced,
        finish: 'holofoil',
        priceWhenAdded: null,
      },
      {
        id: 'w-old',
        cardId: 'sv1-1',
        cardName: 'Card sv1-1',
        game: 'pokemon',
        listType: 'wishlist',
        priority: 'medium',
        addedAt: '2026-09-01T00:00:00.000Z',
        targetPrice: 30,
        card: priced,
      },
    ]);
    const wants = listWants('pokemon');
    expect(wants.find((w) => w.id === 'w-none')?.priceWhenAdded).toBeNull();
    expect(wants.find((w) => w.id === 'w-old')).toMatchObject({
      target: { cents: 3000, currency: 'USD' },
      priceWhenAdded: { cents: 3150, basis: 'card-record' },
    });
  });
});

describe('useWantTarget follows a print switch without a stale frame', () => {
  it('the first render after the switch already reads the new print', () => {
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify([
        stored('w-holo', { finish: 'holofoil', targetCents: 900, targetCurrency: 'USD' }),
        stored('w-rev', { finish: 'reverseHolofoil', targetCents: 150, targetCurrency: 'USD' }),
      ])
    );
    const seen: Array<string | null> = [];
    const { rerender } = renderHook(
      ({ finish }: { finish: string }) => {
        const t = useWantTarget({ cardId: 'sv1-1', game: 'pokemon', finish });
        seen.push(t?.wantId ?? null);
        return t;
      },
      { initialProps: { finish: 'holofoil' } }
    );
    seen.length = 0;
    rerender({ finish: 'reverseHolofoil' });
    expect(seen[0]).toBe('w-rev');
    expect(seen.every((id) => id === 'w-rev')).toBe(true);
    // A want for a finish not wanted at all has no target, not a neighbour's.
    seen.length = 0;
    rerender({ finish: 'normal' });
    expect(seen).not.toContain('w-holo');
    expect(seen[0]).toBeNull();
  });
});

describe('the acquired flow through the real vault dialog', () => {
  beforeEach(() => {
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify([
        stored('w-holo', { finish: 'holofoil', targetCents: 1500, targetCurrency: 'USD' }),
        stored('w-any', {}),
        stored('w-rev', { finish: 'reverseHolofoil' }),
        stored('w-other', { card: card('sv1-2'), finish: 'holofoil' }),
      ])
    );
    addToVault.mockImplementation(() => ({ id: 'lot-1' }));
  });

  async function buyHolo() {
    render(
      <MemoryRouter>
        <WishlistView />
      </MemoryRouter>
    );
    const row = (await screen.findAllByText('Card sv1-1'))
      .map((el) => el.closest('[data-want-id]'))
      .find((el) => el?.getAttribute('data-want-id') === 'w-holo') as HTMLElement;
    expect(row).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: /bought it/i }));
    const dialog = await screen.findByRole('dialog');
    return dialog;
  }

  it('saves exactly one lot of the exact finish, then offers only the matching wants', async () => {
    const dialog = await buyHolo();
    // Nothing is written or resolved before the collector saves the purchase.
    expect(addToVault).not.toHaveBeenCalled();
    expect(cardWishlistService.getItems('pokemon').some((i) => i.acquired)).toBe(false);

    const save = within(dialog)
      .getAllByRole('button')
      .find((b) => /add to vault|save/i.test(b.textContent ?? '')) as HTMLElement;
    fireEvent.click(save);
    expect(addToVault).toHaveBeenCalledTimes(1);
    const [boughtCard, , quantity, , , game, finish] = addToVault.mock.calls[0];
    expect((boughtCard as { id: string }).id).toBe('sv1-1');
    expect(quantity).toBe(1);
    expect(game).toBe('pokemon');
    expect(finish).toBe('holofoil');

    const resolveDialog = await screen.findByRole('dialog', {
      name: /take the bought print off your wishlist/i,
    });
    const boxes = within(resolveDialog).getAllByRole('checkbox');
    // The holofoil want and the any-finish want: never the reverse holo or another card.
    expect(boxes).toHaveLength(2);
    expect(cardWishlistService.getItems('pokemon').some((i) => i.acquired)).toBe(false);

    fireEvent.click(within(resolveDialog).getByRole('button', { name: /mark 2 wants acquired/i }));
    await waitFor(() =>
      expect(
        cardWishlistService
          .getItems('pokemon')
          .filter((i) => i.acquired)
          .map((i) => i.id)
          .sort()
      ).toEqual(['w-any', 'w-holo'])
    );
    const acquired = cardWishlistService.getItems('pokemon').find((i) => i.id === 'w-holo');
    // The want names the one vault lot that fulfilled it.
    expect(acquired?.acquired).toMatchObject({ via: 'vault', lotId: 'lot-1' });
    expect(addToVault).toHaveBeenCalledTimes(1);
  });

  it('keeping the wants on the list resolves nothing', async () => {
    const dialog = await buyHolo();
    const save = within(dialog)
      .getAllByRole('button')
      .find((b) => /add to vault|save/i.test(b.textContent ?? '')) as HTMLElement;
    fireEvent.click(save);
    const resolveDialog = await screen.findByRole('dialog', {
      name: /take the bought print off your wishlist/i,
    });
    await act(async () => {
      fireEvent.click(within(resolveDialog).getByRole('button', { name: /keep on the list/i }));
    });
    expect(cardWishlistService.getItems('pokemon').some((i) => i.acquired)).toBe(false);
    expect(addToVault).toHaveBeenCalledTimes(1);
  });

  it('a failed vault save offers no resolution at all', async () => {
    addToVault.mockImplementation(() => {
      throw new Error('disk full');
    });
    const dialog = await buyHolo();
    const save = within(dialog)
      .getAllByRole('button')
      .find((b) => /add to vault|save/i.test(b.textContent ?? '')) as HTMLElement;
    fireEvent.click(save);
    expect(
      screen.queryByRole('dialog', { name: /take the bought print off your wishlist/i })
    ).toBeNull();
    expect(cardWishlistService.getItems('pokemon').some((i) => i.acquired)).toBe(false);
  });
});

describe('a target in yen is entered on the page and never compared with a dollar price', () => {
  it('switching to yen clears the dollar amount, takes whole yen, and is never at target', async () => {
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify([
        stored('w-holo', {
          finish: 'holofoil',
          targetCents: 1500,
          targetCurrency: 'USD',
          targetPrice: 15,
        }),
      ])
    );
    render(
      <MemoryRouter>
        <WishlistView />
      </MemoryRouter>
    );
    const row = (await screen.findByText('Card sv1-1')).closest('[data-want-id]') as HTMLElement;
    await within(row).findByText(/at target/i);
    fireEvent.click(within(row).getByRole('button', { name: /open details for card sv1-1/i }));
    fireEvent.click(within(row).getByRole('button', { name: 'Yen' }));
    const after = cardWishlistService.getItems('pokemon')[0];
    expect(after).toMatchObject({ targetCents: null, targetCurrency: 'JPY' });
    expect(after.targetPrice).toBeUndefined();

    const input = within(row).getByRole('textbox', { name: /target price for card sv1-1/i });
    fireEvent.change(input, { target: { value: '9,000' } });
    fireEvent.blur(input);
    expect(cardWishlistService.getItems('pokemon')[0]).toMatchObject({
      targetCents: 9000,
      targetCurrency: 'JPY',
    });
    await within(row).findByText(/target is in yen; no yen price to compare/i);
    expect(within(row).queryByText(/^at target/i)).toBeNull();
  });

  it('a refused amount is announced, and nothing is saved', async () => {
    localStorage.setItem(
      'tcg_card_wishlist_pokemon',
      JSON.stringify([stored('w-holo', { finish: 'holofoil' })])
    );
    render(
      <MemoryRouter>
        <WishlistView />
      </MemoryRouter>
    );
    const row = (await screen.findByText('Card sv1-1')).closest('[data-want-id]') as HTMLElement;
    const input = within(row).getByRole('textbox', { name: /target price for card sv1-1/i });
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.blur(input);
    expect(await within(row).findByRole('alert')).toHaveTextContent(/above zero/i);
    expect(cardWishlistService.getItems('pokemon')[0].targetCents).toBeUndefined();
  });
});

describe('a bulk add reaches the server as one sync', () => {
  it('fifty adds in one go send one request holding all fifty; an edit mid-flight sends one more', async () => {
    const { syncLocalListsToServer } = await import('../../../services/watchlistSyncService');
    const push = vi.mocked(syncLocalListsToServer);
    let release: () => void = () => undefined;
    push.mockReset();
    push.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        })
    );
    push.mockImplementation(async () => undefined);
    for (let i = 1; i <= 50; i++) {
      cardWishlistService.add(card(`sv1-${i}`), { game: 'pokemon', finish: 'normal' });
    }
    await waitFor(() => expect(push).toHaveBeenCalledTimes(1));
    expect(push.mock.calls[0][0]).toHaveLength(50);

    // While that request is in flight, two edits: one more request, with both.
    const [first] = cardWishlistService.getItems('pokemon');
    cardWishlistService.update(first.id, { priority: 'high' }, 'pokemon');
    cardWishlistService.add(card('sv1-51'), { game: 'pokemon' });
    expect(push).toHaveBeenCalledTimes(1);
    release();
    await waitFor(() => expect(push).toHaveBeenCalledTimes(2));
    const second = push.mock.calls[1][0];
    expect(second).toHaveLength(51);
    expect(second.find((i) => i.id === first.id)?.priority).toBe('high');
    await new Promise((r) => setTimeout(r, 20));
    expect(push).toHaveBeenCalledTimes(2);
  });
});

describe('wishlist CSV export', () => {
  it('opens a hostile name or note as text in a spreadsheet, never as a formula', async () => {
    const { cardWishlistService: service } = await import('../../../services/cardWishlistService');
    localStorage.clear();
    service.add({ id: 'sv1-66', name: '=HYPERLINK("http://x","y")' } as never, {
      game: 'pokemon',
    });
    const [want] = service.getItems('pokemon');
    service.update(want.id, { notes: '+cmd|calc' } as never, 'pokemon');
    const line = service.exportCsv('pokemon').split('\n')[1];
    expect(line.startsWith(`"'=HYPERLINK(`)).toBe(true);
    expect(line).toContain(`"'+cmd|calc"`);
  });
});
