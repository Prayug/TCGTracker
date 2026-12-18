import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { StepPriceChart } from '../StepPriceChart';
import { timeTicks } from '../timeAxis';

const DAY = 86_400_000;
const noon = (iso: string) => Date.parse(`${iso}T12:00:00Z`);

function daily(start: string, days: number): Array<{ date: string; price: number }> {
  const t0 = noon(start);
  return Array.from({ length: days }, (_, i) => ({
    date: new Date(t0 + i * DAY).toISOString().slice(0, 10),
    price: 100 + i,
  }));
}

describe('timeTicks', () => {
  it('labels a 60-day span by month and day, evenly, ending on the last day', () => {
    const ticks = timeTicks(noon('2026-10-19'), noon('2026-12-18'));
    expect(ticks.map((t) => t.label)).toEqual(['Oct 19', 'Nov 3', 'Nov 18', 'Dec 3', 'Dec 18']);
    expect(ticks[0]).toMatchObject({ t: noon('2026-10-19'), anchor: 'start' });
    expect(ticks[ticks.length - 1]).toMatchObject({ t: noon('2026-12-18'), anchor: 'end' });
    expect(ticks.slice(1, -1).every((t) => t.anchor === 'middle')).toBe(true);
  });

  it('never repeats a label on a span shorter than the tick count', () => {
    for (let span = 1; span <= 70; span += 1) {
      const ticks = timeTicks(noon('2026-11-28'), noon('2026-11-28') + span * DAY);
      const labels = ticks.map((t) => t.label);
      expect(new Set(labels).size).toBe(labels.length);
      expect(ticks[ticks.length - 1].t).toBe(noon('2026-11-28') + span * DAY);
      expect(ticks[ticks.length - 1].anchor).toBe('end');
      expect(ticks.length).toBeLessThanOrEqual(5);
    }
    expect(timeTicks(noon('2026-12-17'), noon('2026-12-18')).map((t) => t.label)).toEqual([
      'Dec 17',
      'Dec 18',
    ]);
  });

  it('gives one centred tick for a single observation and none without data', () => {
    expect(timeTicks(noon('2026-12-18'), noon('2026-12-18'))).toEqual([
      { t: noon('2026-12-18'), label: 'Dec 18', anchor: 'middle' },
    ]);
    expect(timeTicks(Infinity, -Infinity)).toEqual([]);
  });

  it('labels longer spans by month, with the year on the first tick and each January', () => {
    const ticks = timeTicks(noon('2026-08-11'), noon('2027-02-20'));
    expect(ticks.map((t) => t.label)).toEqual(['Sep 2026', 'Oct', 'Nov', 'Dec', 'Jan 2027', 'Feb']);
    // No label can be read as a day number ("Nov 26").
    expect(ticks.some((t) => /^[A-Z][a-z]{2} \d{1,2}$/.test(t.label))).toBe(false);
  });

  it('puts the year on every label when ticks are six months apart', () => {
    const labels = timeTicks(noon('2024-03-10'), noon('2026-12-18')).map((t) => t.label);
    expect(labels.every((l) => /^[A-Z][a-z]{2} \d{4}$/.test(l))).toBe(true);
    expect(new Set(labels).size).toBe(labels.length);
  });
});

describe('StepPriceChart time axis', () => {
  it('prints month-and-day labels for a 60-day chart, none repeated, the last end-anchored', () => {
    const { container } = render(
      <StepPriceChart
        title="Holofoil"
        series={[{ key: 'a', label: 'A', color: 'currentColor', points: daily('2026-10-19', 61) }]}
      />
    );
    // The x-axis labels are the texts on the bottom line of the 240px chart.
    const texts = Array.from(container.querySelectorAll('svg text[y="232"]'));
    const labels = texts.map((t) => t.textContent);
    expect(labels).toEqual(['Oct 19', 'Nov 3', 'Nov 18', 'Dec 3', 'Dec 18']);
    expect(texts[0].getAttribute('text-anchor')).toBe('start');
    expect(texts[texts.length - 1].getAttribute('text-anchor')).toBe('end');
  });
});

describe('StepPriceChart fixed domain', () => {
  const axisLabels = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg text[y="232"]')).map((t) => t.textContent);
  const priceLabels = (container: HTMLElement) =>
    Array.from(container.querySelectorAll('svg text[text-anchor="end"]'))
      .map((t) => t.textContent)
      .filter((t) => t?.startsWith('$'));

  it('keeps both axes still while a path is revealed point by point', () => {
    const full = daily('2026-10-19', 61);
    const domain = { from: '2026-10-19', to: '2026-12-18', min: 100, max: 160 };
    const draw = (points: typeof full) =>
      render(
        <StepPriceChart
          title="Reveal"
          domain={domain}
          series={[{ key: 'a', label: 'A', color: 'currentColor', points }]}
        />
      ).container;
    const early = draw(full.slice(0, 3));
    const done = draw(full);
    expect(axisLabels(early)).toEqual(axisLabels(done));
    expect(priceLabels(early)).toEqual(priceLabels(done));
  });

  it('still grows to show a point outside the fixed domain', () => {
    const { container } = render(
      <StepPriceChart
        title="Outlier"
        domain={{ min: 100, max: 110 }}
        series={[
          {
            key: 'a',
            label: 'A',
            color: 'currentColor',
            points: [
              { date: '2026-12-01', price: 105 },
              { date: '2026-12-02', price: 400 },
            ],
          },
        ]}
      />
    );
    const top = priceLabels(container)
      .map((t) => Number(String(t).replace(/[$,]/g, '')))
      .reduce((a, b) => Math.max(a, b), 0);
    expect(top).toBeGreaterThanOrEqual(400);
  });
});

describe('StepPriceChart summary for screen readers', () => {
  const caption = (points: Array<{ date: string; price: number }>, domain?: object) =>
    render(
      <StepPriceChart
        title="Market"
        domain={domain}
        series={[{ key: 'a', label: 'A', color: 'currentColor', points }]}
      />
    ).container.querySelector('figcaption')?.textContent;

  it('says a flat series holds at one price instead of ranging to itself', () => {
    const text = caption([
      { date: '2026-12-01', price: 0.27 },
      { date: '2026-12-08', price: 0.27 },
    ]);
    expect(text).toContain('2 observations from Dec 1, 2026 to Dec 8, 2026, holding at $0.27');
    expect(text).not.toContain('ranging');
  });

  it('speaks of the observations, not of a fixed axis around them', () => {
    const text = caption(
      [
        { date: '2026-12-10', price: 120 },
        { date: '2026-12-12', price: 130 },
      ],
      { from: '2026-10-19', to: '2026-12-18', min: 100, max: 160 }
    );
    expect(text).toContain('from Dec 10, 2026 to Dec 12, 2026, ranging $120.00 to $130.00');
  });

  it('names a single observation as one', () => {
    expect(caption([{ date: '2026-12-01', price: 5 }])).toContain(
      'One observation, on Dec 1, 2026, at $5.00'
    );
  });
});
