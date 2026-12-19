/**
 * "Why does this card have this rating?"
 *
 * The inputs are the prediction row's own numbers plus whatever outside items
 * were on file when it was computed. Only public market data is involved, so
 * results are shared across accounts.
 */
import {
  compact,
  countFact,
  displayFact,
  labelFact,
  priceFactFromDollars,
  returnFact,
  scoreFact,
} from '../facts';
import { contestedGroups } from '../claimCheck';
import type { AiTaskSpec } from '../runner';
import type { Claim, EvidenceItem, Fact, Stance } from '../types';
import { sanitizeUntrusted } from '../untrusted';
import { sameStory } from '../../services/scrapers/signalHygiene';

export const PREDICTION_EXPLANATION_SCHEMA = 'prediction_explanation.v1';
const PROMPT_VERSION = 'prediction-explanation-1';

export interface PredictionExplanationInput {
  /** Catalog card id when the caller has it. */
  cardId?: string;
  cardName: string;
  setName: string;
  rarity?: string;
  /** Finish, edition or grade of the priced product, e.g. "Reverse Holofoil", "PSA 10". */
  variant?: string;
  /** Dollars. A missing or non-positive price is treated as unknown. */
  currentPrice: number | null;
  category: string;
  predictedReturns: { d7: number | null; d30: number | null; d90: number | null };
  confidence: number | null;
  riskScore: number | null;
  /** JSON array of the outside items stored with the prediction. Untrusted. */
  externalSignals: string;
  setAgeDays: number | null;
}

const CATEGORY_LABELS: Record<string, string> = {
  'strong-buy': 'Strong Buy',
  buy: 'Buy',
  recovery: 'Recovery Play',
  momentum: 'Momentum',
  speculative: 'Speculative',
  caution: 'Caution',
  stagnant: 'Stagnant',
  avoid: 'Avoid',
  downtrend: 'Downtrend',
};

interface SignalKind {
  /** How code describes the item. Never the item's own words. */
  title: string;
  noun: string;
  topics: string[];
}

const SIGNAL_KINDS: Record<string, SignalKind> = {
  tournament_meta: {
    title: 'Tournament or competitive-play item on file',
    noun: 'tournament play',
    topics: ['tournament', 'tournaments', 'competitive', 'meta', 'play'],
  },
  ban_list: {
    title: 'Ban list or regulation item on file',
    noun: 'regulation',
    topics: ['ban', 'regulation', 'rotation', 'legal', 'errata'],
  },
  reprint: {
    title: 'Reprint item on file',
    noun: 'a possible reprint',
    topics: ['reprint', 'reprints', 'reprinted', 'supply'],
  },
  upcoming_set: {
    title: 'Upcoming set item on file',
    noun: 'an upcoming set',
    topics: ['set', 'release', 'upcoming'],
  },
  set_release: {
    title: 'Set release item on file',
    noun: 'a set release',
    topics: ['set', 'release', 'released'],
  },
  manipulation: {
    title: 'Unusual price activity item on file',
    noun: 'unusual price activity',
    topics: ['unusual', 'manipulation', 'activity', 'buyout'],
  },
  character_hype: {
    title: 'Community attention item on file',
    noun: 'community attention',
    topics: ['community', 'attention', 'hype', 'buzz', 'social'],
  },
};
const OTHER_SIGNAL: SignalKind = {
  title: 'News or video item on file',
  noun: 'news coverage',
  topics: ['news', 'coverage', 'video', 'videos', 'announcement'],
};

const MAX_SIGNALS = 4;

interface RawSignal {
  type?: unknown;
  sourceType?: unknown;
  title?: unknown;
  sentiment?: unknown;
  relevance?: unknown;
  publishedAt?: unknown;
  sourceUrl?: unknown;
  /** Set by ingestion when the story is copied chatter or one account repeating itself. */
  repetition?: unknown;
}

function parseSignals(raw: string): RawSignal[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry): entry is RawSignal => entry !== null && typeof entry === 'object'
    );
  } catch {
    return [];
  }
}

/** Stored sentiment is either -1..1 or -100..100 depending on the writer. */
function stanceOf(sentiment: unknown): Stance {
  if (typeof sentiment !== 'number' || !Number.isFinite(sentiment)) return 'neutral';
  const scaled = Math.abs(sentiment) <= 1 ? sentiment * 100 : sentiment;
  if (scaled >= 20) return 'positive';
  if (scaled <= -20) return 'negative';
  return 'neutral';
}

