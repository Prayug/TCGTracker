import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { pricing } from '@tcgtracker/shared';
import { contrastRatio, inkForHue, plateInk, seedHue } from '../artInk';
import {
  assignLanes,
  cleanSeries,
  dayNumber,
  decimate,
  frameNo,
  logScale,
  revealScroll,
  seriesStats,
  toRoman,
  type Obs,
} from '../rangeMath';
import { receiptFacts, receiptRestLine } from '../receiptText';
import { fillSnippet, snippetSegments } from '../snippet';
import { receiptFixture } from './fixtures/receipt';

const DAY = 86_400_000;
const iso = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * DAY).toISOString().slice(0, 10);

describe('decimate', () => {
  // 400 days, a nine-day hole after day 199, one spike and one dip.
  const series: Obs[] = [];
  for (let i = 0; i < 400; i += 1) {
    if (i >= 200 && i < 209) continue;
    series.push({ date: iso(i), price: i === 123 ? 900 : i === 310 ? 3 : 100 + (i % 7) });
  }

  it('returns the series untouched when it already fits', () => {
    expect(decimate(series, 1000)).toBe(series);
    expect(decimate(series.slice(0, 3), 2)).toEqual(series.slice(0, 3));
  });

  it('keeps the ends, the global extrema and both edges of every gap', () => {
    const thin = decimate(series, 60);
    const days = thin.map((p) => p.date);
    expect(thin.length).toBeLessThan(series.length / 3);
    expect(days[0]).toBe(iso(0));
    expect(days[days.length - 1]).toBe(iso(399));
    expect(days).toContain(iso(123));
    expect(days).toContain(iso(310));
    expect(days).toContain(iso(199));
    expect(days).toContain(iso(209));
    expect(days).toEqual([...days].sort());
  });

  it('says the same low, high and long gap as the full series', () => {
    const full = seriesStats(cleanSeries(series));
    const thinned = decimate(cleanSeries(series), 60);
    const thin = seriesStats(thinned);
    expect(thin?.low).toEqual(full?.low);
    expect(thin?.high).toEqual(full?.high);
    expect(full?.gaps).toEqual([{ from: iso(199), to: iso(209), days: 10 }]);
    const i = thinned.findIndex((p) => p.date === iso(209));
    expect(dayNumber(thinned[i].date) - dayNumber(thinned[i - 1].date)).toBe(10);
  });
});

describe('family scale', () => {
  it('collapses when every value is the same cent and orders the rest by ratio', () => {
    expect(logScale([31.5, 31.5]).collapsed).toBe(true);
    expect(logScale([]).collapsed).toBe(true);
    const scale = logScale([31.5, 1482, 3505.47]);
    expect(scale.collapsed).toBe(false);
    expect(scale.pos(31.5)).toBeLessThan(scale.pos(1482));
    expect(scale.pos(1482)).toBeLessThan(scale.pos(3505.47));
    expect(scale.decades).toEqual([100, 1000]);
    expect(Math.round(scale.spread)).toBe(111);
    // Equal ratios are equal distances.
    const even = logScale([1, 10, 100]);
    expect(even.pos(10) - even.pos(1)).toBeCloseTo(even.pos(100) - even.pos(10), 10);
  });

  it('puts labels that would touch on separate lanes', () => {
    const xs = [10, 20, 100, 104, 300];
    const lanes = assignLanes(xs, 28);
    xs.forEach((x, i) =>
      xs.forEach((y, j) => {
        if (i !== j && lanes[i] === lanes[j]) expect(Math.abs(x - y)).toBeGreaterThanOrEqual(28);
      })
    );
    expect(lanes[4]).toBe(0);
  });

  it('numbers frames and shelf plates', () => {
    expect(frameNo(0)).toBe('01');
    expect(frameNo(11)).toBe('12');
    expect([1, 4, 9, 14, 40, 1994].map(toRoman)).toEqual(['I', 'IV', 'IX', 'XIV', 'XL', 'MCMXCIV']);
    expect(toRoman(0)).toBe('0');
  });

  it('scrolls a strip only as far as it takes to show a frame', () => {
    const view = { scrollLeft: 0, width: 358 };
    // Already in view (the first spine and frame at rest): nothing moves.
    expect(revealScroll(view, { start: 0, end: 104 })).toBeNull();
    // Off the right edge: just far enough that its right edge shows.
    expect(revealScroll(view, { start: 592, end: 664 }, 342)).toBe(306);
    // Off the left edge: back to its start (with its spine when it opens a run).
    expect(revealScroll({ scrollLeft: 306, width: 358 }, { start: 0, end: 104 })).toBe(0);
    // Wider than the view: the start wins. Clamped to the scroll range.
    expect(revealScroll(view, { start: 400, end: 900 })).toBe(400);
    expect(revealScroll(view, { start: 600, end: 700 }, 320)).toBe(320);
    expect(revealScroll({ scrollLeft: 40, width: 358 }, { start: -12, end: 60 })).toBe(0);
  });
});

