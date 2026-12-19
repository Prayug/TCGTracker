import { pricing } from '@tcgtracker/shared';
import type { MoverGame, MoversResult, TopMoverEntry } from '../../services/moversApi';
import { moverKey } from '../../utils/topMovers';

/* ───────────────────────── Featured print ───────────────────────── */

/** A featured print should be a card people care about, not a $3 card doubling. */
export const FEATURE_FLOOR = 5;

export interface FeaturedMove {
  entry: TopMoverEntry;
  /** Signed change in integer cents between the two compared days. */
  changeCents: number;
  /** Signed percent, 35.1 means +35.1%. */
  pct: number;
}

const cents = (dollars: number) => Math.round(dollars * 100);

/**
 * An exact single print with a real price on both compared days: a card id
 * and number (sealed product and unmatched rows are out), no grade, and a
 * current price at or above the floor.
 */
export function isEligibleFeature(e: TopMoverEntry, floor = FEATURE_FLOOR): boolean {
  return Boolean(
    e.cardId &&
      e.cardNumber &&
      !e.grader &&
      Number.isFinite(e.currentPrice) &&
      Number.isFinite(e.previousPrice) &&
      e.previousPrice > 0 &&
      e.currentPrice >= floor &&
      cents(e.currentPrice) !== cents(e.previousPrice)
  );
}

/**
 * The featured print: the largest dollar move among eligible prints in the
 * ranking, either direction. Ties go to the lower ranking key, so the same
 * ranking gives the same print in any order and on every refresh.
 */
export function selectFeatured(
  entries: TopMoverEntry[],
  floor = FEATURE_FLOOR
): FeaturedMove | null {
  let best: FeaturedMove | null = null;
  let bestKey = '';
  for (const entry of entries) {
    if (!isEligibleFeature(entry, floor)) continue;
    const changeCents = cents(entry.currentPrice) - cents(entry.previousPrice);
    const key = moverKey(entry);
    const better =
      !best ||
      Math.abs(changeCents) > Math.abs(best.changeCents) ||
      (Math.abs(changeCents) === Math.abs(best.changeCents) && key < bestKey);
    if (better) {
      best = {
        entry,
        changeCents,
        pct: (changeCents / cents(entry.previousPrice)) * 100,
      };
      bestKey = key;
    }
  }
  return best;
}

export type FeatureChoice =
  | { kind: 'picked-lot'; lotId: string }
  | { kind: 'picked-move'; entry: TopMoverEntry }
  | { kind: 'featured'; move: FeaturedMove }
  | { kind: 'top-holding'; lotId: string };

/**
 * Which print Home features, in order: what the visitor picked on this tab
 * (while it still exists), the largest eligible move, then, only once the
 * ranking is late or missing, the most valuable holding. Waiting for the
 * first answer features nothing, so a normal load never swaps prints.
 */
export function chooseFeature(input: {
  /** "lot:<lotId>" or "move:<moverKey>" from this tab, or null. */
  pick: string | null;
  lotIds: string[];
  /** The most valuable holding, if any. */
  topLotId: string | null;
  ranking: TopMoverEntry[];
  /** True while the first answer for this game is still within its normal wait. */
  rankingLoading: boolean;
  floor?: number;
}): FeatureChoice | null {
  const { pick, lotIds, topLotId, ranking, rankingLoading } = input;
  if (pick?.startsWith('lot:') && lotIds.includes(pick.slice(4))) {
    return { kind: 'picked-lot', lotId: pick.slice(4) };
  }
  if (pick?.startsWith('move:')) {
    const entry = ranking.find((e) => `move:${moverKey(e)}` === pick);
    if (entry) return { kind: 'picked-move', entry };
  }
  const move = selectFeatured(ranking, input.floor);
  if (move) return { kind: 'featured', move };
  if (topLotId && !rankingLoading) return { kind: 'top-holding', lotId: topLotId };
  return null;
}

/**
 * The ranking to feature from, only when it answers the game on screen. A
 * late answer for the other game is never featured.
 */
export function rankingFor(game: MoverGame, result: MoversResult | null): TopMoverEntry[] {
  const data = result?.data;
  // An older server leaves `game` out; the hook's query key still guards that case.
  if (!data || (data.game != null && data.game !== game)) return [];
  return [...(data.gainers ?? []), ...(data.losers ?? [])];
}

/** Holds the value loaded for one key; anything loaded for another key reads as not loaded. */
export interface Keyed<T> {
  key: string;
  value: T;
}

export function forKey<T>(state: Keyed<T> | null, key: string): T | undefined {
  return state && state.key === key ? state.value : undefined;
}

