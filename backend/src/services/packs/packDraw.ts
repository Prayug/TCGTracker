import { PackBracket, PackDefinition, PackMode } from './packConfig';

/**
 * Pure draw engine for the play-money bracket packs. No I/O, no clock and no
 * ambient randomness: the same seed against the same pool always produces the
 * same pull, which is what lets a retry reuse a draw instead of rerolling it.
 */

export interface PackPoolEntry {
  /** Physical-card identity; the same card under two catalog ids shares one. */
  identity: string;
  cardId: string;
  name: string;
  setId: string;
  setName: string;
  number: string;
  rarity: string | null;
  imageSmall: string | null;
  imageLarge: string | null;
  /** Latest raw market price, always positive. */
  priceCents: number;
  /** Verified PSA 10 price, or null when there is none. */
  psa10Cents: number | null;
  /** Era band; a draw picks a band before a card so one era cannot crowd a bracket. */
  band: string;
  priceDate: string | null;
}

export type PullKind = 'raw' | 'slab';

export interface PackCandidate {
  entry: PackPoolEntry;
  kind: PullKind;
  valueCents: number;
}

interface BracketSlice {
  candidates: PackCandidate[];
  bands: Array<[band: string, PackCandidate[]]>;
}

export interface PackPoolIndex {
  /** Every way a pool card can be pulled, ordered by value then identity. */
  candidates: PackCandidate[];
  /** Per bracket table, the candidates of each bracket. Filled on first use. */
  slices: WeakMap<PackBracket[], BracketSlice[]>;
}

export function buildPoolIndex(entries: PackPoolEntry[], allowSlabs: boolean): PackPoolIndex {
  const candidates: PackCandidate[] = [];
  for (const entry of entries) {
    if (Number.isInteger(entry.priceCents) && entry.priceCents > 0) {
      candidates.push({ entry, kind: 'raw', valueCents: entry.priceCents });
    }
    if (allowSlabs && entry.psa10Cents != null && entry.psa10Cents > 0) {
      candidates.push({ entry, kind: 'slab', valueCents: entry.psa10Cents });
    }
  }
  candidates.sort(
    (a, b) =>
      a.valueCents - b.valueCents ||
      (a.entry.identity < b.entry.identity ? -1 : a.entry.identity > b.entry.identity ? 1 : 0) ||
      (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0)
  );
  return { candidates, slices: new WeakMap() };
}