describe('receipt text', () => {
  const clone = (): pricing.QuoteReceipt => JSON.parse(JSON.stringify(receiptFixture));

  it('reads as one short line at rest', () => {
    expect(receiptRestLine(receiptFixture)).toBe('Holofoil · NM · Dec 18');
    expect(receiptRestLine(receiptFixture, { amount: true })).toBe(
      '$1,482.00 · Holofoil · NM · Dec 18'
    );
    expect(receiptRestLine(receiptFixture, { short: false })).toBe(
      'Holofoil · Near Mint · Dec 18, 2026'
    );
  });

  it('names an edition other than the plain print, once', () => {
    const r = clone();
    r.print.edition = 'first_edition';
    r.print.editionLabel = '1st Edition';
    expect(receiptRestLine(r)).toBe('1st Edition Holofoil · NM · Dec 18');
    r.line.finish = '1st Edition Holofoil';
    expect(receiptRestLine(r)).toBe('1st Edition Holofoil · NM · Dec 18');
  });

  it('uses the page name for the finish only when the figure prices that finish', () => {
    const r = clone();
    expect(receiptRestLine(r, { finishLabel: 'Unlimited Holofoil' })).toBe(
      'Unlimited Holofoil · NM · Dec 18'
    );
    r.line.finish = 'Reverse Holofoil';
    expect(receiptRestLine(r, { finishLabel: 'Unlimited Holofoil' })).toBe(
      'Reverse Holofoil · NM · Dec 18'
    );
  });

  it('marks an old reading, keeps a grade as written and never invents a date or price', () => {
    const r = clone();
    r.line.stale = true;
    r.line.condition = 'PSA 10';
    expect(receiptRestLine(r)).toBe('Holofoil · PSA 10 · Dec 18, old');
    r.line.date = null;
    r.line.amount = null;
    expect(receiptRestLine(r, { amount: true })).toBe('No price · Holofoil · PSA 10 · no date');
  });

  it('lists source, kind, print, observation, amount and coverage in reading order', () => {
    const facts = receiptFacts(receiptFixture);
    expect(facts.map((f) => f.key)).toEqual([
      'source',
      'kind',
      'print',
      'observed',
      'amounts',
      'coverage',
    ]);
    const by = Object.fromEntries(facts.map((f) => [f.key, f]));
    expect(by.source.value).toBe('TCGplayer · TCGplayer daily export');
    expect(by.kind.value).toBe('Market price');
    expect(by.print.value).toBe('Umbreon VMAX · Evolving Skies · No. 215 · Holofoil · English');
    expect(by.observed.value).toBe('Dec 18, 2026 (today)');
    expect(by.amounts.value).toBe('$1,482.00');
    expect(by.amounts.note).toBe('Reported in USD; no conversion.');
    expect(by.coverage.value).toBe('2 readings of 20 matched this print and use');
    expect(by.coverage.note).toBe('380 observations in 20 series from 3 feeds.');
  });

  it('shows the native amount and the rate when the reading was converted', () => {
    const r = clone();
    r.amounts.native = {
      minor: 22000,
      currency: 'JPY',
      scale: 0,
      decimal: '22000',
      formatted: '¥22,000',
    };
    r.amounts.fx = { base: 'JPY', quote: 'USD', rate: '0.0067', asOf: '2026-12-17', source: 'ECB' };
    const amount = receiptFacts(r).find((f) => f.key === 'amounts');
    expect(amount?.value).toBe('$1,482.00 from ¥22,000');
    expect(amount?.note).toBe('1 JPY = 0.0067 USD on 2026-12-17, ECB.');
  });

  it('says why there is no price instead of listing an empty source', () => {
    const r = clone();
    r.status = 'unknown';
    r.source = null;
    r.observation = null;
    r.amounts = { normalized: null, native: null, fx: null };
    r.unknown = { reason: 'no_observations', text: 'No price has been recorded for this print.' };
    const facts = receiptFacts(r);
    expect(facts[0]).toMatchObject({ key: 'unknown', value: r.unknown.text });
    expect(facts.map((f) => f.key)).toEqual(['unknown', 'print', 'coverage']);
  });
});

describe('evidence snippets', () => {
  it('fills a sentence only when every placeholder is supported', () => {
    expect(
      fillSnippet('You need {count} cards. {n} are under your targets.', { count: 12, n: 3 })
    ).toBe('You need 12 cards. 3 are under your targets.');
    expect(fillSnippet('A 9 loses {amount} after fees.', { amount: '$41.20' })).toBe(
      'A 9 loses $41.20 after fees.'
    );
    expect(fillSnippet('{count} cards', { count: 0 })).toBe('0 cards');
  });

  it('is unsupported when a value is missing, empty, NaN or not supplied', () => {
    const t = 'Your set rose {change}. {name} contributed {amount}.';
    expect(fillSnippet(t, { change: '+$12.00', name: 'Umbreon VMAX' })).toBeNull();
    expect(fillSnippet(t, { change: '+$12.00', name: 'Umbreon VMAX', amount: null })).toBeNull();
    expect(fillSnippet(t, { change: '+$12.00', name: '  ', amount: '$4' })).toBeNull();
    expect(fillSnippet(t, { change: Number.NaN, name: 'x', amount: '$4' })).toBeNull();
    expect(fillSnippet('', {})).toBeNull();
    expect(fillSnippet('Broken {template', {})).toBeNull();
    expect(fillSnippet('{toString} cards', {})).toBeNull();
  });

  it('marks which segments are figures', () => {
    expect(snippetSegments('{n} of {m}', { n: 1, m: 2 })).toEqual([
      { text: '1', value: true },
      { text: ' of ', value: false },
      { text: '2', value: true },
    ]);
  });
});

