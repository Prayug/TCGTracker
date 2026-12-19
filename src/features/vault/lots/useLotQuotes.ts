import { useCallback, useEffect, useMemo, useState } from 'react';
import type { VaultGame, VaultLot, VaultQuote } from '@tcgtracker/shared';
import { fetchCardQuotes } from '../../card-research/quote';
import { printKey } from './lotModel';
import { printQuoteRequests, quoteReader, readBatchQuote } from './serverQuotes';
import type { PrintQuoteRequest } from './serverQuotes';

/** The endpoint's limit per request. */
const BATCH = 100;
/** A mark older than this is asked for again on the next look. */
const FRESH_MS = 10 * 60_000;

/**
 * Answers shared by every vault surface in the tab (ledger, shelf, insurance
 * inventory), so they show the same mark for a print. Market prices are not
 * account data; the key holds the game, so games never mix.
 */
const answers = new Map<string, { quote: VaultQuote | null; at: number }>();

/** For tests. */
export function clearLotQuoteCache(): void {
  answers.clear();
}

export type LotQuoteStatus = 'idle' | 'loading' | 'ready' | 'failed';

export interface LotQuotes {
  /** The mark every figure uses for a lot; see `quoteReader`. */
  quoteFor: (lot: VaultLot) => VaultQuote | null;
  status: LotQuoteStatus;
  /** Whether this print's live quote has not been answered yet (loading or failed). */
  isWaiting: (key: string) => boolean;
  retry: () => void;
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** What the cache knows for these prints. */
function known(requests: readonly PrintQuoteRequest[]): Map<string, VaultQuote | null> {
  const out = new Map<string, VaultQuote | null>();
  for (const r of requests) {
    const entry = answers.get(r.key);
    if (entry) out.set(r.key, entry.quote);
  }
  return out;
}

/**
 * The prints to ask for, as one line each, so the list keeps its identity
 * while the vault changes in ways that do not touch it (a note, a cost).
 */
function encode(requests: PrintQuoteRequest[]): string {
  return requests.map((r) => JSON.stringify([r.key, r.game, r.cardId, r.finish])).join('\n');
}

function decode(signature: string): PrintQuoteRequest[] {
  if (signature === '') return [];
  return signature.split('\n').map((line) => {
    const [key, game, cardId, finish] = JSON.parse(line) as [
      string,
      VaultGame,
      string,
      string | null,
    ];
    return { key, game, cardId, finish };
  });
}

/**
 * Live marks for the given lots, asked for in as few requests as the endpoint
 * allows (one per 100 prints). A late answer for lots no longer shown is
 * dropped; a failure leaves those prints on the price saved with the card or
 * unquoted (never $0), with a retry. `enabled: false` (the labelled example
 * shelf) asks for nothing.
 */
export function useLotQuotes(
  lots: readonly VaultLot[],
  options: { enabled?: boolean } = {}
): LotQuotes {
  const enabled = options.enabled ?? true;
  const signature = useMemo(
    () => (enabled ? encode(printQuoteRequests(lots)) : ''),
    [lots, enabled]
  );
  const requests = useMemo(() => decode(signature), [signature]);
  const [live, setLive] = useState(() => known(requests));
  const [status, setStatus] = useState<LotQuoteStatus>('idle');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLive(known(requests));
    if (requests.length === 0) {
      setStatus('idle');
      return;
    }
    const now = Date.now();
    const missing = requests.filter((r) => {
      const entry = answers.get(r.key);
      return !entry || now - entry.at > FRESH_MS;
    });
    if (missing.length === 0) {
      setStatus('ready');
      return;
    }
    const controller = new AbortController();
    setStatus('loading');
    // One request at a time, so a large vault does not flood the server; each
    // answer shows as it lands, and a failure keeps the answers already in.
    (async () => {
      for (const part of chunks(missing, BATCH)) {
        const items = await fetchCardQuotes(
          part.map((r) => ({ cardId: r.cardId, game: r.game, finish: r.finish })),
          { signal: controller.signal }
        );
        const at = Date.now();
        part.forEach((r, i) => answers.set(r.key, { quote: readBatchQuote(r, items[i]), at }));
        if (controller.signal.aborted) return;
        setLive(known(requests));
      }
      setStatus('ready');
    })().catch(() => {
      if (!controller.signal.aborted) setStatus('failed');
    });
    return () => controller.abort();
  }, [requests, attempt]);

  const quoteFor = useMemo(() => quoteReader(live), [live]);
  const waiting = useMemo(
    () =>
      status === 'loading' || status === 'failed'
        ? new Set(requests.filter((r) => !live.has(r.key)).map((r) => r.key))
        : new Set<string>(),
    [requests, live, status]
  );
  const isWaiting = useCallback((key: string) => waiting.has(key), [waiting]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  return { quoteFor, status, isWaiting, retry };
}

/** Copies of open lots still waiting for a live quote and showing none meanwhile. */
export function waitingCopies(lots: readonly VaultLot[], quotes: LotQuotes): number {
  let n = 0;
  for (const lot of lots) {
    if (lot.deletedAt !== null || lot.quantity <= 0) continue;
    if (quotes.isWaiting(printKey(lot)) && quotes.quoteFor(lot) === null) n += lot.quantity;
  }
  return n;
}
