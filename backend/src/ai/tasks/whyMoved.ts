/**
 * "Why did this move?"
 *
 * The answer always keeps two things apart:
 *
 *  - measured drivers: something in our own market data that code can show
 *    moved with the price (the whole set moved, listings dried up, or the
 *    "move" is one or two observations);
 *  - contemporaneous events: outside items dated inside the window. Sharing a
 *    date is not a cause, and the copy says so.
 *
 * When neither exists the answer is "we don't know".
 */
import {
  compact,
  countFact,
  dateFact,
  daysBetweenFact,
  displayFact,
  moneyDeltaFact,
  moneyFact,
  pctChangeFact,
  toIsoDay,
} from '../facts';
import { contestedGroups } from '../claimCheck';
import { AiRuntime, AiTaskSpec, runAiTask, RunOptions, toPublicEvidence } from '../runner';
import type { AiResult, Claim, Direction, EvidenceItem, PublicEvidence, Stance } from '../types';
import { sanitizeUntrusted } from '../untrusted';
import { safeHttpUrl } from './predictionExplanation';

export const WHY_MOVED_SCHEMA = 'why_moved.v1';
const PROMPT_VERSION = 'why-moved-1';

/** Thresholds for calling something a measured driver. */
export const WHY_MOVED_RULES = {
  /** An end price resting on this many observations or fewer is not a trend. */
  thinObservations: 2,
  /** A set median needs at least this many cards behind it. */
  minSetCards: 5,
  /** The set must have moved at least this share of the card's own move. */
  setShareOfMove: 0.5,
  /** ...and at least this many percent points. */
  minSetMovePct: 3,
  /** Listing counts need a base of at least this many. */
  minListings: 5,
  /** Listings must change by at least this many percent, against the price. */
  minListingChangePct: 25,
  /** Events up to this many days before the window still count as "around then". */
  eventLeadDays: 3,
  maxEvents: 6,
} as const;

export interface MoveEvent {
  /** What kind of item this is, in the app's words (e.g. "Reprint item"). */
  label: string;
  /** The item's own headline. Untrusted. */
  title: string;
  /** When the source says it happened. `null` when the source gave no date. */
  occurredAt: string | null;
  stance: Stance;
  url?: string | null;
}

export interface PriceMoveInput {
  cardId: string;
  cardName: string;
  setName?: string;
  variant?: string;
  from: { date: string; cents: number };
  to: { date: string; cents: number };
  /** Sales or quotes the end price rests on. `null` when not known. */
  observations?: number | null;
  /** Median price across the card's set at both ends of the window. */
  setMedian?: { fromCents: number; toCents: number; cards: number } | null;
  /** Active listings for this card at both ends of the window. */
  listings?: { from: number; to: number } | null;
  events?: MoveEvent[];
}

export type WhyMovedVerdict = 'measured_driver' | 'contemporaneous_only' | 'unknown';

export interface WhyMovedResult extends AiResult {
  verdict: WhyMovedVerdict;
  direction: Direction;
  /** Measured in our own market data. */
  drivers: PublicEvidence[];
  /** Dated inside the window. Not shown to be causes. */
  contemporaneous: PublicEvidence[];
  /** Events left out because the source gave no date. */
  undatedEvents: number;
  /** Events left out because they fall outside the window. */
  outsideWindowEvents: number;
}

interface Built {
  spec: AiTaskSpec;
  verdict: WhyMovedVerdict;
  direction: Direction;
  driverIds: string[];
  eventIds: string[];
  undated: number;
  outside: number;
}

