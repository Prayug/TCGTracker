/**
 * Money Flow: cohort statistics over the same compared series the mover lists
 * rank. The aggregate is precomputed and stored; a request reads the last
 * complete version and, when a recheck is due, a new one is built in the
 * background while the previous one keeps being served.
 */

import crypto from 'crypto';
import { performance } from 'perf_hooks';
import {
  MONEY_FLOW_PSA10_MIN_PRICE,
  MONEY_FLOW_RAW_MIN_PRICE,
  classifyMoneyFlowEra,
  detectSpecialCohorts,
  isMoneyFlowRelevantPrint,
  normalizeMoneyFlowDays,
  type MoneyFlowFinish,
  type MoneyFlowWindowDays,
} from '@tcgtracker/shared';
import { logger } from '../utils/logger';
import { isOnePieceCatalogId } from './onePieceCatalogId';
import {
  buildMoneyFlowFromTagged,
  type MoneyFlowOverview,
  type MoneyFlowOverviewExclusions,
  type TaggedMover,
} from './moneyFlowAggregate';
import { fillMoneyFlowPayloadImages } from './moneyFlowImages';
import { pokemonPsa10Feed, pokemonRawFeed, type MoverFeed } from './moverFeeds';
import {
  MOVER_ALGO_VERSION,
  MOVER_CHECK_TTL_MS,
  buildMarketStatus,
  isMarketCheckDue,
  loadStoredSummary,
  marketInvalidationSeq,
  moverStatusOf,
  peekMoversSummary,
  refreshMoverWindow,
  saveStoredSummary,
  warmMoverSummaries,
  type MoverMarketStatus,
  type MoverMember,
  type MoverStatus,
  type MoversSummary,
} from './moverSummaryService';

export type {
  MoneyFlowMember,
  MoneyFlowOverview,
  MoneyFlowOverviewExclusions,
  TaggedMover,
} from './moneyFlowAggregate';
export { buildMoneyFlowFromTagged } from './moneyFlowAggregate';

// flow-5: member rows name their raw finish, a capped list keeps each side's
// percent leaders, and the payload counts what the overview itself left out;
// older stored payloads are rebuilt.
const FLOW_VERSION = `flow-5/${MOVER_ALGO_VERSION}`;
const FIRST_WAIT_MS = 2500;
const REFRESH_RETRY_MS = 60 * 1000;

export interface MoneyFlowMarket {
  status: MoverStatus;
  /** State of each price basis behind the overview, with its own dates and counts. */
  bases: { raw: MoverMarketStatus | null; psa10: MoverMarketStatus | null };
  dataVersion: string | null;
  computedAt: string | null;
  computeMs: number | null;
  refresh: { inProgress: boolean; retryAfterMs: number | null };
}

/** The overview payload, or only its state while there is nothing to show yet. */
export type MoneyFlowEnvelope =
  | (MoneyFlowOverview & { game: string; market: MoneyFlowMarket })
  | { days: number; game: string; date: null; market: MoneyFlowMarket };

export interface MoneyFlowDeps {
  now: () => Date;
  firstWaitMs?: number;
}

const defaultDeps: MoneyFlowDeps = { now: () => new Date() };

interface StoredFlow {
  flow: MoneyFlowOverview;
  dataVersion: string;
  computeMs: number;
}

interface FlowEntry extends StoredFlow {
  checkedAtMs: number;
  seq: number;
}

const memory = new Map<number, FlowEntry>();
const inFlight = new Map<number, Promise<FlowEntry>>();

export function resetMoneyFlowForTests(): void {
  memory.clear();
  inFlight.clear();
}

/** Resolves once no overview build is running. */
export async function moneyFlowIdle(): Promise<void> {
  while (inFlight.size > 0) {
    await Promise.allSettled([...inFlight.values()]);
  }
}

function flowKey(windowDays: number): string {
  return `money_flow:pokemon:all:${windowDays}`;
}

