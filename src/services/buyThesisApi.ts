import { axios } from '../config/apiClient';
import { buildApiUrl } from '../config/env';
import type { BuyThesisAnalysis } from '../features/buy-thesis/types';

/** `finish` is a variant key ("holofoil"); omit it for the card's default finish. */
export async function fetchBuyThesis(
  cardId: string,
  options: { finish?: string | null; signal?: AbortSignal } = {}
): Promise<BuyThesisAnalysis> {
  const url = buildApiUrl(`/api/market-insights/buy-thesis/${encodeURIComponent(cardId)}`);
  const { data } = await axios.get<BuyThesisAnalysis>(url, {
    timeout: 30_000,
    params: options.finish ? { finish: options.finish } : undefined,
    signal: options.signal,
  });
  return data;
}
