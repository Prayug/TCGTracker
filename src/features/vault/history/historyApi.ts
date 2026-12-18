import type { VaultGame, VaultLot } from '@tcgtracker/shared';
import { axios } from '../../../config/apiClient';
import { buildApiUrl } from '../../../config/env';

/** Mirrors backend/src/services/portfolioHistory/engine.ts (integer cents). */
export interface HistoryFlows {
  depositsCents: number;
  unverifiedDepositsCents: number;
  unknownCostCopies: number;
  acquiredCopies: number;
  acquisitionsCents: number;
  soldCopies: number;
  exitsCents: number;
  proceedsCents: number;
  feesCents: number;
  realizedCents: number;
  unknownRealizedSales: number;
  movementCents: number;
  coverageCents: number;
}

export interface HistoryDay extends HistoryFlows {
  day: string;
  valueCents: number;
  heldCopies: number;
  markedCopies: number;
}

export type AttributionDimension = 'card' | 'set' | 'era' | 'language';

export interface AttributionRow extends HistoryFlows {
  key: string;
  label: string;
  startValueCents: number;
  endValueCents: number;
  heldCopies: number;
  markedCopies: number;
}

export interface PortfolioHistory {
  from: string;
  to: string;
  maxStaleDays: number;
  days: HistoryDay[];
  totals: HistoryFlows & { startValueCents: number; endValueCents: number };
  attribution: Record<AttributionDimension, AttributionRow[]>;
  firstMarkedDay: string | null;
  unmarkableCopies: number;
  undatedLots: number;
  deletedLots: number;
}

export interface PortfolioHistoryResponse {
  game: VaultGame;
  days: number;
  generatedAt: string;
  cached: boolean;
  seriesLimited: number;
  history: PortfolioHistory;
}

/** Only the fields the history needs leave the device; no notes, costs of other games or images. */
export function slimLot(lot: VaultLot) {
  const card = lot.card ?? null;
  const set =
    card && typeof card.set === 'object' && card.set ? (card.set as Record<string, unknown>) : null;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  return {
    lotId: lot.lotId,
    game: lot.game,
    cardId: lot.cardId,
    cardName: lot.cardName,
    variant: lot.variant,
    condition: lot.condition,
    quantity: lot.quantity,
    cost: lot.cost,
    acquiredAt: lot.acquiredAt,
    createdAt: lot.createdAt,
    deletedAt: lot.deletedAt,
    grade: lot.grade ? { company: lot.grade.company, grade: String(lot.grade.grade) } : null,
    card: card
      ? {
          language: str(card.language),
          set: set
            ? {
                id: str(set.id),
                name: str(set.name),
                series: str(set.series),
                releaseDate: str(set.releaseDate),
              }
            : undefined,
        }
      : null,
    sales: lot.sales.map((s) => ({
      quantity: s.quantity,
      unitPriceCents: s.unitPriceCents,
      feesCents: s.feesCents,
      soldAt: s.soldAt,
      realizedCents: s.realizedCents,
      voidedAt: s.voidedAt,
    })),
  };
}

type Envelope<T> = { success: boolean; data: T };

/** Signed in: the account's lots on the server. Signed out: this device's lots, sent for one answer. */
export async function fetchPortfolioHistory(args: {
  game: VaultGame;
  days: number;
  signedIn: boolean;
  lots: readonly VaultLot[];
  signal?: AbortSignal;
}): Promise<PortfolioHistoryResponse> {
  if (args.signedIn) {
    const res = await axios.get<Envelope<PortfolioHistoryResponse>>(
      buildApiUrl('/api/portfolio/vault/history'),
      { params: { game: args.game, days: args.days }, signal: args.signal }
    );
    return res.data.data;
  }
  const res = await axios.post<Envelope<PortfolioHistoryResponse>>(
    buildApiUrl('/api/portfolio/history/device'),
    {
      game: args.game,
      days: args.days,
      lots: args.lots.filter((l) => l.game === args.game && l.deletedAt === null).map(slimLot),
    },
    { signal: args.signal }
  );
  return res.data.data;
}
