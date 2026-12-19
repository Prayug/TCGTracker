/**
 * Collector-facing wording for signals.
 *
 * `signals.ts` names each signal after the calculation behind it ("Value vs
 * trimmed fair", "MA7 +1.0% vs MA30", "Data quality proxy 75/100"). Those are
 * working labels. What leaves the analyzer says what was measured, in plain
 * words and with the same figures; the figures themselves stay in `evidence`.
 *
 * Pure: every sentence is built from the signal's evidence and features that
 * were measured at the analysis cutoff, so it reads the same whenever it runs.
 */

import { formatDay, toDayNumber } from './clock';
import type { BuyThesisFeatures } from './features';
import type { BuyThesisSignal, SignalId } from './types';

export const SIGNAL_LABELS: Record<SignalId, string> = {
  value_vs_fair: 'Price against its recent range',
  momentum: 'Recent direction',
  mean_reversion: 'Dip from its recent high',
  liquidity: 'How actively it is quoted',
  grading_spread: 'Grading upside',
  population_scarcity: 'PSA 10 population',
  supply_demand: 'Supply',
  volatility_risk: 'Price swings',
  buyout_manipulation: 'Sudden run-up',
  stale_data: 'Age of the latest price',
  thin_market: 'Thin market',
  source_inconsistency: 'Sources disagree',
  outlier_spike: 'One-off jump',
  set_age_rotation: 'Set age',
  rarity_status: 'Rarity',
  comparable_cards: 'Similar cards',
  price_forecast: 'Model forecast',
  data_quality: 'How much price history there is',
};

type Evidence = BuyThesisSignal['evidence'];

