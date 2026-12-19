/**
 * The client's cost rules and the shared vault contract must read the same
 * legacy record the same way, or a cost would change state on its way through
 * the server.
 */
import { describe, expect, it } from 'vitest';
import {
  costFromLegacy,
  costToLegacy,
  decodeLegacyVaultEntry,
  summarizeVaultLots,
  createVaultLot,
} from '@tcgtracker/shared';
import type { CostState, VaultLot } from '@tcgtracker/shared';
import type { VaultCard } from '../../types/pokemon';
import { summarizePortfolio } from '../portfolio';
import { costStatus, type CostStatus } from '../vaultCost';

const CLIENT_NAME: Record<CostState, CostStatus> = {
  known: 'recorded',
  unknown: 'unknown',
  legacy_unverified: 'unverified',
};

function holding(id: string, purchasePrice: number, costKnown?: boolean): VaultCard {
  return {
    id,
    purchasePrice,
    ...(costKnown === undefined ? {} : { costKnown }),
    purchaseDate: '2026-11-02',
    quantity: 1,
    condition: 'raw',
    card: {
      id: `card-${id}`,
      name: id,
      images: { small: '', large: '' },
      set: { id: 's1', name: 'Set One', releaseDate: '2021/01/01', total: 100 },
      marketPrice: 60,
    } as VaultCard['card'],
  };
}

describe('cost state parity between the client and the vault contract', () => {
  it('reads every combination of price and flag the same way', () => {
    for (const price of [0, 0.01, 40, 1240.1]) {
      for (const flag of [undefined, true, false]) {
        const vc = holding('x', price, flag);
        const shared = costFromLegacy({ purchasePrice: vc.purchasePrice, costKnown: vc.costKnown });
        expect([price, flag, CLIENT_NAME[shared.state]]).toEqual([price, flag, costStatus(vc)]);
      }
    }
  });

  it('keeps the state when a cost goes to the server and comes back', () => {
    for (const vc of [
      holding('paid', 40, true),
      holding('gift', 0, true),
      holding('blank', 0, false),
      holding('old', 25),
    ]) {
      const there = costFromLegacy({ purchasePrice: vc.purchasePrice, costKnown: vc.costKnown });
      const back = { ...vc, ...costToLegacy(there) };
      if (!('costKnown' in costToLegacy(there))) delete back.costKnown;
      expect([vc.id, costStatus(back), back.purchasePrice]).toEqual([
        vc.id,
        costStatus(vc),
        vc.purchasePrice,
      ]);
    }
  });

  it('states the same figures for a $40 purchase, a $0 gift and an unknown, all marked at $60', () => {
    const cards = [holding('paid', 40, true), holding('gift', 0, true), holding('blank', 0, false)];

    const client = summarizePortfolio(cards);
    expect(client.marketValue).toBe(180);
    expect(client.knownCostMarket).toBe(120);
    expect(client.knownCost).toBe(40);
    expect(client.unrealized).toBe(80);
    expect(client.costKnownCount).toBe(2);

    const lots: VaultLot[] = cards.map((vc) => {
      const decoded = decodeLegacyVaultEntry(vc);
      if (!decoded.ok) throw new Error(decoded.reason);
      return createVaultLot(decoded.lot, { version: 1, now: '2026-12-18T09:00:00.000Z' });
    });
    const server = summarizeVaultLots(lots, () => ({
      unitCents: 6000,
      source: 'test',
      asOf: null,
    }));
    expect(server.marketValueCents).toBe(client.marketValue * 100);
    expect(server.comparableMarketValueCents).toBe(client.knownCostMarket * 100);
    expect(server.comparableBasisCents).toBe(client.knownCost * 100);
    expect(server.unrealizedCents).toBe((client.unrealized as number) * 100);
    expect(server.comparableCopies).toBe(client.costKnownCount);
  });
});