function toTagged(member: MoverMember, finish: MoneyFlowFinish): TaggedMover {
  const info = member.info;
  const productName = info?.productName || member.meta.productName || member.cardId || member.key;
  const setName = info?.setName || member.meta.groupName || null;
  const era = classifyMoneyFlowEra({ id: info?.setId ?? null, name: setName });
  const specials = detectSpecialCohorts({ name: productName, rarity: info?.rarity ?? null, era });
  return {
    changePercent: member.changePercent,
    currentPrice: member.currentPrice,
    previousPrice: member.previousPrice,
    dollarMove: member.currentPrice - member.previousPrice,
    era,
    finish,
    specials,
    uniqueIdentifier: member.key,
    variant: finish === 'raw' ? (member.meta.subTypeName ?? null) : null,
    exemplar: {
      productName,
      changePercent: member.changePercent,
      currentPrice: member.currentPrice,
      previousPrice: member.previousPrice,
      imageSmall: info?.imageSmall ?? null,
      imageLarge: info?.imageLarge ?? null,
      cardId: info?.cardId ?? member.cardId,
      setId: info?.setId ?? null,
      setName,
      rarity: info?.rarity ?? null,
      finish,
    },
  };
}

/** One PSA 10 series per card: the finish with the largest dollar move. */
export function collapseSlabMembers(members: MoverMember[]): MoverMember[] {
  const best = new Map<string, MoverMember>();
  for (const member of members) {
    const id = member.cardId ?? member.key;
    const held = best.get(id);
    const move = Math.abs(member.currentPrice - member.previousPrice);
    if (!held || move > Math.abs(held.currentPrice - held.previousPrice)) best.set(id, member);
  }
  return [...best.values()];
}

/**
 * The overview's segments are Pokémon eras, so another game's print is set
 * aside and counted rather than mixed in. The PSA 10 feed already skips One
 * Piece catalog ids; this is the overview's own guard and count.
 */
export function splitOtherGame(members: MoverMember[]): { kept: MoverMember[]; dropped: number } {
  const kept = members.filter((m) => !isOnePieceCatalogId(m.cardId ?? m.key));
  return { kept, dropped: members.length - kept.length };
}

/**
 * What the overview itself left out of the compared series, counted exactly:
 * a series the mover summary compared but the overview does not list is under
 * the overview floor at either end (members are taken at that floor).
 */
export function overviewExclusions(
  raw: { summary: Pick<MoversSummary, 'counts'>; members: MoverMember[] | null },
  slab: { summary: Pick<MoversSummary, 'counts'>; members: MoverMember[] | null },
  slabKept: number,
  slabCollapsed: number,
  universe: { tagged: number; counted: number }
): MoneyFlowOverviewExclusions {
  const below = (side: typeof raw) =>
    Math.max(0, side.summary.counts.denominator - (side.members?.length ?? 0));
  return {
    belowFloor: { raw: below(raw), psa10: below(slab) },
    slabFinishesMerged: Math.max(0, slabKept - slabCollapsed),
    duplicates: Math.max(0, universe.tagged - universe.counted),
  };
}

