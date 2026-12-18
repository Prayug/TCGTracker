import { useCallback, useState } from 'react';
import type { Quote } from '../../../features/card-research/quote';
import {
  judge,
  money,
  parseMoney,
  seriesStats,
  shortDate,
  toCents,
  verdictCopy,
  windowSeries,
  type Condition,
  type Mark,
  type Obs,
  type SeriesStats,
  type Verdict,
  type VerdictCopy,
} from './counter';

/** What the collector has typed at the counter for one print. Text stays as typed. */
export interface Entry {
  ask: string;
  shipping: string;
  condition: Condition;
  paid: string;
  targetCents: number | null;
}

const BLANK: Entry = { ask: '', shipping: '', condition: 'NM', paid: '', targetCents: null };
const storeKey = (id: string) => `tcg.compose.b.entry.${id}`;

function readEntry(id: string | null): Entry {
  if (!id) return BLANK;
  try {
    const raw = window.sessionStorage.getItem(storeKey(id));
    return raw ? { ...BLANK, ...(JSON.parse(raw) as Partial<Entry>) } : BLANK;
  } catch {
    return BLANK;
  }
}

/**
 * The counter entry for a print, kept for the browser session so a price typed
 * on Home is still on the rule when the research page opens.
 */
export function useEntry(id: string | null): [Entry, (patch: Partial<Entry>) => void] {
  const [state, setState] = useState(() => ({ id, entry: readEntry(id) }));
  const entry = state.id === id ? state.entry : readEntry(id);
  if (state.id !== id) setState({ id, entry });
  const update = useCallback(
    (patch: Partial<Entry>) => {
      setState((prev) => {
        const next = { ...(prev.id === id ? prev.entry : readEntry(id)), ...patch };
        if (id) {
          try {
            window.sessionStorage.setItem(storeKey(id), JSON.stringify(next));
          } catch {
            /* storage unavailable: the entry still works for this view */
          }
        }
        return { id, entry: next };
      });
    },
    [id]
  );
  return [entry, update];
}

export interface Reading {
  window: Obs[];
  stats: SeriesStats | null;
  basisCents: number | null;
  basisDate: string | null;
  askCents: number | null;
  shippingCents: number | null;
  paidCents: number | null;
  askInvalid: boolean;
  shippingInvalid: boolean;
  paidInvalid: boolean;
  verdict: Verdict;
  copy: VerdictCopy;
  marks: Mark[];
}

/** Turn the observed series, the resolved basis and the typed entry into what the counter shows. */
export function buildReading(input: {
  series: Obs[];
  windowDays: number | null;
  quote: Quote;
  entry: Entry;
  vaultPaid?: { cents: number; date: string | null } | null;
  lowAskCents?: number | null;
  /** False while the print or its prices are still loading: no call is made on partial data. */
  settled?: boolean;
}): Reading {
  const { quote, entry } = input;
  const window = windowSeries(input.series, input.windowDays);
  const stats = seriesStats(window);
  const basisCents = toCents(quote.value);
  const askCents = parseMoney(entry.ask);
  const shippingCents = parseMoney(entry.shipping);
  const typedPaid = parseMoney(entry.paid);
  const paidCents = typedPaid ?? input.vaultPaid?.cents ?? null;
  const verdict = judge({
    askCents,
    shippingCents,
    basisCents,
    observedCents: window.map((o) => toCents(o.price) as number),
  });
  const copy =
    input.settled === false
      ? {
          headline: 'Reading the prices for this print',
          lines:
            verdict.totalCents != null
              ? [`${money(verdict.totalCents)} goes on the rule as soon as they arrive.`]
              : [],
        }
      : verdictCopy(verdict, {
          basisCents,
          basisDate: quote.asOf,
          low: stats?.low ?? null,
          high: stats?.high ?? null,
          condition: entry.condition,
          shippingCents,
        });

  const marks: Mark[] = [];
  if (basisCents != null) {
    marks.push({
      key: 'basis',
      label: 'Basis',
      cents: basisCents,
      tone: 'basis',
      detail: `Basis ${money(basisCents)}: ${[quote.kind.toLowerCase(), quote.source, quote.detail].filter(Boolean).join(', ')}${quote.asOf ? `, ${shortDate(quote.asOf, true)}` : ', undated'}.`,
    });
  }
  if (verdict.totalCents != null && askCents != null) {
    marks.push({
      key: 'ask',
      label: 'Seller',
      cents: verdict.totalCents,
      tone: 'ask',
      detail:
        (shippingCents ?? 0) > 0
          ? `Seller asks ${money(askCents)} plus ${money(shippingCents ?? 0)} shipping: ${money(verdict.totalCents)} in hand.`
          : `Seller asks ${money(askCents)}, no shipping entered.`,
    });
  }
  if (paidCents != null && paidCents > 0) {
    marks.push({
      key: 'paid',
      label: 'Paid',
      cents: paidCents,
      tone: 'paid',
      detail:
        typedPaid != null
          ? `You entered ${money(paidCents)} as what you paid. It is not saved to the vault from here.`
          : `Your vault has this print at ${money(paidCents)}${input.vaultPaid?.date ? `, bought ${shortDate(input.vaultPaid.date, true)}` : ''}.`,
    });
  }
  if (entry.targetCents != null && entry.targetCents > 0) {
    marks.push({
      key: 'target',
      label: 'Target',
      cents: entry.targetCents,
      tone: 'target',
      detail: `Your target, ${money(entry.targetCents)}${basisCents != null ? `: ${money(Math.abs(entry.targetCents - basisCents))} ${entry.targetCents <= basisCents ? 'under' : 'over'} the basis` : ''}. Arrow keys move it.`,
    });
  }
  if (input.lowAskCents != null) {
    marks.push({
      key: 'lowask',
      label: 'Low ask',
      cents: input.lowAskCents,
      tone: 'comp',
      detail: `Lowest listing on TCGplayer, ${money(input.lowAskCents)}. An asking price in any condition, not a sale.`,
    });
  }

  return {
    window,
    stats,
    basisCents,
    basisDate: quote.asOf,
    askCents,
    shippingCents,
    paidCents,
    askInvalid: entry.ask.trim() !== '' && askCents == null,
    shippingInvalid: entry.shipping.trim() !== '' && shippingCents == null,
    paidInvalid: entry.paid.trim() !== '' && typedPaid == null,
    verdict,
    copy,
    marks,
  };
}