/** A finite number from the evidence, or null. Null and missing never read as 0. */
function num(evidence: Evidence, key: string): number | null {
  const value = evidence[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function money(n: number): string {
  return `$${n.toFixed(2)}`;
}

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

function days(n: number): string {
  return count(n, 'day', 'days');
}

/** "Up 12.0%", "Down 3.4%" or "Unchanged" for a percentage move. */
function direction(pct: number): string {
  if (Math.abs(pct) < 0.05) return 'Unchanged';
  return `${pct > 0 ? 'Up' : 'Down'} ${Math.abs(pct).toFixed(1)}%`;
}

function latestQuote(daysSince: number | null): string | null {
  if (daysSince == null) return null;
  return daysSince === 0
    ? 'the latest on the day of this read'
    : `the latest ${days(daysSince)} before this read`;
}

function setAge(f: BuyThesisFeatures): string | null {
  if (f.daysUntilRelease != null) return 'the set had not released yet at this read';
  if (f.setAgeDays == null) return null;
  return `the set released ${days(f.setAgeDays)} before this read`;
}

function sentence(text: string): string {
  const trimmed = text.trim();
  const capitalised = trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  return /[.!?]$/.test(capitalised) ? capitalised : `${capitalised}.`;
}

function describe(signal: BuyThesisSignal, f: BuyThesisFeatures): string {
  const e = signal.evidence;
  switch (signal.id) {
    case 'value_vs_fair': {
      const price = num(e, 'currentPrice');
      const typical = num(e, 'trimmedFairValue');
      const discount = num(e, 'discountPct');
      if (price == null || typical == null || discount == null) {
        return 'Compared with its typical price over the last 90 days.';
      }
      if (Math.abs(discount) < 0.05) {
        return `${money(price)}, the same as its typical price over the last 90 days.`;
      }
      return (
        `${money(price)}, ${Math.abs(discount).toFixed(1)}% ${discount > 0 ? 'below' : 'above'} ` +
        `its typical ${money(typical)} over the last 90 days.`
      );
    }
    case 'momentum': {
      const c30 = num(e, 'change30d');
      const c7 = num(e, 'change7d');
      const ma7 = num(e, 'ma7');
      const ma30 = num(e, 'ma30');
      const parts: string[] = [];
      if (c30 != null) parts.push(`${direction(c30)} over 30 days`);
      else if (c7 != null) parts.push(`${direction(c7)} over 7 days`);
      if (ma7 != null && ma30 != null && ma30 > 0) {
        const gap = ((ma7 - ma30) / ma30) * 100;
        parts.push(
          Math.abs(gap) < 0.05
            ? 'the last 7 days average the same as the last 30 days'
            : `the last 7 days average ${Math.abs(gap).toFixed(1)}% ${gap > 0 ? 'above' : 'below'} the last 30 days`
        );
      }
      return parts.length > 0
        ? parts.join('; ')
        : 'Too few recent quotes to say which way it is moving.';
    }
    case 'mean_reversion': {
      const drop = num(e, 'recentDrop');
      if (drop == null) return 'It has come down from its recent high.';
      return (
        `Down ${Math.abs(drop).toFixed(0)}% from its highest price in the last 90 days, and it has ` +
        (e.hasStabilized === true ? 'held within 5% over the last 10 days.' : 'not settled yet.')
      );
    }
    case 'liquidity': {
      const quotes = num(e, 'historyLength');
      const volume = num(e, 'avgVolume30d');
      const sold = num(e, 'soldListings');
      const head: string[] = [];
      if (quotes != null) head.push(`${count(quotes, 'quote', 'quotes')} on record`);
      const latest = latestQuote(num(e, 'daysSinceLastQuote'));
      if (latest && quotes != null && quotes > 0) head.push(latest);
      const parts: string[] = head.length > 0 ? [head.join(', ')] : [];
      if (volume != null) {
        parts.push(
          `reported volume averages ${volume.toLocaleString('en-US')} a day over the last 30 days`
        );
      }
      if (sold != null)
        parts.push(`${count(sold, 'sold PSA 10 listing', 'sold PSA 10 listings')} on record`);
      return parts.length > 0 ? parts.join('; ') : 'No record of how often it trades.';
    }
    case 'grading_spread': {
      const raw = num(e, 'raw');
      const psa10 = num(e, 'psa10');
      const roi = num(e, 'netRoiPct');
      const gradingCost = num(e, 'gradingCost');
      if (raw == null || psa10 == null || roi == null) {
        return 'Compares the raw price with a PSA 10 after costs.';
      }
      const outcome =
        roi >= 0
          ? `that is about ${Math.round(roi)}% back on the cash paid out`
          : `that loses about ${Math.round(Math.abs(roi))}% of the cash paid out`;
      const costs =
        gradingCost != null
          ? `after selling costs and ${money(gradingCost)} of grading costs`
          : 'after selling and grading costs';
      return (
        `Raw ${money(raw)} against a PSA 10 at ${money(psa10)}. If it grades a 10, ${outcome}, ${costs}.` +
        (e.thinComps === true
          ? ' Few PSA 10 sales are on record, so that price is thinly supported.'
          : '')
      );
    }
    case 'population_scarcity': {
      const pop = num(e, 'psa10Pop');
      const total = num(e, 'psaTotalPop');
      if (pop == null) return 'From the PSA population report.';
      return total != null
        ? `${count(pop, 'PSA 10', 'PSA 10s')} out of ${total.toLocaleString('en-US')} graded by PSA.`
        : `${count(pop, 'PSA 10', 'PSA 10s')} on the population report.`;
    }
    case 'supply_demand': {
      const parts: string[] = [];
      if (typeof e.rarity === 'string' && e.rarity.trim() !== '') parts.push(e.rarity.trim());
      const age = setAge(f);
      if (age) parts.push(age);
      const listed = num(e, 'listedCount');
      if (listed != null) parts.push(`${count(listed, 'PSA 10 listing', 'PSA 10 listings')} seen`);
      return parts.length > 0
        ? parts.join('; ')
        : 'Rarity and set age are not recorded for this card.';
    }
    case 'rarity_status':
      return typeof e.rarity === 'string' && e.rarity.trim() !== ''
        ? e.rarity.trim()
        : 'Rarity is not recorded for this card.';
    case 'set_age_rotation': {
      const releaseDay = toDayNumber(typeof e.releaseDate === 'string' ? e.releaseDate : null);
      if (f.daysUntilRelease != null) {
        return (
          `The set had not released yet at this read: ${days(f.daysUntilRelease)} to go` +
          (releaseDay != null ? ` until ${formatDay(releaseDay)}.` : '.')
        );
      }
      const age = num(e, 'setAgeDays');
      if (age == null) return 'The set release date is not recorded.';
      return releaseDay != null
        ? `The set released on ${formatDay(releaseDay)}, ${days(age)} before this read.`
        : `The set released ${days(age)} before this read.`;
    }
    case 'volatility_risk': {
      if (!f.volatilityObserved) {
        return 'Too few quotes in the last 30 days to measure how much the price moves, so a wide swing is assumed.';
      }
      const monthly = num(e, 'monthlyVolatility');
      if (monthly == null) return 'Measured from day-to-day moves over the last 30 days.';
      return `Its day-to-day moves over the last 30 days scale to a swing of about ${(monthly * 100).toFixed(0)}% in a month.`;
    }
    case 'buyout_manipulation': {
      const spike = num(e, 'maxSpike14d');
      const z = num(e, 'robustSpikeZ');
      const volume = num(e, 'volumeSpikeRatio');
      const parts: string[] = [];
      if (spike != null && spike >= 25) {
        parts.push(`a ${spike.toFixed(0)}% move between two quotes in the last 14 days`);
      }
      if (z != null && Math.abs(z) >= 3) {
        parts.push("the latest move is far outside this card's usual day-to-day range");
      }
      if (volume != null && volume >= 3) {
        parts.push(`the latest reported volume is ${volume.toFixed(1)} times its 30-day average`);
      }
      return parts.length > 0
        ? parts.join('; ')
        : 'The price has moved abruptly in the last 14 days.';
    }
    case 'stale_data': {
      const since = num(e, 'daysSinceLastQuote');
      const lastDay = toDayNumber(typeof e.lastDate === 'string' ? e.lastDate : null);
      if (since == null) return 'The latest price is old.';
      return lastDay != null
        ? `The latest price is from ${formatDay(lastDay)}, ${days(since)} before this read.`
        : `The latest price is ${days(since)} older than this read.`;
    }
    case 'thin_market': {
      const quotes = num(e, 'historyLength');
      const volume = num(e, 'avgVolume30d');
      if (quotes != null && quotes < 5)
        return `Only ${count(quotes, 'quote', 'quotes')} on record.`;
      if (volume != null) {
        return `Reported volume averages ${volume.toLocaleString('en-US')} a day over the last 30 days.`;
      }
      return 'Very little trading is on record.';
    }
    case 'source_inconsistency': {
      const spread = num(e, 'sourceSpreadPct');
      const sources = num(e, 'sourceCount');
      if (spread == null) return 'Price sources do not agree.';
      return `${sources != null ? `${sources} sources quote` : 'Sources quote'} this card ${spread.toFixed(0)}% apart on the same day.`;
    }
    case 'outlier_spike': {
      const z = num(e, 'robustSpikeZ');
      if (z == null) return 'The latest move between quotes is unusually large for this card.';
      return `The latest move between quotes is about ${Math.abs(z).toFixed(0)} times the size of this card's usual day-to-day variation.`;
    }
    case 'comparable_cards': {
      const peers = num(e, 'peerCount');
      const peerPrice = num(e, 'peerMedianPrice');
      const relative = num(e, 'relativeValuePct');
      if (peers == null || peerPrice == null) return 'Compared with similar cards.';
      const head = `${count(peers, 'similar card has', 'similar cards have')} a middle price of ${money(peerPrice)}`;
      if (relative == null) return `${head}.`;
      if (Math.abs(relative) < 0.05) return `${head}, the same as this one.`;
      return `${head}; this one is ${Math.abs(relative).toFixed(1)}% ${relative > 0 ? 'below' : 'above'} that.`;
    }
    case 'price_forecast': {
      const r30 = num(e, 'expected30dReturn');
      const r90 = num(e, 'expected90dReturn');
      const confidence = num(e, 'confidence');
      const mae = num(e, 'historicalMae');
      const signed = (r: number) => `${r >= 0 ? '+' : '−'}${Math.abs(r * 100).toFixed(1)}%`;
      const lean =
        r30 != null
          ? `${signed(r30)} over 30 days`
          : r90 != null
            ? `${signed(r90)} over 90 days`
            : null;
      if (lean == null) return 'A stored model forecast was used.';
      return (
        `The stored model forecast is ${lean}` +
        (confidence != null
          ? `, with its own confidence at ${Math.round(confidence)} out of 100.`
          : '.') +
        (mae != null
          ? ` Its earlier forecasts missed by ${(mae * 100).toFixed(1)}% on average.`
          : '')
      );
    }
    case 'data_quality': {
      const quotes = num(e, 'historyLength');
      const span = num(e, 'spanDays');
      if (quotes == null || quotes === 0) return 'No price history on record.';
      const head = [
        `${count(quotes, 'quote', 'quotes')}${span != null && quotes > 1 ? ` spanning ${days(span)}` : ''}`,
      ];
      const latest = latestQuote(f.daysSinceLastQuote);
      if (latest) head.push(latest);
      const w = f.window90;
      const recent =
        w.observations > 0
          ? `the last ${w.windowDays} days hold ${count(w.observations, 'quote', 'quotes')} at ` +
            count(w.independentObservations, 'price level', 'separate price levels')
          : `none of them in the last ${w.windowDays} days`;
      return `${head.join(', ')}; ${recent}.`;
    }
    default:
      // An id this file has not been taught yet keeps the sentence it came with.
      return signal.summary;
  }
}

/**
 * The same signal with a collector-facing name and sentence. Strength,
 * direction and evidence are unchanged.
 */
export function explainSignal(
  signal: BuyThesisSignal,
  features: BuyThesisFeatures
): BuyThesisSignal {
  return {
    ...signal,
    label: SIGNAL_LABELS[signal.id] ?? signal.label,
    summary: sentence(describe(signal, features)),
  };
}
