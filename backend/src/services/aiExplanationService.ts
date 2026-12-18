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
import type { AiResult } from '../ai/types';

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