function addDays(isoDay: string, days: number): string {
  const date = new Date(`${isoDay}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

export function buildWhyMovedTask(input: PriceMoveInput): Built {
  const fromDay = toIsoDay(input.from.date);
  const toDay = toIsoDay(input.to.date);
  if (!fromDay || !toDay || fromDay > toDay) {
    throw new RangeError('A price move needs a valid start date on or before its end date');
  }
  if (!Number.isInteger(input.from.cents) || !Number.isInteger(input.to.cents)) {
    throw new RangeError('Prices must be integer cents');
  }

  const subject = {
    id: input.cardId,
    entity: {
      type: 'card' as const,
      id: input.cardId,
      labels: compact([input.cardName, input.setName, input.variant]),
    },
  };

  const fromPrice = moneyFact('from_price', 'Price at the start of the window', input.from.cents)!;
  const toPrice = moneyFact('to_price', 'Price at the end of the window', input.to.cents)!;
  const delta = moneyDeltaFact('change', 'Change in price', input.from.cents, input.to.cents)!;
  const pct = pctChangeFact(
    'change_pct',
    'Change in price, percent',
    input.from.cents,
    input.to.cents
  );
  const fromDate = dateFact('from_date', 'Start of the window', fromDay)!;
  const toDate = dateFact('to_date', 'End of the window', toDay)!;
  const span = daysBetweenFact('window_days', 'Length of the window', fromDay, toDay)!;
  const direction: Direction = delta.direction ?? 'flat';

  const evidence: EvidenceItem[] = [
    {
      id: 'calc.move',
      source: 'market_data',
      tags: ['basis'],
      title: 'The price at both ends of the window and the change between them',
      facts: compact([fromPrice, toPrice, delta, pct, fromDate, toDate, span]),
      topics: ['moved', 'move', 'price', 'change', 'changed', 'went'],
    },
  ];
  const drivers: Array<{ id: string; claim: Claim }> = [];

  const observations = input.observations;
  if (
    observations != null &&
    observations >= 0 &&
    observations <= WHY_MOVED_RULES.thinObservations
  ) {
    const fact = countFact(
      'observations',
      'Sales or quotes behind the latest price',
      observations,
      plural(observations, 'observation', 'observations')
    )!;
    evidence.push({
      id: 'drv.thin',
      source: 'market_data',
      tags: ['proved_driver'],
      title: 'The latest price rests on very few observations',
      facts: [fact],
      topics: ['observation', 'observations', 'sale', 'sales', 'thin', 'few'],
    });
    drivers.push({
      id: 'drv.thin',
      claim: {
        text: `The latest price rests on ${displayFact(fact)}, which is too few to call it a trend.`,
        evidence: ['drv.thin'],
        role: 'driver',
      },
    });
  }

  const cardPct = pct?.value ?? null;
  const set = input.setMedian;
  if (set && cardPct !== null && cardPct !== 0 && set.cards >= WHY_MOVED_RULES.minSetCards) {
    const setPct = pctChangeFact(
      'set_change_pct',
      'Change in the set median price, percent',
      set.fromCents,
      set.toCents
    );
    const sameWay = setPct !== null && Math.sign(setPct.value) === Math.sign(cardPct);
    if (
      setPct &&
      sameWay &&
      Math.abs(setPct.value) >= WHY_MOVED_RULES.minSetMovePct &&
      Math.abs(setPct.value) >= Math.abs(cardPct) * WHY_MOVED_RULES.setShareOfMove
    ) {
      const cards = countFact('set_cards', 'Cards in the set median', set.cards, 'cards')!;
      evidence.push({
        id: 'drv.set',
        source: 'market_data',
        tags: ['proved_driver'],
        title: 'The whole set moved the same way over the window',
        facts: compact([
          setPct,
          cards,
          moneyFact('set_from', 'Set median at the start', set.fromCents),
          moneyFact('set_to', 'Set median at the end', set.toCents),
        ]),
        topics: ['set', 'median', 'whole'],
      });
      drivers.push({
        id: 'drv.set',
        claim: {
          text: `The whole set moved the same way: the median price of its ${displayFact(cards)} changed ${displayFact(setPct)} over the window.`,
          evidence: ['drv.set'],
          role: 'driver',
        },
      });
    }
  }

  const listings = input.listings;
  if (listings && direction !== 'flat' && listings.from >= WHY_MOVED_RULES.minListings) {
    const listingPct = pctChangeFact(
      'listing_change_pct',
      'Change in active listings, percent',
      listings.from,
      listings.to
    );
    const against =
      listingPct !== null &&
      ((direction === 'up' && listingPct.value <= -WHY_MOVED_RULES.minListingChangePct) ||
        (direction === 'down' && listingPct.value >= WHY_MOVED_RULES.minListingChangePct));
    if (listingPct && against) {
      const before = countFact('listings_from', 'Active listings at the start', listings.from)!;
      const after = countFact('listings_to', 'Active listings at the end', listings.to)!;
      evidence.push({
        id: 'drv.supply',
        source: 'market_data',
        tags: ['proved_driver'],
        title: 'The number of copies listed for sale changed against the price',
        facts: [before, after, listingPct],
        topics: ['listings', 'listed', 'supply', 'copies'],
      });
      drivers.push({
        id: 'drv.supply',
        claim: {
          text: `Active listings went from ${displayFact(before)} to ${displayFact(after)} over the window, a change of ${displayFact(listingPct)}.`,
          evidence: ['drv.supply'],
          role: 'driver',
        },
      });
    }
  }

  // Outside events: only a real source date inside the window makes one
  // contemporaneous. An undated item is not assumed to be recent.
  const windowStart = addDays(fromDay, -WHY_MOVED_RULES.eventLeadDays);
  let undated = 0;
  let outside = 0;
  const inWindow: Array<{ event: MoveEvent; day: string }> = [];
  for (const event of input.events ?? []) {
    const day = toIsoDay(event.occurredAt);
    if (!day) undated += 1;
    else if (day < windowStart || day > toDay) outside += 1;
    else inWindow.push({ event, day });
  }
  inWindow.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));

  const eventItems: EvidenceItem[] = inWindow
    .slice(0, WHY_MOVED_RULES.maxEvents)
    .map(({ event, day }, i) => {
      const text = sanitizeUntrusted(event.title, 200);
      const label = sanitizeUntrusted(event.label, 60);
      return {
        id: `evt.${i + 1}`,
        source: 'external_signal',
        tags: ['context'],
        title: label.suspicious || !label.text ? 'Outside item' : label.text,
        facts: [dateFact('date', 'Date given by the source', day)!],
        topics: ['item', 'outside', 'reported', 'news', 'posted', 'announced'],
        stance: event.stance,
        disagreementGroup: 'events',
        untrustedText: text.text || undefined,
        suspicious: text.suspicious,
        occurredAt: event.occurredAt,
        url: safeHttpUrl(event.url),
      } satisfies EvidenceItem;
    });
  const usableEvents = eventItems.filter((item) => !item.suspicious);
  const eventCount = countFact(
    'events_in_window',
    'Dated outside items inside the window',
    usableEvents.length,
    plural(usableEvents.length, 'item', 'items')
  )!;
  const undatedCount = countFact('events_undated', 'Outside items with no usable date', undated);
  evidence.push({
    id: 'calc.events',
    source: 'calculator',
    tags: ['context'],
    title: 'How many outside items are dated inside the window',
    facts: compact([eventCount, undated > 0 ? undatedCount : null]),
    topics: ['outside', 'items', 'item', 'window', 'dated'],
  });
  evidence.push(...eventItems);

  const verdict: WhyMovedVerdict =
    drivers.length > 0
      ? 'measured_driver'
      : usableEvents.length > 0
        ? 'contemporaneous_only'
        : 'unknown';

  const deterministic = (): Claim[] => {
    const claims: Claim[] = [];
    const change = pct ? `${displayFact(delta)} (${displayFact(pct)})` : displayFact(delta);
    claims.push({
      text: `${input.cardName} moved from ${displayFact(fromPrice)} on ${displayFact(fromDate)} to ${displayFact(toPrice)} on ${displayFact(toDate)}, a change of ${change} over ${span.value} ${plural(span.value, 'day', 'days')}.`,
      evidence: ['calc.move'],
      role: 'summary',
    });
    claims.push(...drivers.map((driver) => driver.claim));
    if (usableEvents.length > 0) {
      const n = usableEvents.length;
      claims.push({
        text: `${n} dated outside ${plural(n, 'item sits', 'items sit')} inside the window; ${plural(n, 'it shares', 'they share')} the timing and ${plural(n, 'is', 'are')} not shown to have moved the price.`,
        evidence: ['calc.events'],
        role: 'context',
      });
    } else {
      claims.push({
        text: 'No dated outside items sit inside the window.',
        evidence: ['calc.events'],
        role: 'context',
      });
    }
    return claims;
  };

  const spec: AiTaskSpec = {
    task: 'why_moved',
    schemaVersion: WHY_MOVED_SCHEMA,
    promptVersion: PROMPT_VERSION,
    subject,
    evidence,
    brief:
      'Explain this price move to a collector in two or three sentences. State the move, then what was measured (items tagged proved_driver). Outside items are context: say they happened around the same time, never that they caused the move. If nothing tagged proved_driver is given, set cannot_explain to true.',
    deterministic,
    notes: () => {
      const notes: string[] = [];
      if (verdict === 'unknown') {
        notes.push("Nothing on file explains this move, so we don't know why it happened.");
      } else if (verdict === 'contemporaneous_only') {
        notes.push('No measured driver was found, so the cause is not known.');
      }
      if (contestedGroups(evidence).has('events')) {
        notes.push('The outside items lean in different directions.');
      }
      return notes;
    },
    minAcceptedClaims: 1,
    maxTokens: 350,
  };

  return {
    spec,
    verdict,
    direction,
    driverIds: drivers.map((driver) => driver.id),
    eventIds: usableEvents.map((item) => item.id),
    undated,
    outside,
  };
}

/**
 * Explains one price move. The verdict and the two lists are decided by code
 * from the measurements; a model can only word what is already there.
 */
export async function explainMove(
  input: PriceMoveInput,
  runtime: AiRuntime,
  options: RunOptions = {}
): Promise<WhyMovedResult> {
  const built = buildWhyMovedTask(input);
  const result = await runAiTask(built.spec, runtime, options);
  const byId = new Map(built.spec.evidence.map((item) => [item.id, item]));
  const pick = (ids: string[]) => ids.map((id) => toPublicEvidence(byId.get(id)!));
  return {
    ...result,
    verdict: built.verdict,
    direction: built.direction,
    drivers: pick(built.driverIds),
    contemporaneous: pick(built.eventIds),
    undatedEvents: built.undated,
    outsideWindowEvents: built.outside,
  };
}
