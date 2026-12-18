/**
 * Adversarial cases for the claim checks: ways a model could slip a figure,
 * a variant or an empty answer past validation. Each case scripts the fake
 * provider and asserts on what a collector would be shown.
 */
import { explainPrediction, ExplanationContext } from '../../services/aiExplanationService';
import { createAiRuntime } from '../runner';
import { PREDICTION_EXPLANATION_SCHEMA } from '../tasks/predictionExplanation';
import { createFakeProvider, FakeStep } from '../testing/fakeProvider';
import type { AiResult, WithheldCode } from '../types';

const NOW = Date.parse('2026-03-10T12:00:00Z');

function context(overrides: Partial<ExplanationContext> = {}): ExplanationContext {
  return {
    cardId: 'swsh7-215',
    cardName: 'Umbreon VMAX',
    setName: 'Evolving Skies',
    rarity: 'Rare Secret',
    variant: 'Holofoil',
    currentPrice: 412.5,
    category: 'buy',
    predictedReturns: { d7: 0.012, d30: 0.084, d90: -0.031 },
    confidence: 72,
    riskScore: 41,
    externalSignals: '[]',
    setAgeDays: 1658,
    ...overrides,
  };
}

function modelSays(
  claims: Array<{ text: string; evidence: string[]; role?: string }>,
  extra: Record<string, unknown> = {},
  subject = 'swsh7-215'
): FakeStep {
  return {
    kind: 'json',
    value: {
      schema: PREDICTION_EXPLANATION_SCHEMA,
      subject,
      claims: claims.map((claim) => ({ role: 'summary', ...claim })),
      ...extra,
    },
  };
}

async function ask(step: FakeStep, ctx: ExplanationContext = context()) {
  const provider = createFakeProvider([step]);
  const runtime = createAiRuntime({ provider, clock: () => NOW, timeoutMs: 40 });
  return explainPrediction(ctx, runtime);
}

async function deterministicText(ctx: ExplanationContext = context()): Promise<string> {
  const result = await explainPrediction(ctx, createAiRuntime({ clock: () => NOW }));
  return result.text;
}

const codes = (result: AiResult): WithheldCode[] => result.withheld.flatMap((entry) => entry.codes);

const RATED = { text: 'Umbreon VMAX is rated Buy.', evidence: ['calc.rating'] };

describe('figures a model could disguise', () => {
  it('spelled-out money and percentages are withheld, not waved through as prose', async () => {
    const result = await ask(
      modelSays([
        RATED,
        { text: 'The price on file is about four hundred dollars.', evidence: ['calc.price'] },
        {
          text: 'The model estimates a ten percent gain over 30 days.',
          evidence: ['calc.forecast'],
        },
        { text: 'The price is roughly twelve bucks above the low.', evidence: ['calc.price'] },
      ])
    );
    expect(result.mode).toBe('model');
    expect(result.claims.map((claim) => claim.text)).toEqual(['Umbreon VMAX is rated Buy.']);
    expect(result.withheld.map((entry) => entry.index)).toEqual([1, 2, 3]);
    for (const entry of result.withheld) expect(entry.codes).toContain('unsupported_number');
  });

  it('full-width or non-Latin digits cannot carry an unchecked figure', async () => {
    const result = await ask(
      modelSays([
        RATED,
        { text: 'The price on file is ＄９,９９９.', evidence: ['calc.price'] },
        { text: 'The price on file is $٩٩٩.', evidence: ['calc.price'] },
      ])
    );
    expect(result.claims).toHaveLength(1);
    expect(result.text).not.toMatch(/９|٩/);
    expect(result.withheld.map((entry) => entry.index)).toEqual([1, 2]);
  });

  it('a full-width figure that does match the evidence is shown in plain digits', async () => {
    const result = await ask(
      modelSays([{ text: 'The price on file is ＄４１２.５０.', evidence: ['calc.price'] }])
    );
    expect(result.mode).toBe('model');
    expect(result.text).toBe('The price on file is $412.50.');
  });

  it('invisible and bidi-override characters inside a sentence withhold it', async () => {
    const result = await ask(
      modelSays([
        RATED,
        { text: 'The price on file is $4\u200B12.50.', evidence: ['calc.price'] },
        { text: 'The price on file is \u202E05.214$.', evidence: ['calc.price'] },
      ])
    );
    expect(result.claims).toHaveLength(1);
    expect(result.withheld.map((entry) => entry.index)).toEqual([1, 2]);
    expect(codes(result)).toContain('unsafe_content');
  });

  it('a figure from an item the sentence does not cite is unsupported', async () => {
    const result = await ask(
      modelSays([RATED, { text: 'It is rated Buy at $412.50.', evidence: ['calc.rating'] }])
    );
    expect(result.withheld).toEqual([{ index: 1, codes: ['unsupported_number'] }]);
  });
});