async function buildFlow(windowDays: MoneyFlowWindowDays, deps: MoneyFlowDeps): Promise<FlowEntry> {
  const started = performance.now();
  const seq = marketInvalidationSeq();
  const [raw, slab] = [
    await refreshMoverWindow(pokemonRawFeed, windowDays, deps, {
      memberFloorCents: Math.round(MONEY_FLOW_RAW_MIN_PRICE * 100),
    }),
    await refreshMoverWindow(pokemonPsa10Feed, windowDays, deps, {
      memberFloorCents: Math.round(MONEY_FLOW_PSA10_MIN_PRICE * 100),
    }),
  ];
  const dataVersion = crypto
    .createHash('sha1')
    .update(`${FLOW_VERSION}|${raw.summary.dataVersion}|${slab.summary.dataVersion}`)
    .digest('hex')
    .slice(0, 16);

  const previous = memory.get(windowDays);
  if (previous && previous.dataVersion === dataVersion) {
    const kept: FlowEntry = { ...previous, checkedAtMs: deps.now().getTime(), seq };
    memory.set(windowDays, kept);
    return kept;
  }

  const rawSplit = splitOtherGame(raw.members ?? []);
  const slabSplit = splitOtherGame(slab.members ?? []);
  const rawTagged = rawSplit.kept.map((m) => toTagged(m, 'raw'));
  const slabCollapsed = collapseSlabMembers(slabSplit.kept);
  const slabTagged = slabCollapsed.map((m) => toTagged(m, 'psa10'));
  const beforeFilter = rawTagged.length + slabTagged.length;
  const tagged = [...rawTagged, ...slabTagged].filter((m) =>
    isMoneyFlowRelevantPrint({
      rarity: m.exemplar.rarity,
      name: m.exemplar.productName,
      currentPrice: m.currentPrice,
      finish: m.finish,
    })
  );
  const filteredOutCount = Math.max(0, beforeFilter - tagged.length);

  const asOfDate = raw.summary.asOfDate || slab.summary.asOfDate;
  const built = buildMoneyFlowFromTagged(
    windowDays,
    tagged,
    asOfDate,
    filteredOutCount,
    deps.now().toISOString()
  );
  const flow: MoneyFlowOverview = {
    ...built,
    otherGameExcluded: rawSplit.dropped + slabSplit.dropped,
    overviewExcluded: overviewExclusions(raw, slab, slabSplit.kept.length, slabCollapsed.length, {
      tagged: tagged.length,
      counted: built.membersTotal,
    }),
  };
  await fillMoneyFlowPayloadImages(flow);

  const computeMs = Math.round(performance.now() - started);
  const entry: FlowEntry = {
    flow,
    dataVersion,
    computeMs,
    checkedAtMs: deps.now().getTime(),
    seq,
  };
  memory.set(windowDays, entry);
  await saveStoredSummary({
    key: flowKey(windowDays),
    kind: 'money_flow',
    game: 'pokemon',
    basis: 'all',
    days: windowDays,
    algoVersion: FLOW_VERSION,
    dataVersion,
    asOfDate,
    computedAt: flow.generatedAt,
    computeMs,
    payload: { flow, dataVersion, computeMs } satisfies StoredFlow,
  });
  logger.info(
    `Money flow ${windowDays}d: ${flow.summary.trackedCount} prints (${filteredOutCount} bulk dropped) in ${computeMs}ms`
  );
  return entry;
}

function refreshFlow(windowDays: MoneyFlowWindowDays, deps: MoneyFlowDeps): Promise<FlowEntry> {
  const running = inFlight.get(windowDays);
  if (running) return running;
  const job = buildFlow(windowDays, deps).finally(() => {
    inFlight.delete(windowDays);
  });
  inFlight.set(windowDays, job);
  return job;
}

async function currentFlow(windowDays: number): Promise<FlowEntry | null> {
  const hit = memory.get(windowDays);
  if (hit) return hit;
  const stored = await loadStoredSummary<StoredFlow>(flowKey(windowDays), FLOW_VERSION);
  if (!stored?.payload?.flow) return null;
  const entry: FlowEntry = { ...stored.payload, checkedAtMs: 0, seq: 0 };
  memory.set(windowDays, entry);
  return entry;
}

function worstStatus(
  bases: Array<{ status: MoverMarketStatus | null; summary: MoversSummary | null }>
): MoverStatus {
  const present = bases.filter((b) => b.status && b.summary);
  if (present.length === 0) return 'computing';
  const contributing = present.filter((b) => (b.summary as MoversSummary).counts.denominator > 0);
  if (contributing.length === 0) return (present[0].status as MoverMarketStatus).status;
  const stale = contributing.some(
    (b) => (b.status as MoverMarketStatus).freshness.state === 'stale'
  );
  const partial =
    contributing.length < bases.length ||
    contributing.some((b) => (b.status as MoverMarketStatus).coverage === 'partial');
  const anyMovers = contributing.some((b) => (b.summary as MoversSummary).outcome === 'movers');
  if (!anyMovers) {
    const outcome = (contributing[0].summary as MoversSummary).outcome;
    return moverStatusOf(outcome, stale ? 'stale' : 'current', partial ? 'partial' : 'complete');
  }
  return stale ? 'stale' : partial ? 'partial' : 'healthy';
}

