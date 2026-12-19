/**
 * Plain-language explanations of a prediction.
 *
 * Every explanation goes through the AI layer in `src/ai`: the numbers come
 * from the prediction row, a model (when one is configured) may only word and
 * cite them, and its sentences are checked before they are returned. With no
 * provider, or when a model's answer does not survive the checks, the text is
 * written deterministically from the same evidence.
 */
import { getDefaultAiRuntime } from '../ai/defaultRuntime';
import { AiRuntime, runAiTask } from '../ai/runner';
import {
  buildPredictionExplanationTask,
  PredictionExplanationInput,
} from '../ai/tasks/predictionExplanation';
import { toIsoDay } from '../ai/facts';
import {
  explainMove,
  MoveEvent,
  PriceMoveInput,
  WHY_MOVED_RULES,
  WhyMovedResult,
} from '../ai/tasks/whyMoved';
import type { AiResult } from '../ai/types';
import { ExternalSignal, getExternalSignalsForCardInWindow } from './externalSignalService';
import { LEAN_THRESHOLD } from './scrapers/signalHygiene';

const DAY_MS = 24 * 60 * 60 * 1000;

export interface ExplanationContext {
  cardName: string;
  setName: string;
  currentPrice: number | null;
  category: string;
  rarity?: string;
  predictedReturns: {
    d7: number | null;
    d30: number | null;
    d90: number | null;
  };
  confidence: number | null;
  riskScore: number | null;
  /** JSON array of the outside items stored with the prediction. */
  externalSignals: string;
  setAgeDays: number | null;
  /** Catalog id and priced variant, when the caller has them. */
  cardId?: string;
  variant?: string;
}

/**
 * Marks text whose wording came from a model and passed validation. The old
 * `[AI] ` marker is deliberately not recognised: rows written before the
 * checks existed are regenerated instead of being served as cached.
 */
export const VALIDATED_AI_PREFIX = '[AI checked] ';

function toInput(ctx: ExplanationContext): PredictionExplanationInput {
  return {
    cardId: ctx.cardId,
    cardName: ctx.cardName,
    setName: ctx.setName,
    rarity: ctx.rarity,
    variant: ctx.variant,
    currentPrice: ctx.currentPrice,
    category: ctx.category,
    predictedReturns: ctx.predictedReturns,
    confidence: ctx.confidence,
    riskScore: ctx.riskScore,
    externalSignals: ctx.externalSignals,
    setAgeDays: ctx.setAgeDays,
  };
}

/**
 * The structured explanation: display text, the claims with the evidence each
 * one cites, which path wrote it (`model` or `deterministic`) and why.
 */
export function explainPrediction(
  ctx: ExplanationContext,
  runtime: AiRuntime = getDefaultAiRuntime()
): Promise<AiResult> {
  return runAiTask(buildPredictionExplanationTask(toInput(ctx)), runtime);
}

/**
 * The explanation as one string. Model-worded text carries
 * `VALIDATED_AI_PREFIX`; deterministic text carries no marker, so callers that
 * cache "AI" rows never mistake it for one. Never rejects for a missing key or
 * a provider outage.
 */
export async function generateAiExplanation(
  ctx: ExplanationContext,
  runtime: AiRuntime = getDefaultAiRuntime()
): Promise<string> {
  const result = await explainPrediction(ctx, runtime);
  return result.mode === 'model' ? `${VALIDATED_AI_PREFIX}${result.text}` : result.text;
}

export function isAiExplanation(explanation: string): boolean {
  return explanation.startsWith(VALIDATED_AI_PREFIX);
}

const MOVE_EVENT_LABELS: Record<string, string> = {
  tournament_meta: 'Tournament item',
  ban_list: 'Regulation item',
  reprint: 'Reprint item',
  upcoming_set: 'Upcoming set item',
  set_release: 'Set release item',
  manipulation: 'Unusual price activity item',
  character_hype: 'Community item',
};

/**
 * Stored stories as "why did this move" events. Only a date the source gave
 * counts as when it happened; repeated or copied chatter carries no lean; a
 * story whose own sources disagree is mixed.
 */
export function moveEventsFromSignals(signals: ExternalSignal[]): MoveEvent[] {
  return signals.map((signal) => {
    const score = Number.isFinite(signal.sentiment) ? signal.sentiment : 0;
    const stance: MoveEvent['stance'] = signal.repetition
      ? 'neutral'
      : (signal.positiveSources ?? 0) > 0 && (signal.negativeSources ?? 0) > 0
        ? 'mixed'
        : score >= LEAN_THRESHOLD
          ? 'positive'
          : score <= -LEAN_THRESHOLD
            ? 'negative'
            : 'neutral';
    return {
      label: MOVE_EVENT_LABELS[signal.type] ?? 'News item',
      title: signal.title ?? '',
      occurredAt: signal.publishedAt ?? null,
      stance,
      url: signal.sourceUrl ?? null,
    };
  });
}

/**
 * "Why did this card move between two dates?" The prices, and any set median,
 * observation count or listing counts, come from the caller's calculators;
 * the outside stories on file for the card are added here. Measured drivers
 * and contemporaneous items stay separate, and the answer can be "we don't know".
 */
export async function explainCardMove(
  input: Omit<PriceMoveInput, 'events'>,
  runtime: AiRuntime = getDefaultAiRuntime()
): Promise<WhyMovedResult> {
  const fromDay = toIsoDay(input.from.date);
  const toDay = toIsoDay(input.to.date);
  if (!fromDay || !toDay) throw new RangeError('A price move needs valid dates');
  const windowStart = new Date(
    Date.parse(`${fromDay}T00:00:00Z`) - WHY_MOVED_RULES.eventLeadDays * DAY_MS
  )
    .toISOString()
    .slice(0, 10);
  const signals = await getExternalSignalsForCardInWindow(input.cardId, windowStart, toDay);
  return explainMove({ ...input, events: moveEventsFromSignals(signals) }, runtime);
}