function lowerBound(candidates: PackCandidate[], valueCents: number): number {
  let lo = 0;
  let hi = candidates.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (candidates[mid].valueCents < valueCents) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Brackets are half-open, [min, max), so a card priced exactly on a boundary
 * belongs to one bracket only. The top bracket also includes its maximum.
 */
export function bracketContains(bracket: PackBracket, isTop: boolean, valueCents: number): boolean {
  if (valueCents < bracket.minCents) return false;
  return isTop ? valueCents <= bracket.maxCents : valueCents < bracket.maxCents;
}

export function bracketCandidates(
  index: PackPoolIndex,
  bracket: PackBracket,
  isTop: boolean
): PackCandidate[] {
  const start = lowerBound(index.candidates, bracket.minCents);
  const end = lowerBound(index.candidates, isTop ? bracket.maxCents + 1 : bracket.maxCents);
  return index.candidates.slice(start, end);
}

function groupByBand(candidates: PackCandidate[]): Array<[band: string, PackCandidate[]]> {
  const groups = new Map<string, PackCandidate[]>();
  for (const candidate of candidates) {
    const list = groups.get(candidate.entry.band);
    if (list) list.push(candidate);
    else groups.set(candidate.entry.band, [candidate]);
  }
  return [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

function slicesFor(index: PackPoolIndex, pack: PackDefinition, mode: PackMode): BracketSlice[] {
  const rows = pack.brackets[mode];
  let slices = index.slices.get(rows);
  if (!slices) {
    slices = rows.map((bracket, i) => {
      const candidates = bracketCandidates(index, bracket, i === rows.length - 1);
      return { candidates, bands: groupByBand(candidates) };
    });
    index.slices.set(rows, slices);
  }
  return slices;
}

// ---- Seeded randomness -----------------------------------------------------

/** cyrb128: spreads a string over four 32-bit words. */
function hashSeed(seed: string): [number, number, number, number] {
  let h1 = 1779033703;
  let h2 = 3144134277;
  let h3 = 1013904242;
  let h4 = 2773480762;
  for (let i = 0; i < seed.length; i++) {
    const k = seed.charCodeAt(i);
    h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
    h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
    h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
    h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
  }
  h1 = Math.imul(h3 ^ (h1 >>> 18), 597399067);
  h2 = Math.imul(h4 ^ (h2 >>> 22), 2869860233);
  h3 = Math.imul(h1 ^ (h3 >>> 17), 951274213);
  h4 = Math.imul(h2 ^ (h4 >>> 19), 2716044179);
  return [(h1 ^ h2 ^ h3 ^ h4) >>> 0, (h2 ^ h1) >>> 0, (h3 ^ h1) >>> 0, (h4 ^ h1) >>> 0];
}

/** sfc32 seeded from a string; returns uniform numbers in [0, 1). */
export function seededRng(seed: string): () => number {
  let [a, b, c, d] = hashSeed(seed);
  const next = () => {
    a >>>= 0;
    b >>>= 0;
    c >>>= 0;
    d >>>= 0;
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return (t >>> 0) / 4294967296;
  };
  // Discard the first outputs so similar seeds decorrelate.
  for (let i = 0; i < 12; i++) next();
  return next;
}

// ---- Odds ------------------------------------------------------------------

export interface BracketOdds {
  index: number;
  minCents: number;
  maxCents: number;
  /** The configured chance in units of 0.1%. */
  configuredWeight: number;
  /** Cards (raw or slab) the pool can deliver in this bracket right now. */
  candidates: number;
  /** False when the pool has nothing in range; the bracket is then never rolled. */
  available: boolean;
  /** The chance actually rolled: configured weight over the available total. */
  effectiveChance: number;
  /** Mean value of a pull from this bracket, or null when it is empty. */
  expectedValueCents: number | null;
}

export interface PackOdds {
  /** False when no bracket has a card, so the pack cannot be opened. */
  available: boolean;
  brackets: BracketOdds[];
  /** Sum of the configured weights of the available brackets. */
  availableWeight: number;
  /** Exact mean pull value for a fresh session, or null when unavailable. */
  expectedValueCents: number | null;
  /** Exact chance a pull is worth strictly more than the pack price. */
  beatCostChance: number | null;
  /** Pull value minus pack price at the 10th, 50th and 90th percentile. */
  net: { p10Cents: number; p50Cents: number; p90Cents: number } | null;
  /**
   * The cheapest and the most valuable card a fresh session can pull: real
   * pool values, not bracket edges. Null when the pack cannot be opened.
   */
  lowestCents: number | null;
  highestCents: number | null;
}

/** Chance of each candidate inside its bracket: even across bands, then even within a band. */
function withinBracketChances(
  groups: Array<[band: string, PackCandidate[]]>
): Array<{ candidate: PackCandidate; chance: number }> {
  const out: Array<{ candidate: PackCandidate; chance: number }> = [];
  for (const [, list] of groups) {
    const chance = 1 / groups.length / list.length;
    for (const candidate of list) out.push({ candidate, chance });
  }
  return out;
}

/**
 * The exact odds a fresh session rolls for one pack and mode against a pool.
 * Empty brackets are switched off and the rest are scaled up in proportion;
 * nothing is ever pulled from outside the rolled bracket.
 */
export function computePackOdds(
  index: PackPoolIndex,
  pack: PackDefinition,
  mode: PackMode
): PackOdds {
  const rows = pack.brackets[mode];
  const slices = slicesFor(index, pack, mode);
  const availableWeight = rows.reduce(
    (sum, bracket, i) => (slices[i].candidates.length > 0 ? sum + bracket.weight : sum),
    0
  );

  const distribution: Array<{ valueCents: number; chance: number }> = [];
  const brackets: BracketOdds[] = rows.map((bracket, i) => {
    const { candidates, bands } = slices[i];
    const available = candidates.length > 0;
    const effectiveChance = available ? bracket.weight / availableWeight : 0;
    let expected: number | null = null;
    if (available) {
      expected = 0;
      for (const { candidate, chance } of withinBracketChances(bands)) {
        expected += candidate.valueCents * chance;
        distribution.push({ valueCents: candidate.valueCents, chance: effectiveChance * chance });
      }
    }
    return {
      index: i,
      minCents: bracket.minCents,
      maxCents: bracket.maxCents,
      configuredWeight: bracket.weight,
      candidates: candidates.length,
      available,
      effectiveChance,
      expectedValueCents: expected,
    };
  });

  if (availableWeight === 0) {
    return {
      available: false,
      brackets,
      availableWeight,
      expectedValueCents: null,
      beatCostChance: null,
      net: null,
      lowestCents: null,
      highestCents: null,
    };
  }

  distribution.sort((a, b) => a.valueCents - b.valueCents);
  let expectedValueCents = 0;
  let beatCostChance = 0;
  for (const point of distribution) {
    expectedValueCents += point.valueCents * point.chance;
    if (point.valueCents > pack.priceCents) beatCostChance += point.chance;
  }
  const quantile = (q: number): number => {
    let cumulative = 0;
    for (const point of distribution) {
      cumulative += point.chance;
      if (cumulative >= q - 1e-12) return point.valueCents - pack.priceCents;
    }
    return distribution[distribution.length - 1].valueCents - pack.priceCents;
  };

  return {
    available: true,
    brackets,
    availableWeight,
    expectedValueCents,
    beatCostChance,
    net: { p10Cents: quantile(0.1), p50Cents: quantile(0.5), p90Cents: quantile(0.9) },
    lowestCents: distribution[0].valueCents,
    highestCents: distribution[distribution.length - 1].valueCents,
  };
}

// ---- Draw ------------------------------------------------------------------

export type DrawOutcome =
  | {
      ok: true;
      bracketIndex: number;
      bracket: PackBracket;
      candidate: PackCandidate;
      /** Cards still unpulled this session in the rolled bracket. */
      eligibleInBracket: number;
      /**
       * True when every card in the rolled bracket was already pulled this
       * session, so this pull repeats one instead of leaving the bracket.
       */
      repeatedBracket: boolean;
    }
  | { ok: false; reason: 'no_cards_in_any_bracket' };

/**
 * Roll one pull. The bracket comes from the configured weights over the
 * brackets the pool can fill; the card always comes from inside that bracket.
 * `excluded` holds identities already pulled this session.
 */
export function drawPull(
  index: PackPoolIndex,
  pack: PackDefinition,
  mode: PackMode,
  seed: string,
  excluded: ReadonlySet<string> = new Set()
): DrawOutcome {
  const rows = pack.brackets[mode];
  const slices = slicesFor(index, pack, mode);
  const availableWeight = rows.reduce(
    (sum, bracket, i) => (slices[i].candidates.length > 0 ? sum + bracket.weight : sum),
    0
  );
  if (availableWeight === 0) return { ok: false, reason: 'no_cards_in_any_bracket' };

  const rng = seededRng(seed);
  const ticket = Math.floor(rng() * availableWeight);
  let bracketIndex = -1;
  let cumulative = 0;
  for (let i = 0; i < rows.length; i++) {
    if (slices[i].candidates.length === 0) continue;
    cumulative += rows[i].weight;
    if (ticket < cumulative) {
      bracketIndex = i;
      break;
    }
  }

  const inBracket = slices[bracketIndex];
  const unpulled =
    excluded.size === 0
      ? inBracket.candidates
      : inBracket.candidates.filter((candidate) => !excluded.has(candidate.entry.identity));
  const repeatedBracket = unpulled.length === 0;
  const groups =
    repeatedBracket || unpulled.length === inBracket.candidates.length
      ? inBracket.bands
      : groupByBand(unpulled);
  const [, band] = groups[Math.floor(rng() * groups.length)];
  const candidate = band[Math.floor(rng() * band.length)];

  return {
    ok: true,
    bracketIndex,
    bracket: rows[bracketIndex],
    candidate,
    eligibleInBracket: unpulled.length,
    repeatedBracket,
  };
}