async function marketBlock(
  windowDays: number,
  entry: FlowEntry | null,
  now: Date,
  refreshInProgress: boolean
): Promise<MoneyFlowMarket> {
  const describe = async (feed: MoverFeed) => {
    const summary = await peekMoversSummary(feed, windowDays);
    return {
      summary,
      status: summary
        ? buildMarketStatus(feed, windowDays, summary, now, { refreshInProgress })
        : null,
    };
  };
  const raw = await describe(pokemonRawFeed);
  const psa10 = await describe(pokemonPsa10Feed);
  return {
    status: entry ? worstStatus([raw, psa10]) : 'computing',
    bases: { raw: raw.status, psa10: psa10.status },
    dataVersion: entry?.dataVersion ?? null,
    computedAt: entry?.flow.generatedAt ?? null,
    computeMs: entry?.computeMs ?? null,
    refresh: { inProgress: refreshInProgress, retryAfterMs: entry ? null : 3000 },
  };
}

function unsupportedMarket(): MoneyFlowMarket {
  return {
    status: 'unsupported',
    bases: { raw: null, psa10: null },
    dataVersion: null,
    computedAt: null,
    computeMs: null,
    refresh: { inProgress: false, retryAfterMs: null },
  };
}

/**
 * Market overview for a window. `game` other than Pokémon is answered as
 * unsupported: the era and finish cohorts are Pokémon's.
 */
export async function getMoneyFlow(
  days: number,
  options: { game?: string } = {},
  deps: MoneyFlowDeps = defaultDeps
): Promise<MoneyFlowEnvelope> {
  const windowDays = normalizeMoneyFlowDays(days);
  const game = options.game ?? 'pokemon';
  const now = deps.now();
  if (game !== 'pokemon') {
    return { days: windowDays, game, date: null, market: unsupportedMarket() };
  }

  const entry = await currentFlow(windowDays);
  if (entry) {
    if (isMarketCheckDue(entry.checkedAtMs, entry.seq, now.getTime())) {
      refreshFlow(windowDays, deps).catch((err) => {
        logger.error('Money flow refresh failed', { error: (err as Error).message });
        entry.checkedAtMs = deps.now().getTime() - MOVER_CHECK_TTL_MS + REFRESH_RETRY_MS;
        entry.seq = marketInvalidationSeq();
      });
    }
    const market = await marketBlock(windowDays, entry, now, inFlight.has(windowDays));
    return { ...entry.flow, game, market };
  }

  const job = refreshFlow(windowDays, deps);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), deps.firstWaitMs ?? FIRST_WAIT_MS);
  });
  try {
    const done = await Promise.race([job, timeout]);
    if (done) {
      const market = await marketBlock(windowDays, done, deps.now(), false);
      return { ...done.flow, game, market };
    }
  } finally {
    if (timer) clearTimeout(timer);
  }
  job.catch((err) => {
    logger.error('Money flow computation failed', { error: (err as Error).message });
  });
  return {
    days: windowDays,
    game,
    date: null,
    market: await marketBlock(windowDays, null, now, true),
  };
}

/** Build every overview window that is missing or due. Call after ingest and at boot. */
export async function warmMoneyFlow(deps: MoneyFlowDeps = defaultDeps): Promise<void> {
  for (const windowDays of [7, 30, 90] as const) {
    const entry = await currentFlow(windowDays);
    if (entry && !isMarketCheckDue(entry.checkedAtMs, entry.seq, deps.now().getTime())) continue;
    try {
      await refreshFlow(windowDays, deps);
    } catch (err) {
      logger.error('Money flow warm-up failed', { windowDays, error: (err as Error).message });
    }
  }
}

let marketWarmUp: Promise<void> | null = null;

/**
 * Build every mover window and overview this process has not built yet, once,
 * in the background and one at a time. The first reader of any market endpoint
 * starts it, so the other windows are ready before anyone opens them; a reader
 * never waits on it. Returns the single run so callers that must can await it.
 */
export function ensureMarketWarm(): Promise<void> {
  if (!marketWarmUp) {
    marketWarmUp = (async () => {
      await warmMoverSummaries();
      await warmMoneyFlow();
    })().catch((err) => {
      logger.error('Market warm-up failed', { error: (err as Error).message });
    });
  }
  return marketWarmUp;
}

export function resetMarketWarmForTests(): void {
  marketWarmUp = null;
}
