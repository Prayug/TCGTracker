import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Mark, Obs } from './counter';
import type { AnyCard } from './data';
import { PrintArt, RangeScale, Slip, Trace } from './parts';
import { buildReading } from './reading';

const basis: Mark = {
  key: 'basis',
  label: 'Basis',
  cents: 15_328,
  tone: 'basis',
  detail: 'Basis $153.28: market estimate, Market, Nov 29, 2026.',
};

const flat: Obs[] = [
  { date: '2026-06-29', price: 153.28 },
  { date: '2026-06-30', price: 153.28 },
  { date: '2026-07-01', price: 153.28 },
];

const gappy: Obs[] = [
  { date: '2026-06-01', price: 10, source: 'optcg' },
  { date: '2026-06-02', price: 12, source: 'optcg' },
  { date: '2026-07-20', price: 11, source: 'optcg' },
];

const invented: AnyCard = {
  id: 'zz9-042',
  name: 'Lantern Moth of the Ninth Quiet Harbour ex',
  number: '042',
  images: { small: '', large: '' },
  set: { id: 'zz9', name: 'Tidewrack', releaseDate: '', total: 0 },
};

describe('RangeScale', () => {
  it('says there is no price instead of drawing a zero', () => {
    render(<RangeScale marks={[]} low={null} high={null} observedDays={0} since={null} />);
    expect(screen.getByText('No price on file for this print.')).toBeInTheDocument();
    expect(screen.queryByText(/\$0/)).toBeNull();
  });

  it('collapses to one value when nothing else was observed', () => {
    render(
      <RangeScale
        marks={[basis]}
        low={flat[0]}
        high={flat[0]}
        observedDays={3}
        since="2026-06-29"
      />
    );
    expect(screen.getByText('$153.28')).toBeInTheDocument();
    expect(screen.getByText(/One price on all 3 observed days since Jun 29/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens up once a second value is on the rule and reads a flag on focus', async () => {
    const ask: Mark = {
      key: 'ask',
      label: 'Seller',
      cents: 14_000,
      tone: 'ask',
      detail: 'Seller asks $140.00.',
    };
    render(
      <RangeScale
        marks={[basis, ask]}
        low={flat[0]}
        high={flat[0]}
        observedDays={3}
        since="2026-06-29"
      />
    );
    const flag = screen.getByRole('button', { name: 'Seller asks $140.00.' });
    expect(flag).toHaveTextContent('Seller $140.00');
    await userEvent.tab();
    expect(screen.getByText(basis.detail)).toBeInTheDocument();
  });

  it('sets a target from the keyboard', () => {
    const onTarget = vi.fn();
    const target: Mark = {
      key: 'target',
      label: 'Target',
      cents: 14_000,
      tone: 'target',
      detail: 'Your target.',
    };
    render(
      <RangeScale
        marks={[basis, target]}
        low={null}
        high={null}
        observedDays={0}
        since={null}
        onTarget={onTarget}
      />
    );
    fireEvent.keyDown(screen.getByRole('button', { name: 'Your target.' }), { key: 'ArrowLeft' });
    expect(onTarget).toHaveBeenCalledTimes(1);
    expect(onTarget.mock.calls[0][0]).toBeLessThan(14_000);
  });
});

describe('Trace', () => {
  it('states a flat series in words', () => {
    render(<Trace title="Observed prices" series={flat} />);
    expect(screen.getByText(/Flat: \$153.28 on all 3 observed days/)).toBeInTheDocument();
  });

  it('breaks the line at a gap instead of drawing through it', () => {
    const { container } = render(<Trace title="Observed prices" series={gappy} />);
    const line = container.querySelector('svg[role="img"] path');
    // Two subpaths: the run before the gap and the lone point after it.
    expect(line?.getAttribute('d')?.match(/M/g)).toHaveLength(2);
    expect(container.querySelector('rect')).not.toBeNull();
  });

  it('walks observations with the arrow keys and offers the numbers as a table', async () => {
    const { container } = render(<Trace title="Observed prices" series={gappy} />);
    const chart = container.querySelector('svg[role="img"]') as SVGSVGElement;
    fireEvent.keyDown(chart, { key: 'Home' });
    const readout = container.querySelector('[aria-live="polite"]');
    expect(readout).toHaveTextContent('$10.00');
    expect(readout).toHaveTextContent('Jun 1, 2026');
    fireEvent.keyDown(chart, { key: 'ArrowRight' });
    expect(readout).toHaveTextContent('$12.00');
    await userEvent.click(screen.getByRole('button', { name: /3 observations as a table/ }));
    expect(screen.getAllByRole('row')).toHaveLength(4);
  });

  it('explains an empty series', () => {
    render(<Trace title="Observed prices" series={[]} />);
    expect(screen.getByText(/No prices have been observed/)).toBeInTheDocument();
  });
});

describe('PrintArt', () => {
  it('walks the print\u2019s own image URLs, then draws a stand-in with number, set code and name', () => {
    const { container } = render(<PrintArt card={invented} isOP={false} />);
    // Every candidate URL fails in turn; none is swapped for another card's art.
    for (let i = 0; i < 12 && container.querySelector('img'); i += 1) {
      fireEvent.error(container.querySelector('img') as HTMLImageElement);
    }
    const plate = screen.getByRole('img', { name: /artwork not on file/ });
    expect(plate).toHaveTextContent('042');
    expect(plate).toHaveTextContent('ZZ9');
    expect(plate).toHaveTextContent('Lantern Moth of the Ninth Quiet Harbour ex');
    expect(container.querySelector('img')).toBeNull();
  });

  it('shows the stand-in at once when asked to', () => {
    render(<PrintArt card={invented} isOP={false} broken />);
    expect(screen.getByRole('img', { name: /artwork not on file/ })).toBeInTheDocument();
  });
});

describe('Slip', () => {
  it('is one line at rest and opens in place', async () => {
    render(
      <Slip label="Receipt" summary="Holofoil · NM · Dec 18">
        <p>Why this figure won</p>
      </Slip>
    );
    const toggle = screen.getByRole('button', { name: /Holofoil · NM · Dec 18/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Why this figure won')).toBeNull();
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('Why this figure won')).toBeInTheDocument();
  });
});

describe('buildReading', () => {
  const quote = {
    value: 110,
    kind: 'Market estimate' as const,
    source: 'TCGplayer',
    detail: 'Holofoil · Near Mint',
    asOf: '2026-07-20',
    stale: false,
    note: 'Latest daily snapshot for this finish.',
  };
  const entry = {
    ask: '95',
    shipping: '5',
    condition: 'NM' as const,
    paid: '',
    targetCents: 9_000,
  };

  it('puts basis, seller, paid and target on one rule in cents', () => {
    const r = buildReading({
      series: gappy,
      windowDays: null,
      quote,
      entry,
      vaultPaid: { cents: 8_000, date: '2026-01-02' },
    });
    expect(r.marks.map((m) => [m.key, m.cents])).toEqual([
      ['basis', 11_000],
      ['ask', 10_000],
      ['paid', 8_000],
      ['target', 9_000],
    ]);
    expect(r.verdict.diffCents).toBe(-1_000);
    expect(r.marks[2].detail).toContain('bought Jan 2, 2026');
  });

  it('makes no call while the prices are still loading', () => {
    const r = buildReading({
      series: [],
      windowDays: null,
      quote: { ...quote, value: null, asOf: null },
      entry,
      settled: false,
    });
    expect(r.copy.headline).toBe('Reading the prices for this print');
    expect(r.copy.lines[0]).toContain('$100.00');
  });

  it('flags text that is not money without inventing a number', () => {
    const r = buildReading({
      series: gappy,
      windowDays: null,
      quote,
      entry: { ...entry, ask: 'abc' },
    });
    expect(r.askInvalid).toBe(true);
    expect(r.verdict.kind).toBe('none');
  });
});