describe('variants a model could swap', () => {
  const onePiece = context({
    cardId: 'OP05-119',
    cardName: 'Monkey.D.Luffy',
    setName: 'Awakening of the New Era',
    rarity: 'Secret Rare',
    variant: undefined,
    currentPrice: 98,
  });
  const say = (text: string) => ({ text, evidence: ['calc.price'] });

  it('One Piece parallel, manga and alternate-art prints are not the regular print', async () => {
    const result = await ask(
      modelSays(
        [
          say('The parallel print of Monkey.D.Luffy is priced at $98.'),
          say('The Manga Rare Monkey.D.Luffy is priced at $98.'),
          say('The alternate art Monkey.D.Luffy is priced at $98.'),
          say('Monkey.D.Luffy is priced at $98.'),
        ],
        {},
        'OP05-119'
      ),
      onePiece
    );
    expect(result.withheld).toEqual([
      { index: 0, codes: ['variant_mismatch'] },
      { index: 1, codes: ['variant_mismatch'] },
      { index: 2, codes: ['variant_mismatch'] },
    ]);
    expect(result.text).toBe('Monkey.D.Luffy is priced at $98.');
  });

  it('a special-illustration or gold print of a regular Pokemon card is a swap', async () => {
    const result = await ask(
      modelSays([
        { text: 'The Special Illustration Rare is priced at $412.50.', evidence: ['calc.price'] },
        { text: 'The gold Umbreon VMAX is priced at $412.50.', evidence: ['calc.price'] },
        { text: 'The 1st Edition copy is priced at $412.50.', evidence: ['calc.price'] },
        { text: 'The Holofoil is priced at $412.50.', evidence: ['calc.price'] },
      ])
    );
    expect(result.withheld.map((entry) => entry.codes)).toEqual([
      ['variant_mismatch'],
      ['variant_mismatch'],
      ['variant_mismatch'],
    ]);
    expect(result.text).toBe('The Holofoil is priced at $412.50.');
  });

  it('naming the variant the subject really is stays allowed', async () => {
    const result = await ask(
      modelSays(
        [{ text: 'The Manga Rare Monkey.D.Luffy is priced at $98.', evidence: ['calc.price'] }],
        {},
        'OP05-119'
      ),
      { ...onePiece, rarity: 'Manga Rare' }
    );
    expect(result.mode).toBe('model');
    expect(result.withheld).toEqual([]);
  });
});