/**
 * Whether a quote answers the exact finish that was asked for. A quote names
 * the edition apart from the finish ("holofoil", first edition), so both are
 * compared; asking for nothing accepts the quote's own default.
 */
export function quoteIsForFinish(
  identity: { finish: string; printing?: { edition?: string | null } | null },
  requested: string | null | undefined
): boolean {
  if (!requested) return true;
  const want = pricing.parseVariantKey(requested);
  const got = pricing.parseVariantKey(identity.finish);
  return want.finish === got.finish && want.edition === (identity.printing?.edition ?? got.edition);
}

/* ───────────────────────── Today's prices for a list ───────────────────────── */

/** One print to price: a card and, when known, the exact finish. */
export interface PricedPrint {
  cardId: string;
  finish: string | null;
}

export const printKey = (p: PricedPrint) => `${p.cardId}|${p.finish ?? ''}`;

/** Each print once, in a stable order, so the same holdings ask the same question. */
export function uniquePrints(prints: PricedPrint[]): PricedPrint[] {
  const seen = new Map<string, PricedPrint>();
  for (const p of prints) if (!seen.has(printKey(p))) seen.set(printKey(p), p);
  return [...seen.values()].sort((a, b) => (printKey(a) < printKey(b) ? -1 : 1));
}

/** What the batch quote endpoint answers per item; only the fields read here. */
export interface BatchAnswer {
  cardId: string;
  requestedId?: string;
  found: boolean;
  ambiguous?: boolean;
  quote?: { price: number | null; finishDefaulted?: boolean };
}

/**
 * Unit prices in integer cents from batch quote answers, by print. An answer
 * that is missing, ambiguous, for another card, unpriced, or for a different
 * finish than the one asked for is unknown (null), never 0.
 */
export function centsByPrint(
  asked: PricedPrint[],
  answers: BatchAnswer[]
): Map<string, number | null> {
  const out = new Map<string, number | null>();
  asked.forEach((print, i) => {
    const a = answers[i];
    const sameCard = a && (a.cardId === print.cardId || a.requestedId === print.cardId);
    const price = a?.quote?.price;
    const usable =
      sameCard &&
      a.found &&
      !a.ambiguous &&
      !(print.finish && a.quote?.finishDefaulted) &&
      price != null &&
      Number.isFinite(price) &&
      price > 0;
    out.set(printKey(print), usable ? Math.round((price as number) * 100) : null);
  });
  return out;
}

/** A wanted print with a buy target. */
export interface TargetWatch {
  id: string;
  cardId: string;
  finish: string | null;
  name: string;
  targetCents: number;
}

export interface TargetReached extends TargetWatch {
  priceCents: number;
}

/**
 * Wanted prints whose price today is at or under the target, the deepest
 * under target first. A print with no price today has not reached anything.
 */
export function targetsReached(
  watches: TargetWatch[],
  prices: Map<string, number | null>
): TargetReached[] {
  const reached: TargetReached[] = [];
  for (const w of watches) {
    const priceCents = prices.get(printKey(w));
    if (priceCents == null || !(w.targetCents > 0) || priceCents > w.targetCents) continue;
    reached.push({ ...w, priceCents });
  }
  return reached.sort(
    (a, b) =>
      b.targetCents - b.priceCents - (a.targetCents - a.priceCents) || (a.id < b.id ? -1 : 1)
  );
}

/* ───────────────────────── Since your last visit ───────────────────────── */

export interface VisitHolding {
  /** The vault entry id: the same lot across visits. */
  lotId: string;
  cardId: string;
  name: string;
  quantity: number;
  /** Market price per copy in integer cents; null when unknown (never 0). */
  unitCents: number | null;
}

export interface VisitSnapshot {
  /** ISO instant the snapshot was taken. */
  at: string;
  game: MoverGame;
  holdings: VisitHolding[];
}

export interface VisitContributor {
  lotId: string;
  cardId: string;
  name: string;
  /** Copies held through both visits. */
  quantity: number;
  changeCents: number;
}

export interface VisitChange {
  since: string;
  /** Market movement on copies held through both visits and priced both times. */
  marketChangeCents: number;
  /** Lots counted in the market change. */
  pricedLots: number;
  /** Lots held through both visits but left out because a price was unknown at either one. */
  unknownLots: number;
  /** Copies added since the last visit, kept apart from market movement. */
  addedCopies: number;
  /** Current value of the added copies that have a price; null when none do. */
  addedValueCents: number | null;
  /** Added copies with no price, left out of `addedValueCents`. */
  addedUnpriced: number;
  /** Copies sold or removed since the last visit. */
  removedCopies: number;
  /** The lot whose market movement was largest either way. */
  contributor: VisitContributor | null;
}

