jest.mock('../../db/promisified', () => ({ dbAll: jest.fn(), dbRun: jest.fn() }));

import { dbAll } from '../../db/promisified';
import {
  INCORRECT_MATCH_REASONS,
  feedbackToLabelled,
  matchPrecisionReport,
  tallyFeedback,
} from '../deals/matchFeedback';

const card = {
  cardId: 'swsh7-215',
  cardName: 'Umbreon VMAX',
  setId: 'swsh7',
  setName: 'Evolving Skies',
  cardNumber: '215',
  variantKey: 'holofoil',
  uniqueIdentifier: 'swsh7-215|holofoil',
};

const row = (id: number, verdict: 'correct' | 'incorrect', reason: string | null) => ({
  id,
  game: 'pokemon' as const,
  ebay_listing_id: `L${id}`,
  verdict,
  reason,
  listing_title: 'Umbreon VMAX 215/203 Evolving Skies Alt Art',
  item_country: 'US',
  card_json: JSON.stringify({ card, grade: 'raw' }),
});

describe('one-tap match feedback', () => {
  it('offers every reason the brief names', () => {
    for (const reason of [
      'wrong_print',
      'wrong_language',
      'wrong_finish',
      'wrong_grade',
      'not_single',
      'proxy_custom',
      'sealed_or_accessory',
      'damaged',
    ]) {
      expect(INCORRECT_MATCH_REASONS).toContain(reason);
    }
  });

  it('replays a wrong finish as a wrong print and never replays a damaged copy as a wrong identity', () => {
    const cases = feedbackToLabelled([
      row(1, 'correct', null),
      row(2, 'incorrect', 'wrong_finish'),
      row(3, 'incorrect', 'damaged'),
      row(4, 'incorrect', 'not_a_reason'),
    ]);
    expect(cases.map((c) => [c.id, c.truth.class])).toEqual([
      ['reviewed-1', 'exact'],
      ['reviewed-2', 'wrong_print'],
    ]);
  });

  it('tallies what people said, reason by reason, with the observed precision', () => {
    const tally = tallyFeedback([
      row(1, 'correct', null),
      row(2, 'correct', null),
      row(3, 'correct', null),
      row(4, 'incorrect', 'damaged'),
      row(5, 'incorrect', 'wrong_finish'),
      row(6, 'incorrect', 'bogus'),
    ]);
    expect(tally.confirmed).toBe(3);
    expect(tally.rejected).toBe(2);
    expect(tally.byReason.damaged).toBe(1);
    expect(tally.byReason.wrong_finish).toBe(1);
    expect(tally.byReason.wrong_card).toBe(0);
    expect(tally.observedPrecision).toBe(0.6);
  });

  it('says unknown, not zero, when nothing was reviewed', () => {
    expect(tallyFeedback([]).observedPrecision).toBeNull();
  });

  it('gives a signed-out reader the synthetic benchmark only, without reading feedback', async () => {
    (dbAll as jest.Mock).mockClear();
    const report = await matchPrecisionReport({ includeReviewed: false });
    expect(report.reviewed).toBeNull();
    expect(report.tally).toBeNull();
    expect(report.synthetic.cases).toBeGreaterThanOrEqual(120);
    expect(dbAll).not.toHaveBeenCalled();
  });

  it('adds the reviewed replay and tally for a signed-in reader', async () => {
    (dbAll as jest.Mock).mockResolvedValueOnce([
      row(1, 'correct', null),
      row(2, 'incorrect', 'damaged'),
    ]);
    const report = await matchPrecisionReport();
    expect(report.tally).toMatchObject({ confirmed: 1, rejected: 1, observedPrecision: 0.5 });
    expect(report.reviewed?.cases).toBe(1);
  });
});
