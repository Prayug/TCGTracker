/**
 * Portfolio history from the records a collector actually has.
 *
 * Each day's value is the copies held at the end of that day (from the lot's
 * acquired date and its dated sales) times the mark observed for that exact
 * print on or before that day. A mark older than `maxStaleDays` is not used,
 * and nothing is ever interpolated between observations or read from a later
 * date: a copy with no usable mark on a day is unmarked that day and is
 * reported as coverage, not valued.
 *
 * The change between two days is split exactly (integer cents):
 *   value(d) - value(d-1) = acquisitions - exits + market movement + coverage
 * where acquisitions and exits are the marked value of copies that arrived or
 * left, market movement is the mark change on copies held on both days, and
 * coverage is value that appeared or disappeared because a held copy gained
 * or lost a usable mark. Cash flows (deposits, sale proceeds, fees, realized
 * results) are reported beside it from the lot records.
 */
import type { CostBasis, VaultGame, VaultGrade, VaultLotSale } from '@tcgtracker/shared';

export interface HistoryLot {
  lotId: string;
  game: VaultGame;
  cardId: string;
  cardName: string;
  variant: string | null;
  condition: string;
  quantity: number;
  cost: CostBasis;
  acquiredAt: string | null;
  createdAt: string;
  deletedAt: string | null;
  grade: VaultGrade | null;
  card: Record<string, unknown> | null;
  sales: Pick<
    VaultLotSale,
    'quantity' | 'unitPriceCents' | 'feesCents' | 'soldAt' | 'realizedCents' | 'voidedAt'
  >[];
}

export interface MarkPoint {
  day: string;
  cents: number;
}

/** Observed marks per mark key, ascending by day. */
export type MarkTable = ReadonlyMap<string, readonly MarkPoint[]>;

export interface HistoryFlows {
  /** Known cost of copies acquired (cash in). */
  depositsCents: number;
  /** Cost recorded but not verified (legacy imports). */
  unverifiedDepositsCents: number;
  /** Copies acquired with no recorded cost. */
  unknownCostCopies: number;
  acquiredCopies: number;
  /** Marked value of copies that arrived. */
  acquisitionsCents: number;
  soldCopies: number;
  /** Marked value of copies that left (at their last mark). */
  exitsCents: number;
  proceedsCents: number;
  feesCents: number;
  /** Sum of realized results that are known. */
  realizedCents: number;
  /** Sales whose result is unknown because the lot's cost is not known. */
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
  /** First day in the window on which any held copy had a usable mark. */
  firstMarkedDay: string | null;
  /** Copies that can never be marked from dated history (slabs, played copies, unsupported prints). */
  unmarkableCopies: number;
  /** Lots with no acquired date: they count from the day they were recorded. */
  undatedLots: number;
  /** Deleted lots are left out entirely. */
  deletedLots: number;
}

export interface HistoryOptions {
  from: string;
  to: string;
  maxStaleDays?: number;
  markKeyOf?: (lot: HistoryLot) => string | null;
}