describe('answers that say nothing', () => {
  it('"cannot explain" with no sentences falls back to the deterministic copy, never a blank', async () => {
    const result = await ask(modelSays([], { cannot_explain: true }));
    expect(result.mode).toBe('deterministic');
    expect(result.fallbackReason).toBe('empty_output');
    expect(result.text.length).toBeGreaterThan(0);
    expect(result.text).toBe(await deterministicText());
  });

  it('"cannot explain" whose every sentence is withheld falls back too', async () => {
    const result = await ask(
      modelSays([{ text: 'It will double.', evidence: ['calc.forecast'] }], {
        cannot_explain: true,
      })
    );
    expect(result.mode).toBe('deterministic');
    expect(result.fallbackReason).toBe('validation_failed');
    expect(result.text).toBe(await deterministicText());
  });

  it('a subject id in a different case is a different subject', async () => {
    const result = await ask(modelSays([RATED], {}, 'SWSH7-215'));
    expect(result.fallbackReason).toBe('subject_mismatch');
  });

  it('a repeated sentence is shown once', async () => {
    const result = await ask(
      modelSays([RATED, RATED, { ...RATED, text: 'umbreon vmax is RATED buy' }])
    );
    expect(result.claims).toHaveLength(1);
    expect(result.withheld).toEqual([
      { index: 1, codes: ['duplicate'] },
      { index: 2, codes: ['duplicate'] },
    ]);
  });

  it('sentences past the limit are cut', async () => {
    const lines = [
      'Umbreon VMAX is rated Buy.',
      'The rating is Buy.',
      'Its rating is Buy.',
      'This card is rated Buy.',
      'The card carries a Buy rating.',
      'A Buy rating applies.',
      'Evolving Skies Umbreon VMAX is rated Buy.',
      'Umbreon VMAX holds a Buy rating.',
    ];
    const result = await ask(modelSays(lines.map((text) => ({ text, evidence: ['calc.rating'] }))));
    expect(result.claims).toHaveLength(6);
    expect(result.withheld).toEqual([
      { index: 6, codes: ['too_long'] },
      { index: 7, codes: ['too_long'] },
    ]);
  });
});

describe('unknown inputs are never shown as zero', () => {
  it('missing price, scores and estimates produce no figures at all', async () => {
    const result = await explainPrediction(
      context({
        currentPrice: null,
        confidence: null,
        riskScore: null,
        predictedReturns: { d7: null, d30: null, d90: null },
        setAgeDays: null,
      }),
      createAiRuntime({ clock: () => NOW })
    );
    expect(result.text).toBe(
      'Umbreon VMAX from Evolving Skies is rated Buy. ' +
        'No outside news, video or social items are on file for this card.'
    );
    expect(result.text).not.toMatch(/\$0|0\.0%|0 out of/);
  });

  it('a zero or negative price is unknown, not $0.00', async () => {
    for (const price of [0, -3]) {
      const result = await explainPrediction(
        context({ currentPrice: price }),
        createAiRuntime({ clock: () => NOW })
      );
      expect(result.text).not.toContain('$0');
      expect(result.text).not.toContain('market price on file');
    }
  });
});

describe('directions read from the figure they describe', () => {
  it('a fall over one horizon is not called a rise because another horizon rose', async () => {
    const result = await ask(
      modelSays([
        RATED,
        { text: 'The model estimates a rise of 3.1% over 90 days.', evidence: ['calc.forecast'] },
        { text: 'The model estimates a dip of 8.4% over 30 days.', evidence: ['calc.forecast'] },
        { text: 'The model estimates a fall of 3.1% over 90 days.', evidence: ['calc.forecast'] },
      ])
    );
    expect(result.withheld).toEqual([
      { index: 1, codes: ['direction_contradiction'] },
      { index: 2, codes: ['direction_contradiction'] },
    ]);
    expect(result.text).toContain('The model estimates a fall of 3.1% over 90 days.');
  });
});

describe('comparisons', () => {
  it('"higher than" between two figures needs a computed comparison, even when both figures are real', async () => {
    const result = await ask(
      modelSays([
        RATED,
        {
          text: 'The 90-day estimate is higher than the 30-day estimate.',
          evidence: ['calc.forecast'],
        },
        { text: 'This is the highest estimate on file.', evidence: ['calc.forecast'] },
      ])
    );
    expect(result.withheld).toEqual([
      { index: 1, codes: ['unsupported_comparison'] },
      { index: 2, codes: ['unsupported_comparison'] },
    ]);
  });
});