const rgb = (value: string): [number, number, number] => {
  const m = /rgb\((\d+) (\d+) (\d+)\)/.exec(value);
  if (!m) throw new Error(`not an rgb colour: ${value}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
};

describe('ink from art', () => {
  it('is readable on paper and on graphite at every hue', () => {
    for (let hue = 0; hue < 360; hue += 1) {
      const ink = inkForHue(hue);
      expect(contrastRatio(rgb(ink.light), [245, 242, 234])).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(rgb(ink.dark), [23, 29, 33])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives the same print the same ink and wraps any hue into range', () => {
    const card = { id: 'swsh7-215', name: 'Umbreon VMAX', number: '215', set: { id: 'swsh7' } };
    expect(plateInk(card)).toEqual(plateInk({ ...card }));
    expect(seedHue('swsh7|215|swsh7-215')).toBe(seedHue('swsh7|215|swsh7-215'));
    expect(plateInk(card).hue).not.toBe(plateInk({ ...card, number: '95', id: 'swsh7-95' }).hue);
    expect(inkForHue(-30).hue).toBe(330);
    expect(inkForHue(725).hue).toBe(5);
  });
});

/* ───────────────────────── Theme tokens ───────────────────────── */

const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8');

function themeTokens(theme: 'light' | 'dark'): Record<string, string> {
  const start = css.indexOf(`[data-theme='${theme}'] {`);
  const block = css.slice(start, css.indexOf('\n  }', start));
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

type Rgb = [number, number, number];
const hex = (value: string): Rgb => {
  const m = /^#([0-9a-f]{6})$/i.exec(value);
  if (!m) throw new Error(`not a hex colour: ${value}`);
  return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) as Rgb;
};
/** A token over a surface: hex as is, rgba() blended onto the surface. */
function over(value: string, surface: Rgb): Rgb {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(value);
  if (!m) return hex(value);
  const a = Number(m[4]);
  return [1, 2, 3].map((i, k) => Math.round(Number(m[i]) * a + surface[k] * (1 - a))) as Rgb;
}

const SURFACES = [
  'surface-base',
  'surface-raised',
  'surface-inset',
  'surface-overlay',
  'surface-hover',
];

describe.each(['light', 'dark'] as const)('%s theme tokens', (theme) => {
  const t = themeTokens(theme);
  const on = (token: string, surface: string) =>
    contrastRatio(over(t[token], hex(t[surface])), hex(t[surface]));

  it('keeps text inks at 4.5:1 on every surface, including popovers and hovered rows', () => {
    for (const ink of ['ink-primary', 'ink-secondary', 'ink-muted', 'chart-tick', 'accent']) {
      for (const surface of SURFACES) {
        expect(on(ink, surface), `${ink} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps control edges, chart axes, focus rings and selection at 3:1 or better', () => {
    for (const surface of ['surface-base', 'surface-raised', 'surface-inset', 'surface-overlay']) {
      for (const token of ['control-border', 'chart-axis', 'focus-ring']) {
        expect(on(token, surface), `${token} on ${surface}`).toBeGreaterThanOrEqual(3);
      }
    }
    // Text on a selected row and on the primary button.
    expect(contrastRatio(hex(t['ink-primary']), hex(t['surface-selected']))).toBeGreaterThanOrEqual(
      7
    );
    expect(contrastRatio(hex(t['accent-foreground']), hex(t.accent))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps disabled text visible but quieter than metadata', () => {
    const disabled = on('ink-disabled', 'surface-base');
    expect(disabled).toBeGreaterThanOrEqual(2.5);
    expect(disabled).toBeLessThan(on('ink-muted', 'surface-base'));
  });
});

describe('dark theme tokens', () => {
  const t = themeTokens('dark');
  it('keeps movement, premium and warning inks at 4.5:1 on every dark surface', () => {
    for (const ink of ['gain', 'loss', 'gold', 'warn']) {
      for (const surface of SURFACES) {
        expect(
          contrastRatio(hex(t[ink]), hex(t[surface])),
          `${ink} on ${surface}`
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('draws a scrollbar thumb that can be seen on the canvas and in a sheet', () => {
    const thumb = hex(t['scrollbar-thumb']);
    expect(contrastRatio(thumb, hex(t['surface-base']))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(thumb, hex(t['surface-raised']))).toBeGreaterThanOrEqual(2.7);
    expect(contrastRatio(hex(t['scrollbar-thumb-hover']), hex(t['surface-base']))).toBeGreaterThan(
      contrastRatio(thumb, hex(t['surface-base']))
    );
  });
});