export const DEFAULT_MAX_STALE_DAYS = 7;
const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function dayOf(value: string): string {
  return value.slice(0, 10);
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

const PLAYED = new Set([
  'lp',
  'mp',
  'hp',
  'dmg',
  'lightlyplayed',
  'moderatelyplayed',
  'heavilyplayed',
  'damaged',
  'played',
]);

/**
 * The dated series a lot is marked from: raw Near Mint copies of one print,
 * by exact finish (Pokémon) or exact catalog printing (One Piece). Slabs and
 * played copies are never marked at the raw Near Mint price, and the dated
 * series holds nothing else. A One Piece image id (OP05-119) names several
 * printings, so only a catalog id is marked.
 */
export function defaultMarkKey(lot: HistoryLot): string | null {
  if (lot.grade !== null) return null;
  if (PLAYED.has(lot.condition.toLowerCase().replace(/[^a-z]/g, ''))) return null;
  if (lot.game === 'onepiece') return lot.cardId.includes('::') ? `onepiece|${lot.cardId}` : null;
  return `pokemon|${lot.cardId}|${lot.variant ?? ''}`;
}

/** Latest observation on or before `day`, if it is recent enough. Never a later one. */
export function markOn(
  series: readonly MarkPoint[] | undefined,
  day: string,
  maxStaleDays: number
): number | null {
  if (!series || series.length === 0) return null;
  let lo = 0;
  let hi = series.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (series[mid].day <= day) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  if (found < 0) return null;
  const point = series[found];
  return daysBetween(point.day, day) <= maxStaleDays ? point.cents : null;
}

function emptyFlows(): HistoryFlows {
  return {
    depositsCents: 0,
    unverifiedDepositsCents: 0,
    unknownCostCopies: 0,
    acquiredCopies: 0,
    acquisitionsCents: 0,
    soldCopies: 0,
    exitsCents: 0,
    proceedsCents: 0,
    feesCents: 0,
    realizedCents: 0,
    unknownRealizedSales: 0,
    movementCents: 0,
    coverageCents: 0,
  };
}

const FLOW_KEYS = Object.keys(emptyFlows()) as (keyof HistoryFlows)[];

function addFlows(into: HistoryFlows, from: HistoryFlows): void {
  for (const key of FLOW_KEYS) into[key] += from[key];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function setOf(lot: HistoryLot): Record<string, unknown> | null {
  const set = lot.card?.set;
  return set && typeof set === 'object' ? (set as Record<string, unknown>) : null;
}

/** Group key and label for one attribution dimension. */
export function attributionOf(lot: HistoryLot, dim: AttributionDimension): [string, string] {
  const set = setOf(lot);
  if (dim === 'card') {
    const finish = lot.variant ? ` (${lot.variant})` : '';
    return [`${lot.game}|${lot.cardId}|${lot.variant ?? ''}`, `${lot.cardName}${finish}`];
  }
  if (dim === 'set') {
    const name = text(set?.name);
    const id = text(set?.id) ?? name;
    return id ? [`${lot.game}|${id}`, name ?? id] : ['unknown', 'Set not recorded'];
  }
  if (dim === 'era') {
    const series = text(set?.series);
    if (series) return [`series|${series}`, series];
    const released = text(set?.releaseDate) ?? text(lot.card?.releaseDate);
    const year = released ? /(\d{4})/.exec(released)?.[1] : undefined;
    return year ? [`year|${year}`, `Released ${year}`] : ['unknown', 'Era not recorded'];
  }
  const language =
    text(lot.card?.language) ??
    text(lot.card?.lang) ??
    (lot.game === 'onepiece' ? null : /^jp[-_]|[-_]ja$/i.test(lot.cardId) ? 'Japanese' : null);
  if (language) {
    const named = LANGUAGE_NAME[language.toLowerCase()] ?? language;
    return [named.toLowerCase(), named];
  }
  return lot.game === 'pokemon' ? ['english', 'English'] : ['unknown', 'Language not recorded'];
}

const LANGUAGE_NAME: Record<string, string> = { ja: 'Japanese', jp: 'Japanese', en: 'English' };

interface PreparedLot {
  lot: HistoryLot;
  heldFrom: string;
  originalCopies: number;
  sales: { day: string; quantity: number; sale: HistoryLot['sales'][number] }[];
  series: readonly MarkPoint[] | undefined;
  markable: boolean;
  groups: Record<AttributionDimension, AttributionRow>;
}

function qtyOn(p: PreparedLot, day: string): number {
  if (day < p.heldFrom) return 0;
  let q = p.lot.quantity;
  for (const s of p.sales) if (s.day > day) q += s.quantity;
  return q;
}

/**
 * Reconstruct daily value and its decomposition for `from`..`to` (inclusive).
 * `marks` holds observed marks by mark key; see `defaultMarkKey`.
 */
export function computePortfolioHistory(
  lots: readonly HistoryLot[],
  marks: MarkTable,
  options: HistoryOptions
): PortfolioHistory {
  const { from, to } = options;
  if (!DAY_RE.test(from) || !DAY_RE.test(to) || from > to) {
    throw new RangeError('from and to must be YYYY-MM-DD with from <= to');
  }
  const maxStale = options.maxStaleDays ?? DEFAULT_MAX_STALE_DAYS;
  const markKeyOf = options.markKeyOf ?? defaultMarkKey;
  const dims: AttributionDimension[] = ['card', 'set', 'era', 'language'];
  const rows: Record<AttributionDimension, Map<string, AttributionRow>> = {
    card: new Map(),
    set: new Map(),
    era: new Map(),
    language: new Map(),
  };

  let undatedLots = 0;
  let deletedLots = 0;
  const prepared: PreparedLot[] = [];
  for (const lot of lots) {
    if (lot.deletedAt !== null) {
      deletedLots += 1;
      continue;
    }
    if (!lot.acquiredAt) undatedLots += 1;
    const sales = lot.sales
      .filter((s) => s.voidedAt === null && s.quantity > 0)
      .map((sale) => ({ day: dayOf(sale.soldAt), quantity: sale.quantity, sale }));
    const key = markKeyOf(lot);
    const groups = {} as Record<AttributionDimension, AttributionRow>;
    for (const dim of dims) {
      const [k, label] = attributionOf(lot, dim);
      let row = rows[dim].get(k);
      if (!row) {
        row = {
          key: k,
          label,
          startValueCents: 0,
          endValueCents: 0,
          heldCopies: 0,
          markedCopies: 0,
          ...emptyFlows(),
        };
        rows[dim].set(k, row);
      }
      groups[dim] = row;
    }
    prepared.push({
      lot,
      heldFrom: dayOf(lot.acquiredAt ?? lot.createdAt),
      originalCopies: lot.quantity + sales.reduce((n, s) => n + s.quantity, 0),
      sales,
      series: key === null ? undefined : marks.get(key),
      markable: key !== null,
      groups,
    });
  }

  const days: HistoryDay[] = [];
  const totals = emptyFlows();
  let firstMarkedDay: string | null = null;
  let unmarkableCopies = 0;

  const startDay = (() => {
    let valueCents = 0;
    let heldCopies = 0;
    let markedCopies = 0;
    for (const p of prepared) {
      const q = qtyOn(p, from);
      const m = markOn(p.series, from, maxStale);
      heldCopies += q;
      if (q > 0 && m !== null) {
        markedCopies += q;
        valueCents += q * m;
        for (const dim of dims) p.groups[dim].startValueCents += q * m;
      }
    }
    return { day: from, valueCents, heldCopies, markedCopies, ...emptyFlows() };
  })();
  days.push(startDay);
  if (startDay.markedCopies > 0) firstMarkedDay = from;

  for (let day = addDays(from, 1); day <= to; day = addDays(day, 1)) {
    const prev = addDays(day, -1);
    const today: HistoryDay = {
      day,
      valueCents: 0,
      heldCopies: 0,
      markedCopies: 0,
      ...emptyFlows(),
    };
    for (const p of prepared) {
      const q0 = qtyOn(p, prev);
      const q1 = qtyOn(p, day);
      const m0 = q0 > 0 ? markOn(p.series, prev, maxStale) : null;
      const m1 = q1 > 0 ? markOn(p.series, day, maxStale) : null;
      const f = emptyFlows();
      const held = Math.min(q0, q1);
      const added = Math.max(0, q1 - q0);
      const removed = Math.max(0, q0 - q1);
      if (held > 0) {
        if (m0 !== null && m1 !== null) f.movementCents += held * (m1 - m0);
        else if (m1 !== null) f.coverageCents += held * m1;
        else if (m0 !== null) f.coverageCents -= held * m0;
      }
      if (added > 0 && m1 !== null) f.acquisitionsCents += added * m1;
      if (removed > 0 && m0 !== null) f.exitsCents += removed * m0;
      if (day === p.heldFrom) {
        f.acquiredCopies += p.originalCopies;
        const cost = p.lot.cost;
        if (cost.state === 'known') f.depositsCents += cost.unitCents * p.originalCopies;
        else if (cost.state === 'legacy_unverified')
          f.unverifiedDepositsCents += cost.unitCents * p.originalCopies;
        else f.unknownCostCopies += p.originalCopies;
      }
      for (const s of p.sales) {
        if (s.day !== day) continue;
        f.soldCopies += s.quantity;
        f.proceedsCents += s.quantity * s.sale.unitPriceCents;
        f.feesCents += s.sale.feesCents;
        if (s.sale.realizedCents === null) f.unknownRealizedSales += 1;
        else f.realizedCents += s.sale.realizedCents;
      }
      addFlows(today, f);
      for (const dim of dims) addFlows(p.groups[dim], f);
      today.heldCopies += q1;
      if (m1 !== null) {
        today.markedCopies += q1;
        today.valueCents += q1 * m1;
      }
    }
    if (firstMarkedDay === null && today.markedCopies > 0) firstMarkedDay = day;
    addFlows(totals, today);
    days.push(today);
  }

  for (const p of prepared) {
    const q = qtyOn(p, to);
    const m = q > 0 ? markOn(p.series, to, maxStale) : null;
    if (!p.markable) unmarkableCopies += q;
    for (const dim of dims) {
      p.groups[dim].heldCopies += q;
      if (m !== null) {
        p.groups[dim].markedCopies += q;
        p.groups[dim].endValueCents += q * m;
      }
    }
  }

  const end = days[days.length - 1];
  const byChange = (a: AttributionRow, b: AttributionRow) =>
    Math.abs(b.endValueCents - b.startValueCents) - Math.abs(a.endValueCents - a.startValueCents) ||
    b.endValueCents - a.endValueCents ||
    a.label.localeCompare(b.label);
  return {
    from,
    to,
    maxStaleDays: maxStale,
    days,
    totals: { ...totals, startValueCents: startDay.valueCents, endValueCents: end.valueCents },
    attribution: {
      card: [...rows.card.values()].sort(byChange),
      set: [...rows.set.values()].sort(byChange),
      era: [...rows.era.values()].sort(byChange),
      language: [...rows.language.values()].sort(byChange),
    },
    firstMarkedDay,
    unmarkableCopies,
    undatedLots,
    deletedLots,
  };
}