export function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null;
  } catch {
    return null;
  }
}

function signalEvidence(raw: string): EvidenceItem[] {
  const ranked = parseSignals(raw)
    .map((signal, order) => ({
      signal,
      order,
      relevance: typeof signal.relevance === 'number' ? signal.relevance : 0,
    }))
    .sort((a, b) => b.relevance - a.relevance || a.order - b.order)
    // The same story on file twice (older rows predate deduplication) is one item.
    .filter(({ signal }, i, all) => {
      const title = typeof signal.title === 'string' ? signal.title : '';
      return !all
        .slice(0, i)
        .some(
          (earlier) =>
            typeof earlier.signal.title === 'string' && sameStory(earlier.signal.title, title)
        );
    })
    .slice(0, MAX_SIGNALS);

  return ranked.map(({ signal }, index) => {
    const type = typeof signal.type === 'string' ? signal.type : '';
    const kind = SIGNAL_KINDS[type] ?? OTHER_SIGNAL;
    const text = sanitizeUntrusted(signal.title, 200);
    // Only a date the source gave. When we stored the item is not when it happened.
    const occurredAt = typeof signal.publishedAt === 'string' ? signal.publishedAt : null;
    return {
      id: `sig.${index + 1}`,
      source: 'external_signal',
      tags: ['context'],
      title: kind.title,
      facts: [],
      topics: kind.topics,
      // Repeated or copied chatter is not a voice, so it cannot lean either way.
      stance: signal.repetition === true ? 'neutral' : stanceOf(signal.sentiment),
      disagreementGroup: 'outside_signals',
      untrustedText: text.text || undefined,
      suspicious: text.suspicious,
      occurredAt,
      url: safeHttpUrl(signal.sourceUrl),
    } satisfies EvidenceItem;
  });
}

function signalNouns(items: EvidenceItem[]): string[] {
  const nouns: string[] = [];
  for (const item of items) {
    const kind =
      Object.values(SIGNAL_KINDS).find((entry) => entry.title === item.title) ?? OTHER_SIGNAL;
    if (!nouns.includes(kind.noun)) nouns.push(kind.noun);
  }
  return nouns;
}

function joinList(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
}

