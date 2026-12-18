import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../vaultSyncService', () => ({ syncVaultToServer: vi.fn() }));

import { setTrackerService } from '../setTrackerService';
import { cacheService } from '../cacheService';
import {
  FROZEN_EVOLVING_SKIES,
  frozenEvolvingSkiesCards,
  frozenEvolvingSkiesPayload,
} from '../../features/sets/__tests__/evolvingSkiesFrozen';
import { MASTER_SCOPE, NUMBERED_SCOPE, customScope } from '../../features/sets/scope/setScope';

const set = {
  id: 'swsh7',
  name: 'Evolving Skies',
  releaseDate: '2021/08/27',
  total: 237,
};

function mockSetCards(data: unknown[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ set, data }) }))
  );
}

function seedVault(rows: { id: string; number: string; preferredVariant?: string }[]) {
  localStorage.setItem(
    'tcg_vault_cards_pokemon',
    JSON.stringify(
      rows.map((r, i) => ({
        id: `v${i}`,
        card: {
          id: r.id,
          name: `Frozen card ${r.number}`,
          number: r.number,
          images: { small: '', large: '' },
          set,
          preferredVariant: r.preferredVariant,
        },
        purchaseDate: '2026-03-02',
        quantity: 1,
        condition: 'raw',
        purchasePrice: 0,
        costKnown: false,
        game: 'pokemon',
      }))
    )
  );
}

describe('Evolving Skies reconciliation (frozen figures)', () => {
  beforeEach(() => {
    localStorage.clear();
    cacheService.clear();
    mockSetCards(frozenEvolvingSkiesPayload());
  });

  it('the $43.99 gap was the master-set value shown beside the numbered-checklist cost', async () => {
    const { summary } = await setTrackerService.getSetSummary('swsh7');
    expect(summary.ownedCount).toBe(0);
    expect(summary.totalCards).toBe(FROZEN_EVOLVING_SKIES.cardCount);
    expect(Math.round(summary.masterSetValue * 100)).toBe(FROZEN_EVOLVING_SKIES.masterCents);
    expect(Math.round(summary.checklistValue * 100)).toBe(FROZEN_EVOLVING_SKIES.primaryCents);
    expect(Math.round((summary.masterSetValue - summary.checklistValue) * 100)).toBe(4399);
  });

  it('with nothing owned and every slot priced, cost to complete equals the value shown', async () => {
    const cases = [
      { scope: NUMBERED_SCOPE, cents: FROZEN_EVOLVING_SKIES.primaryCents, slots: 237 },
      { scope: MASTER_SCOPE, cents: FROZEN_EVOLVING_SKIES.masterCents, slots: 369 },
      {
        scope: customScope(['reverse'], null),
        cents: FROZEN_EVOLVING_SKIES.reverseCents,
        slots: 132,
      },
    ];
    for (const { scope, cents, slots } of cases) {
      const { summary } = await setTrackerService.getSetSummary('swsh7', undefined, scope);
      expect(summary.scope.required).toBe(slots);
      expect(summary.scope.owned).toBe(0);
      expect(summary.scope.coveragePct).toBe(100);
      expect(summary.scope.valueCents).toBe(cents);
      expect(summary.scope.missingCostCents).toBe(cents);
      expect(Math.round(summary.costToComplete * 100)).toBe(Math.round(summary.setValue * 100));
    }
  });

  it('a reverse-only owner fills one master pocket and one numbered pocket', async () => {
    seedVault([{ id: 'swsh7-2', number: '2', preferredVariant: 'reverseHolofoil' }]);
    const master = (await setTrackerService.getSetSummary('swsh7', undefined, MASTER_SCOPE))
      .summary;
    expect(master.scope.owned).toBe(1);
    expect(master.scope.byRole.primary?.owned).toBe(0);
    expect(master.scope.byRole.reverse?.owned).toBe(1);
    expect(master.scope.ownedValueCents + master.scope.missingCostCents).toBe(
      FROZEN_EVOLVING_SKIES.masterCents
    );
    const numbered = (await setTrackerService.getSetSummary('swsh7')).summary;
    expect(numbered.scope.owned).toBe(1);
    expect(numbered.scope.missing).toBe(236);
  });

  it('reads a payload from an older API (no finish list) without inventing a gap', async () => {
    cacheService.clear();
    mockSetCards(
      frozenEvolvingSkiesCards().map((c) => ({
        ...c,
        hasPriceData: true,
        priceSource: 'market_sync',
        priceDate: '2026-12-17',
        images: { small: '', large: '' },
        set,
      }))
    );
    const { summary } = await setTrackerService.getSetSummary('swsh7', undefined, MASTER_SCOPE);
    expect(summary.scope.required).toBe(369);
    expect(summary.scope.missingCostCents).toBe(summary.scope.valueCents);
    expect(summary.scope.valueCents).toBe(FROZEN_EVOLVING_SKIES.masterCents);
  });
});
