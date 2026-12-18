import axios from 'axios';
import type {
  VaultExport,
  VaultGame,
  VaultLotListResponse,
  VaultMutationBatchRequest,
  VaultMutationBatchResponse,
  VaultRecoveryResponse,
  VaultStateResponse,
  VaultStats,
  VaultStatsResponse,
} from '@tcgtracker/shared';
import { buildApiUrl } from '../config/env';
import { VaultCard } from '../types/pokemon';
import { authService } from './authService';

import '../config/apiClient';

interface PortfolioRow {
  id: number;
  card_id: string;
  card_name: string;
  card_data?: string | null;
  client_vault_id?: string | null;
  quantity: number;
  purchase_price?: number;
  purchase_date?: string;
  condition?: string;
  notes?: string;
}

/** A lot, or one sale out of a lot, as the legacy `/lots` endpoint lists it. */
export interface PortfolioLot {
  /** Row id of an open lot. Sold rows carry a negative id that is a list key only. */
  id: number;
  /** The stable lot id. */
  lot_id: string;
  user_id: number;
  collection_id: number | null;
  card_id: string;
  card_name: string;
  quantity: number;
  /** Per-copy cost in dollars. `null` when it is not known. */
  cost_basis: number | null;
  acquired_at: string | null;
  sold_at: string | null;
  sale_price: number | null;
  /** `null` when the lot's cost is not known: the result is unknown, not zero. */
  realized_pnl: number | null;
  condition: string | null;
  notes: string | null;
}

/** Dollar figures from the legacy `/stats` endpoint. `null` means the figure cannot be stated. */
export interface PortfolioStatsSummary {
  totalCards: number;
  totalValue: number | null;
  totalInvestment: number;
  profitLoss: number | null;
  profitLossPercentage: number | null;
  realizedPnl: number | null;
  unrealizedPnl: number | null;
  /** The same figures in integer cents, with what is known and unknown counted apart. */
  vault?: VaultStats;
}

function rowToVaultCard(row: PortfolioRow): VaultCard | null {
  if (row.card_data) {
    try {
      return JSON.parse(row.card_data) as VaultCard;
    } catch {
      /* fall through */
    }
  }
  return null;
}

export async function fetchRemoteVault(): Promise<VaultCard[]> {
  const response = await axios.get<{ success: boolean; data: { collection: PortfolioRow[] } }>(
    buildApiUrl('/api/portfolio')
  );
  const rows = response.data?.data?.collection ?? [];
  return rows.map(rowToVaultCard).filter((c): c is VaultCard => c !== null);
}

export async function pushVaultToRemote(cards: VaultCard[]): Promise<number> {
  const response = await axios.post<{ success: boolean; data: { synced: number } }>(
    buildApiUrl('/api/portfolio/sync'),
    { cards }
  );
  return response.data?.data?.synced ?? cards.length;
}

export async function fetchLots(openOnly = false): Promise<PortfolioLot[]> {
  const q = openOnly ? '?openOnly=true' : '';
  const response = await axios.get<{ success: boolean; data: { lots: PortfolioLot[] } }>(
    buildApiUrl(`/api/portfolio/lots${q}`)
  );
  return response.data?.data?.lots ?? [];
}

export async function closeLot(
  lotId: number,
  salePrice: number,
  soldAt?: string
): Promise<PortfolioLot> {
  const response = await axios.post<{ success: boolean; data: { lot: PortfolioLot } }>(
    buildApiUrl(`/api/portfolio/lots/${lotId}/close`),
    { salePrice, soldAt }
  );
  return response.data.data.lot;
}

export async function fetchPortfolioStats(): Promise<PortfolioStatsSummary | null> {
  const response = await axios.get<{ success: boolean; data: { stats: PortfolioStatsSummary } }>(
    buildApiUrl('/api/portfolio/stats')
  );
  return response.data?.data?.stats ?? null;
}

export function isAuthenticatedForSync(): boolean {
  return authService.getUser() !== null;
}

/* -------------------------------------------------------------------------- */
/* Vault sync contract (see packages/shared/src/vault)                          */
/* -------------------------------------------------------------------------- */

interface Envelope<T> {
  success: boolean;
  data: T;
}

export interface VaultLotQuery {
  game?: VaultGame;
  /** Only lots changed after this account version, tombstones included. */
  since?: number;
  includeDeleted?: boolean;
  limit?: number;
  cursor?: string;
}

/** Account version, epoch and per-game counts. Cheap; use it to decide whether to pull. */
export async function fetchVaultState(): Promise<VaultStateResponse> {
  const response = await axios.get<Envelope<VaultStateResponse>>(
    buildApiUrl('/api/portfolio/vault/state')
  );
  return response.data.data;
}

/** One page of lots. Follow `nextCursor` until it is null before adopting `version`. */
export async function fetchVaultLots(query: VaultLotQuery = {}): Promise<VaultLotListResponse> {
  const response = await axios.get<Envelope<VaultLotListResponse>>(
    buildApiUrl('/api/portfolio/vault/lots'),
    { params: query }
  );
  return response.data.data;
}

/**
 * Deliver mutations in outbox order. A 200 carries one result per mutation
 * (applied, conflict or rejected); a 400 means the batch itself is malformed
 * and a 503 means nothing was saved and the same batch should be sent again.
 */
export async function sendVaultMutations(
  request: VaultMutationBatchRequest
): Promise<VaultMutationBatchResponse> {
  const response = await axios.post<Envelope<VaultMutationBatchResponse>>(
    buildApiUrl('/api/portfolio/vault/mutations'),
    request
  );
  return response.data.data;
}

export async function fetchVaultStats(game?: VaultGame): Promise<VaultStatsResponse> {
  const response = await axios.get<Envelope<VaultStatsResponse>>(
    buildApiUrl('/api/portfolio/vault/stats'),
    { params: game ? { game } : {} }
  );
  return response.data.data;
}

/** Legacy records the server could not read into lots, kept verbatim. */
export async function fetchVaultRecovery(): Promise<VaultRecoveryResponse> {
  const response = await axios.get<Envelope<VaultRecoveryResponse>>(
    buildApiUrl('/api/portfolio/vault/recovery')
  );
  return response.data.data;
}

/** Everything the account holds, deleted lots and unreadable records included. */
export async function fetchVaultExport(): Promise<VaultExport> {
  const response = await axios.get<Envelope<VaultExport>>(
    buildApiUrl('/api/portfolio/vault/export')
  );
  return response.data.data;
}
