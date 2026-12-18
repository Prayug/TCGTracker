import { seededRandom } from '../../timeTravel/seeded';
import { addDays, labelSeries, resolveLabel } from '../policy';

/** An irregular series: gaps of 1 to 40 days, so some targets have no nearby quote. */
function irregularSeries(seed: number, points: number) {
  const random = seededRandom(seed);
  const series: { date: string; price: number }[] = [];
  let date = '2025-01-01';
  let price = 50;
  for (let i = 0; i < points; i++) {
    const gap = random() < 0.2 ? 1 + Math.floor(random() * 40) : 1 + Math.floor(random() * 3);
    date = addDays(date, gap);
    price = Math.max(1, Math.round(price * (0.9 + random() * 0.2) * 100) / 100);
    series.push({ date, price });
  }
  return series;
}

describe('labelSeries', () => {
  it.each([7, 30, 90])('matches resolveLabel point by point (%i day horizon)', (horizonDays) => {
    const series = irregularSeries(horizonDays, 160);
    const now = series[series.length - 1].date;
    const fast = labelSeries(series, horizonDays, { now });
    expect(fast).toHaveLength(series.length);

    const observations = series.map((p) => ({ ...p, basis: 'x' }));
    const statuses = new Set<string>();
    for (const [i, point] of series.entries()) {
      const slow = resolveLabel({
        asOf: point.date,
        horizonDays,
        entry: { ...point, basis: 'x' },
        observations,
        now,
      });
      statuses.add(slow.status);
      expect(fast[i].status).toBe(slow.status);
      expect(fast[i].realizedReturn).toBe(slow.realizedReturn);
      expect(fast[i].realizedLagDays).toBe(slow.realizedLagDays);
      expect(fast[i].exitIndex === null ? null : series[fast[i].exitIndex as number].date).toBe(
        slow.exitDate
      );
    }
    // The series is built to exercise every status.
    expect([...statuses].sort()).toEqual(['immature', 'missing', 'resolved']);
  });

  it('refuses a series that goes back in time', () => {
    expect(() =>
      labelSeries(
        [
          { date: '2026-01-02', price: 1 },
          { date: '2026-01-01', price: 1 },
        ],
        7
      )
    ).toThrow();
  });
});