export function buildPredictionExplanationTask(input: PredictionExplanationInput): AiTaskSpec {
  const cardName = input.cardName.trim() || 'This card';
  const setName = input.setName.trim();
  const ratingLabel = CATEGORY_LABELS[input.category] ?? null;

  const subjectLabels = compact([cardName, setName || null, input.rarity, input.variant]);
  const subject = {
    id: input.cardId ?? `card:${slug(cardName)}:${slug(setName)}`,
    entity: { type: 'card' as const, id: input.cardId, labels: subjectLabels },
  };

  const rating = labelFact('rating', 'Rating', ratingLabel);
  const confidence = scoreFact('confidence', 'Model confidence score', input.confidence, 100);
  const risk = scoreFact('risk', 'Risk score', input.riskScore, 100);
  const price = priceFactFromDollars('current_price', 'Current market price', input.currentPrice);
  const horizons = [
    { key: 'd7', days: 7, value: input.predictedReturns.d7 },
    { key: 'd30', days: 30, value: input.predictedReturns.d30 },
    { key: 'd90', days: 90, value: input.predictedReturns.d90 },
  ]
    .map((h) => ({
      ...h,
      change: returnFact(
        `return_${h.key}`,
        `Central estimate of price change over ${h.days} days`,
        h.value
      ),
    }))
    .filter((h): h is typeof h & { change: NonNullable<typeof h.change> } => h.change !== null);
  const setAge =
    input.setAgeDays != null && input.setAgeDays >= 0
      ? countFact(
          'set_age_days',
          'Days since the set was released',
          Math.round(input.setAgeDays),
          'days'
        )
      : null;
  const signals = signalEvidence(input.externalSignals);
  const usableSignals = signals.filter((item) => !item.suspicious);

  const evidence: EvidenceItem[] = [];
  const ratingFacts: Fact[] = compact([rating, confidence, risk]);
  if (ratingFacts.length > 0) {
    evidence.push({
      id: 'calc.rating',
      source: 'calculator',
      tags: ['basis'],
      title: 'The rating and scores computed by the prediction model',
      facts: ratingFacts,
      topics: ['rating', 'rated', 'rates', 'confidence', 'risk', 'risky', 'score', 'scores'],
    });
  }
  if (price) {
    evidence.push({
      id: 'calc.price',
      source: 'market_data',
      tags: ['basis'],
      title: 'The market price the prediction was computed from',
      facts: [price],
      topics: ['price', 'priced', 'prices', 'costs', 'trades', 'trading'],
    });
  }
  if (horizons.length > 0) {
    evidence.push({
      id: 'calc.forecast',
      source: 'calculator',
      tags: ['basis', 'forecast'],
      title: "The prediction model's central estimates of price change",
      facts: horizons.flatMap((h) => [
        h.change,
        {
          kind: 'count',
          key: `horizon_${h.key}`,
          label: 'Horizon',
          value: h.days,
          unit: 'days',
        } as Fact,
      ]),
      topics: ['estimate', 'estimates', 'forecast', 'model', 'expects', 'expected', 'horizon'],
    });
  }
  if (setAge) {
    evidence.push({
      id: 'calc.set_age',
      source: 'market_data',
      tags: ['context'],
      title: 'How long the set has been on sale',
      facts: [setAge],
      topics: ['set', 'release', 'released', 'supply', 'print', 'packs', 'opened'],
    });
  }
  evidence.push({
    id: 'calc.signals',
    source: 'calculator',
    tags: ['context'],
    title: 'How many outside items (news, video, social, release calendars) were on file',
    facts: [
      {
        kind: 'count',
        key: 'signal_count',
        label: 'Outside items on file',
        value: usableSignals.length,
        unit: usableSignals.length === 1 ? 'item' : 'items',
      },
    ],
    topics: ['outside', 'items', 'item', 'signals', 'sources'],
  });
  evidence.push(...signals);

  const deterministic = (): Claim[] => {
    const claims: Claim[] = [];
    const scores = compact([
      confidence ? `confidence ${displayFact(confidence)}` : null,
      risk ? `risk ${displayFact(risk)}` : null,
    ]);
    const where = setName ? `${cardName} from ${setName}` : cardName;
    if (rating) {
      claims.push({
        text: `${where} is rated ${rating.value}${scores.length ? `, with ${joinList(scores)}` : ''}.`,
        evidence: ['calc.rating'],
        role: 'summary',
      });
    } else if (scores.length) {
      claims.push({
        text: `${where} has a model score of ${joinList(scores)}.`,
        evidence: ['calc.rating'],
        role: 'summary',
      });
    }
    if (price) {
      claims.push({
        text: `The market price on file is ${displayFact(price)}.`,
        evidence: ['calc.price'],
        role: 'context',
      });
    }
    if (horizons.length > 0) {
      const parts = horizons.map((h) => `${displayFact(h.change)} over ${h.days} days`);
      claims.push({
        text: `The model's central estimate is ${joinList(parts)}; an estimate can be wrong.`,
        evidence: ['calc.forecast'],
        role: 'summary',
      });
    }
    if (setAge) {
      claims.push({
        text: `Its set has been out for ${displayFact(setAge)}.`,
        evidence: ['calc.set_age'],
        role: 'context',
      });
    }
    if (usableSignals.length > 0) {
      const count = usableSignals.length;
      claims.push({
        text: `${count} outside ${count === 1 ? 'item is' : 'items are'} on file, about ${joinList(signalNouns(usableSignals))}; ${count === 1 ? 'it shares' : 'they share'} the timing and ${count === 1 ? 'is' : 'are'} not shown to have moved the price.`,
        evidence: ['calc.signals'],
        role: 'context',
      });
    }
    if (usableSignals.length === 0) {
      claims.push({
        text: 'No outside news, video or social items are on file for this card.',
        evidence: ['calc.signals'],
        role: 'context',
      });
    }
    return claims;
  };

  return {
    task: 'prediction_explanation',
    schemaVersion: PREDICTION_EXPLANATION_SCHEMA,
    promptVersion: PROMPT_VERSION,
    subject,
    evidence,
    brief:
      'In two or three sentences, tell a collector who is not technical why this card has its current rating. Lead with the rating and the estimates it rests on. Mention outside items only as context.',
    deterministic,
    notes: () => {
      const notes: string[] = [];
      if (contestedGroups(evidence).has('outside_signals')) {
        notes.push(
          'Outside sources on file lean in different directions, so they are not a settled read.'
        );
      }
      return notes;
    },
    minAcceptedClaims: 1,
    maxTokens: 350,
  };
}