/**
 * What changed between two visits, with market movement kept apart from
 * purchases and sales. A lot counts toward the market change only for the
 * copies held at both visits, and only when it was priced both times; a lot
 * with an unknown price is left out and counted, never valued at zero.
 */
export function compareVisits(prev: VisitSnapshot, current: VisitSnapshot): VisitChange {
  const before = new Map(prev.holdings.map((h) => [h.lotId, h]));
  const seen = new Set<string>();
  let marketChangeCents = 0;
  let pricedLots = 0;
  let unknownLots = 0;
  let addedCopies = 0;
  let addedValue = 0;
  let addedPriced = 0;
  let addedUnpriced = 0;
  let removedCopies = 0;
  let contributor: VisitContributor | null = null;

  const addCopies = (copies: number, unitCents: number | null) => {
    if (copies <= 0) return;
    addedCopies += copies;
    if (unitCents == null) addedUnpriced += copies;
    else {
      addedValue += copies * unitCents;
      addedPriced += copies;
    }
  };

  for (const now of current.holdings) {
    const then = before.get(now.lotId);
    if (!then) {
      addCopies(now.quantity, now.unitCents);
      continue;
    }
    seen.add(now.lotId);
    const held = Math.min(then.quantity, now.quantity);
    if (now.quantity > then.quantity) addCopies(now.quantity - then.quantity, now.unitCents);
    if (now.quantity < then.quantity) removedCopies += then.quantity - now.quantity;
    if (held <= 0) continue;
    if (then.unitCents == null || now.unitCents == null) {
      unknownLots += 1;
      continue;
    }
    const changeCents = held * (now.unitCents - then.unitCents);
    marketChangeCents += changeCents;
    pricedLots += 1;
    if (
      changeCents !== 0 &&
      (!contributor ||
        Math.abs(changeCents) > Math.abs(contributor.changeCents) ||
        (Math.abs(changeCents) === Math.abs(contributor.changeCents) &&
          now.lotId < contributor.lotId))
    ) {
      contributor = {
        lotId: now.lotId,
        cardId: now.cardId,
        name: now.name,
        quantity: held,
        changeCents,
      };
    }
  }
  for (const then of prev.holdings) {
    if (!seen.has(then.lotId) && !current.holdings.some((h) => h.lotId === then.lotId)) {
      removedCopies += then.quantity;
    }
  }

  return {
    since: prev.at,
    marketChangeCents,
    pricedLots,
    unknownLots,
    addedCopies,
    addedValueCents: addedPriced > 0 ? addedValue : null,
    addedUnpriced,
    removedCopies,
    contributor,
  };
}

/** The slice of Web Storage the visit record needs; injected in tests. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

// v2: holdings are priced from the shared quote contract; a v1 record held
// card-record prices and would read a change of source as market movement.
export const lastVisitKey = (game: MoverGame) => `tcg.home.lastVisit.v2:${game}`;
export const visitBaselineKey = (game: MoverGame) => `tcg.home.visitBaseline.v2:${game}`;

function readSnapshot(raw: string | null, game: MoverGame): VisitSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as VisitSnapshot | null;
    if (
      parsed &&
      parsed.game === game &&
      typeof parsed.at === 'string' &&
      !Number.isNaN(Date.parse(parsed.at)) &&
      Array.isArray(parsed.holdings)
    ) {
      return parsed;
    }
  } catch {
    /* a damaged record reads as no earlier visit */
  }
  return null;
}

/**
 * Records this visit and returns the one to compare with. The first Home view
 * in a browser session takes the stored snapshot as its baseline and keeps it
 * for the rest of the session, so a refresh shows the same comparison. The
 * stored snapshot always moves on to what is on screen now, so the next
 * session compares with the end of this one.
 */
export function beginVisit(
  local: KeyValueStore,
  session: KeyValueStore,
  current: VisitSnapshot
): VisitSnapshot | null {
  const game = current.game;
  const pinned = session.getItem(visitBaselineKey(game));
  let baseline: VisitSnapshot | null;
  if (pinned !== null) {
    baseline = readSnapshot(pinned, game);
  } else {
    baseline = readSnapshot(local.getItem(lastVisitKey(game)), game);
    session.setItem(visitBaselineKey(game), baseline ? JSON.stringify(baseline) : 'null');
  }
  local.setItem(lastVisitKey(game), JSON.stringify(current));
  return baseline;
}