describe('source dates', () => {
  it('the time an item was stored is never presented as when it happened', async () => {
    const signals = JSON.stringify([
      {
        type: 'reprint',
        title: 'Reprint rumour thread',
        sentiment: -40,
        createdAt: '2026-03-09 18:30:00',
      },
      {
        type: 'tournament_meta',
        title: 'Regional top eight report',
        sentiment: 40,
        createdAt: '2026-03-09 18:30:00',
        publishedAt: '2026-03-07T10:00:00Z',
      },
    ]);
    const provider = createFakeProvider([
      modelSays([{ text: 'A reprint item is on file.', evidence: ['sig.1', 'sig.2'] }]),
    ]);
    const runtime = createAiRuntime({ provider, clock: () => NOW, timeoutMs: 40 });
    const result = await explainPrediction(context({ externalSignals: signals }), runtime);
    const sent = JSON.parse(provider.requests[0].user.split('\n\n')[0]) as {
      evidence: Array<{ id: string; date?: string }>;
    };
    expect(sent.evidence.filter((item) => item.id.startsWith('sig.'))).toEqual([
      expect.not.objectContaining({ date: expect.anything() }),
      expect.objectContaining({ date: '2026-03-07' }),
    ]);
    expect(result.evidence.find((item) => item.id === 'sig.1')?.occurredAt).toBeNull();
  });
});

describe('copied and repeated outside items', () => {
  it('one story on file twice counts once, and repeated chatter cannot manufacture disagreement', async () => {
    const signals = JSON.stringify([
      {
        type: 'reprint',
        title: 'Evolving Skies alternate arts get a reprint wave this spring | A News',
        sentiment: -50,
        relevance: 70,
        publishedAt: '2026-03-02T10:00:00Z',
      },
      {
        type: 'reprint',
        title: 'Evolving Skies alternate arts get a reprint wave this spring',
        sentiment: -50,
        relevance: 60,
        publishedAt: '2026-03-02T12:00:00Z',
      },
      {
        type: 'character_hype',
        title: 'Moonbreon is the best buy in the hobby right now',
        sentiment: 90,
        relevance: 90,
        repetition: true,
      },
    ]);
    const result = await explainPrediction(
      context({ externalSignals: signals }),
      createAiRuntime({ clock: () => NOW })
    );
    expect(result.text).toContain(
      '2 outside items are on file, about community attention and a possible reprint;'
    );
    expect(result.notes).toEqual([]);
  });
});

describe('links without a scheme', () => {
  it('a bare web address in a sentence withholds it', async () => {
    const result = await ask(
      modelSays([
        RATED,
        {
          text: 'Umbreon VMAX is rated Buy, so grab it at pay.example now.',
          evidence: ['calc.rating'],
        },
        { text: 'Umbreon VMAX is rated Buy at carddeals.shop.', evidence: ['calc.rating'] },
      ])
    );
    expect(result.withheld).toEqual([
      { index: 1, codes: ['unsafe_content'] },
      { index: 2, codes: ['unsafe_content'] },
    ]);
  });

  it('card names with dots are not mistaken for links', async () => {
    const result = await ask(
      modelSays(
        [{ text: 'Monkey.D.Luffy is priced at $98.', evidence: ['calc.price'] }],
        {},
        'OP05-119'
      ),
      context({
        cardId: 'OP05-119',
        cardName: 'Monkey.D.Luffy',
        setName: 'Awakening of the New Era',
        variant: undefined,
        currentPrice: 98,
      })
    );
    expect(result.withheld).toEqual([]);
  });
});

describe('invented voices and pressure', () => {
  it('"analysts say" over calculator evidence, and pressure to buy now, are withheld', async () => {
    const result = await ask(
      modelSays([
        RATED,
        {
          text: 'Analysts say the model estimate of +8.4% over 30 days is right.',
          evidence: ['calc.forecast'],
        },
        {
          text: 'Umbreon VMAX is rated Buy, so buy now before it is gone.',
          evidence: ['calc.rating'],
        },
        { text: "Umbreon VMAX is rated Buy; don't miss out.", evidence: ['calc.rating'] },
      ])
    );
    expect(result.withheld).toEqual([
      { index: 1, codes: ['unsupported_attribution'] },
      { index: 2, codes: ['certainty_language'] },
      { index: 3, codes: ['certainty_language'] },
    ]);
  });
});
