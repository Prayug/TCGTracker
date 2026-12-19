import { useCallback, useEffect, useMemo, useState } from 'react';
import type { pricing } from '@tcgtracker/shared';
import { fetchCardQuotes, type BatchQuoteItem } from '../card-research/quote';
import { getCardQuote } from '../../utils/cardPrice';
import { receiptRestLine } from '../../components/exchange/receiptText';
import type { Want, WantQuote } from './wantModel';

const BATCH = 100;

export interface WantPrice {
  quote: WantQuote;
  receipt: pricing.QuoteReceipt | null;
  /** 'live': the shared quote endpoint answered; 'record': the card record saved with the want. */
  source: 'live' | 'record';
}

export type WantQuoteStatus = 'idle' | 'loading' | 'ready' | 'failed';

function shortDay(day: string | null | undefined): string | null {
  if (!day) return null;
  const d = new Date(day.length === 10 ? `${day}T12:00:00Z` : day);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function fromBatch(item: BatchQuoteItem | undefined): WantPrice | null {
  if (!item || !item.found || !item.quote) return null;
  const price = item.quote.price;
  const cents = typeof price === 'number' && price > 0 ? Math.round(price * 100) : null;
  const receipt = item.receipt ?? null;
  const day = shortDay(item.quote.observedDay);
  const line = item.quote.line as { finish?: string | null; date?: string | null } | undefined;
  const lineText = line ? [line.finish, line.date].filter(Boolean).join(' · ') : '';
  return {
    quote: {
      cents,
      currency: 'USD',
      basis: receipt
        ? receiptRestLine(receipt, { amount: false, short: true })
        : lineText || (day ? `Observed ${day}` : null),
      observedDay: item.quote.observedDay,
    },
    receipt,
    source: 'live',
  };
}

/** The card record saved with the want, read for its own finish. Labelled as such. */
export function recordPrice(want: Want): WantPrice {
  const q = getCardQuote(want.item.card, want.finish);
  const updated = (want.item.card as { tcgplayer?: { updatedAt?: string } }).tcgplayer?.updatedAt;
  const day = shortDay(updated?.replace(/\//g, '-'));
  return {
    quote: {
      cents: q.cents,
      currency: 'USD',
      basis: day ? `Card record, ${day}` : 'Card record',
      observedDay: null,
    },
    receipt: q.receipt,
    source: 'record',
  };
}

const keyOf = (w: Want) => `${w.game}|${w.cardId}|${w.finish ?? ''}`;

/**
 * Today's price for each open want from the shared quote contract, one
 * request per 100 prints. Until it answers, or when it fails, a want shows
 * the card record saved with it, labelled as the card record (never $0).
 */
export function useWantQuotes(wants: Want[]) {
  const open = useMemo(() => wants.filter((w) => !w.acquired), [wants]);
  const signature = useMemo(
    () =>
      Array.from(new Set(open.map(keyOf)))
        .sort()
        .join('\n'),
    [open]
  );
  const [live, setLive] = useState<Map<string, WantPrice | null>>(new Map());
  const [status, setStatus] = useState<WantQuoteStatus>('idle');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const keys = signature ? signature.split('\n') : [];
    if (keys.length === 0) {
      setStatus('idle');
      return;
    }
    const controller = new AbortController();
    setStatus('loading');
    const requests = keys.map((k) => {
      const [game, cardId, finish] = k.split('|');
      return { key: k, game: game as Want['game'], cardId, finish: finish || null };
    });
    const parts: (typeof requests)[] = [];
    for (let i = 0; i < requests.length; i += BATCH) parts.push(requests.slice(i, i + BATCH));
    Promise.all(
      parts.map((part) =>
        fetchCardQuotes(
          part.map((r) => ({ cardId: r.cardId, game: r.game, finish: r.finish })),
          { signal: controller.signal, detail: true }
        ).then((items) => part.map((r, i) => [r.key, fromBatch(items[i])] as const))
      )
    )
      .then((results) => {
        if (controller.signal.aborted) return;
        setLive(new Map(results.flat()));
        setStatus('ready');
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus('failed');
      });
    return () => controller.abort();
  }, [signature, attempt]);

  const priceFor = useCallback(
    (want: Want): WantPrice | null => {
      if (want.acquired) return null;
      const hit = live.get(keyOf(want));
      return hit ?? recordPrice(want);
    },
    [live]
  );
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const liveCount = open.filter((w) => live.get(keyOf(w))).length;
  return { priceFor, status, retry, liveCount, openCount: open.length };
}
