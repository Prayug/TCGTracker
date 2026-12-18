import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { Artwork } from '../Artwork';
import { CardRow, CardRowList, type CardRowItem } from '../CardRow';
import { EvidenceSnippet } from '../EvidenceSnippet';
import { FeaturedPrint } from '../FeaturedPrint';
import { ConditionPicker } from '../Fields';
import { MiniSeries } from '../MiniSeries';
import { PriceReceipt } from '../PriceReceipt';
import { FamilyScale, PrintStrip, type PrintFrame } from '../PrintStrip';
import { RangeMarker, type RangeMark } from '../RangeMarker';
import { ShelfList } from '../ShelfList';
import { StepPriceChart } from '../StepPriceChart';
import { receiptFixture } from './fixtures/receipt';

const art = { id: 'zz1-7', name: 'Test Print', number: '7', set: { id: 'zz1', name: 'Test Set' } };
const band = { id: 'zz1', name: 'Test Set', year: '2026' };
const frames: PrintFrame[] = [
  { key: 'raw', kind: 'finish', art, label: 'Holofoil, raw', price: 100, band },
  { key: 'psa10', kind: 'grade', art, label: 'PSA 10', detail: '32 sold', price: 900, band },
  { key: 'jp', kind: 'print', art, label: 'Japanese', price: null, band },
];

describe('PriceReceipt', () => {
  it('rests as one line and opens in place to its facts, reasons and left-out readings', async () => {
    render(<PriceReceipt receipt={receiptFixture} excludedLimit={2} />);
    const toggle = screen.getByRole('button', { name: /Holofoil · NM · Dec 18/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Source')).not.toBeInTheDocument();

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('TCGplayer · TCGplayer daily export')).toBeInTheDocument();
    expect(screen.getByText('Why this reading')).toBeInTheDocument();
    expect(screen.getByText('It comes from the most direct feed available.')).toBeInTheDocument();
    expect(screen.getByText('Left out (5)')).toBeInTheDocument();
    expect(screen.getAllByText(/An asking price, not a completed sale/)).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: 'Show all 5' }));
    expect(screen.getAllByText(/^\$[\d,]+\.\d{2}$/).length).toBeGreaterThanOrEqual(5);
  });

  it('reconciles two amounts and refuses to call a different basis a discount', () => {
    render(
      <PriceReceipt
        receipt={receiptFixture}
        defaultOpen
        comparison={{
          a: { label: 'Raw', amount: '$1,482.00' },
          b: { label: 'PSA 10', amount: '$3,505.47' },
          result: {
            comparable: true,
            sameBasis: false,
            sameBasisDisagreement: false,
            headline: 'Raw and PSA 10 measure different things.',
            deltaCents: 202347,
            differences: [
              { code: 'condition', a: 'Near Mint', b: 'PSA 10', text: 'Different condition.' },
            ],
          },
        }}
      />
    );
    expect(screen.getByText('Raw and PSA 10 measure different things.')).toBeInTheDocument();
    const table = screen.getByRole('table', { name: /What Raw and PSA 10 each measure/ });
    expect(within(table).getByRole('row', { name: /Condition Near Mint PSA 10/ })).toBeTruthy();
    expect(
      screen.getByText(
        'PSA 10 is $2,023.47 higher than Raw. 1 thing differ in what they measure, so the gap is not a discount.'
      )
    ).toBeInTheDocument();
  });

  it('renders nothing without a receipt, and the fallback facts when given', async () => {
    const { container, rerender } = render(<PriceReceipt receipt={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(
      <PriceReceipt
        receipt={null}
        fallback={{ line: 'Holofoil · NM · no date', rows: [['Source', 'Catalog snapshot']] }}
      />
    );
    await userEvent.click(screen.getByRole('button', { name: /Holofoil · NM · no date/ }));
    expect(screen.getByText('Catalog snapshot')).toBeInTheDocument();
  });
});

describe('RangeMarker', () => {
  const basis: RangeMark = {
    key: 'basis',
    label: 'Basis',
    cents: 148200,
    tone: 'basis',
    detail: 'Latest observation.',
  };
  const target: RangeMark = {
    key: 'target',
    label: 'Target',
    cents: 120000,
    tone: 'target',
    detail: 'Your target.',
  };
  const observed = {
    low: { cents: 100137, day: '2026-09-17' },
    high: { cents: 148200, day: '2026-12-18' },
    days: 130,
    since: '2026-08-11',
  };

  it('places every mark as a button with its sentence and lists the same values in a table', () => {
    render(<RangeMarker marks={[basis, target]} observed={observed} />);
    expect(screen.getByRole('button', { name: 'Basis: Latest observation.' })).toHaveTextContent(
      'Basis $1,482.00'
    );
    expect(screen.getByRole('button', { name: 'Target: Your target.' })).toBeInTheDocument();
    expect(screen.getByText(/The band is what was observed: \$1,001.37 on Sep 17/)).toBeTruthy();
    const table = screen.getByRole('table', { hidden: true });
    expect(within(table).getAllByRole('row', { hidden: true })).toHaveLength(5);
    expect(within(table).getByText('$1,001.37')).toBeInTheDocument();
  });

  it('moves the target with the arrow keys in whole steps', async () => {
    const onTarget = vi.fn();
    render(<RangeMarker marks={[basis, target]} observed={observed} onTarget={onTarget} />);
    screen.getByRole('button', { name: 'Target: Your target.' }).focus();
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.keyboard('{ArrowLeft}');
    expect(onTarget).toHaveBeenCalledTimes(2);
    const [up] = onTarget.mock.calls[0];
    const [down] = onTarget.mock.calls[1];
    expect(up).toBeGreaterThan(120000);
    expect(down).toBeLessThan(120000);
    expect(up - 120000).toBe(120000 - down);
  });

  it('collapses with one unique value and says what was observed', () => {
    const flat = { cents: 58, day: '2026-08-11' };
    const { rerender } = render(
      <RangeMarker
        marks={[{ ...basis, cents: 58 }]}
        observed={{ low: flat, high: flat, days: 130, since: '2026-08-11' }}
      />
    );
    expect(
      screen.getByText(
        'One price on all 130 observed days since Aug 11. There is no range to draw.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(
      <RangeMarker
        marks={[{ ...basis, cents: 35 }]}
        observed={{
          low: { cents: 35, day: '2026-12-18' },
          high: { cents: 35, day: '2026-12-18' },
          days: 1,
          since: '2026-12-18',
        }}
      />
    );
    expect(
      screen.getByText('Observed once, on Dec 18. There is no range yet.')
    ).toBeInTheDocument();
    rerender(<RangeMarker marks={[]} observed={null} />);
    expect(screen.getByText('No price on file for this print.')).toBeInTheDocument();
  });
});

describe('CardRow', () => {
  const item: CardRowItem = {
    id: 'zz1-7',
    art,
    name: 'Test Print',
    number: '7/100',
    setName: 'Test Set',
    finish: 'Holofoil',
    game: 'pokemon',
    price: 12.5,
    basis: 'NM · Dec 18',
    change: { pct: -4.2, period: '30d' },
    owned: 2,
    pocket: 'Starters · p. 2 · pocket 4',
  };

  it('keeps identity, price, change, owned count, pocket and one action in the row', async () => {
    const onClick = vi.fn();
    render(
      <MemoryRouter>
        <CardRowList label="Rows">
          <CardRow item={item} href="/card/zz1-7" action={{ label: 'Add to vault', onClick }}>
            <p>Opened detail</p>
          </CardRow>
          <CardRow
            item={{
              ...item,
              id: 'zz1-8',
              number: '8/100',
              price: null,
              change: null,
              owned: 0,
              pocket: null,
            }}
          >
            <p>Second detail</p>
          </CardRow>
        </CardRowList>
      </MemoryRouter>
    );
    expect(screen.getByRole('link', { name: 'Test Print' })).toHaveAttribute('href', '/card/zz1-7');
    expect(screen.getByText('No. 7/100 · Holofoil · Test Set · Pokémon')).toBeInTheDocument();
    expect(screen.getByText('NM · Dec 18')).toBeInTheDocument();
    expect(screen.getByText('Own 2')).toBeInTheDocument();
    expect(screen.getByText('Fills Starters · p. 2 · pocket 4')).toBeInTheDocument();
    expect(screen.getByText('No price')).toBeInTheDocument();
    expect(screen.getByText('Not owned')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add to vault' }));
    expect(onClick).toHaveBeenCalledTimes(1);

    const open = screen.getAllByRole('button', { name: /^Open Test Print/ });
    expect(screen.queryByText('Opened detail')).not.toBeInTheDocument();
    await userEvent.click(open[0]);
    expect(screen.getByText('Opened detail')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Close Test Print/ })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    // Arrow keys walk the rows' own buttons.
    await userEvent.keyboard('{ArrowDown}');
    expect(open[1]).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(screen.getByRole('button', { name: /^Close Test Print/ })).toHaveFocus();
  });

  it('hides money without hiding art or identity', () => {
    render(
      <MemoryRouter>
        <CardRowList label="Rows" layout="gallery">
          <CardRow item={item} layout="gallery" hideMoney />
        </CardRowList>
      </MemoryRouter>
    );
    expect(screen.getByText('Hidden')).toBeInTheDocument();
    expect(screen.queryByText('$12.50')).not.toBeInTheDocument();
    expect(screen.getByText('Test Print')).toBeInTheDocument();
  });
});

describe('PrintStrip and FamilyScale', () => {
  it('says the grader and grade of a holder in text and walks frames with the arrow keys', async () => {
    const onSelect = vi.fn();
    render(<PrintStrip frames={frames} selectedKey="raw" onSelect={onSelect} label="Family" />);
    const holder = screen.getByRole('button', {
      name: 'Frame 02, PSA 10 graded holder, 32 sold, $900.00',
    });
    expect(within(holder).getAllByText('PSA 10').length).toBeGreaterThanOrEqual(2);
    expect(within(holder).getByText('32 sold')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Frame 03, Japanese print, no price on file' })
    ).toBeInTheDocument();
    expect(screen.getByText('Frame 01 of 03')).toBeInTheDocument();
    const first = screen.getByRole('button', { name: /^Frame 01/ });
    expect(first).toHaveAttribute('aria-pressed', 'true');
    first.focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(onSelect).toHaveBeenLastCalledWith('psa10');
    expect(holder).toHaveFocus();
    await userEvent.keyboard('{End}');
    expect(onSelect).toHaveBeenLastCalledWith('jp');
  });

  it('rests on the first spine and frame, pages to the last inside the strip and follows the selection', async () => {
    // Eight frames at a phone width: 358px of strip showing 700px of frames.
    const eight: PrintFrame[] = Array.from({ length: 8 }, (_, i) => ({
      key: `f${i}`,
      kind: 'finish',
      art,
      label: `Print ${i + 1}`,
      price: 10 + i,
      band,
    }));
    const { rerender } = render(
      <PrintStrip frames={eight} selectedKey="f0" onSelect={() => undefined} label="Family" />
    );
    const strip = screen.getByRole('group', { name: 'Family' });
    const spine = strip.querySelector<HTMLElement>('[data-spine]');
    // The strip opens with the set spine, then frame 01; nothing snaps the resting position.
    expect(spine).toHaveTextContent('ZZ1');
    expect(strip.firstElementChild?.firstElementChild).toBe(spine);
    const first = screen.getByRole('button', { name: /^Frame 01/ });
    expect(spine!.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip.outerHTML).not.toMatch(/\bsnap-/);
    // While everything fits there are no arrows.
    expect(screen.queryByRole('button', { name: 'More frames' })).not.toBeInTheDocument();

    // Lay the strip out like a 390px phone: spine 0-24, frame i at 32 + 80i, 72 wide.
    let left = 0;
    const box = (x: number, width: number) =>
      ({
        left: 16 + x - left,
        right: 16 + x - left + width,
        width,
        top: 0,
        bottom: 100,
      }) as DOMRect;
    Object.defineProperties(strip, {
      clientWidth: { configurable: true, get: () => 358 },
      scrollWidth: { configurable: true, get: () => 700 },
      scrollLeft: {
        configurable: true,
        get: () => left,
        set: (v: number) => {
          left = v;
        },
      },
    });
    const move = (to: number) => {
      left = Math.max(0, Math.min(700 - 358, to));
      strip.dispatchEvent(new Event('scroll'));
    };
    const scrollBy = vi.fn((o: ScrollToOptions) => move(left + (o.left ?? 0)));
    const scrollTo = vi.fn((o: ScrollToOptions) => move(o.left ?? 0));
    Object.assign(strip, { scrollBy, scrollTo, getBoundingClientRect: () => box(left, 358) });
    spine!.getBoundingClientRect = () => box(0, 24);
    strip.querySelectorAll('li').forEach((li, i) => {
      li.getBoundingClientRect = () => box(32 + i * 80, 72);
    });
    act(() => {
      strip.dispatchEvent(new Event('scroll'));
    });

    expect(screen.getByText(/swipe for more/)).toBeInTheDocument();
    const earlier = screen.getByRole('button', { name: 'Earlier frames' });
    const more = screen.getByRole('button', { name: 'More frames' });
    expect(earlier).toBeDisabled();
    expect(more).toBeEnabled();
    // 44px touch targets on phones, the only place the arrows show.
    expect(more.className).toMatch(/\bh-11\b/);
    expect(more.className).toMatch(/\bw-11\b/);
    await userEvent.click(more);
    await userEvent.click(more);
    expect(scrollBy.mock.calls[0][0].left).toBeGreaterThan(0);
    expect(left).toBe(700 - 358);
    expect(more).toBeDisabled();
    expect(earlier).toBeEnabled();

    // Choosing a frame elsewhere (the scale, the featured art) brings it into view in
    // the strip, and choosing the first frame again brings back its spine.
    act(() => move(0));
    rerender(
      <PrintStrip frames={eight} selectedKey="f7" onSelect={() => undefined} label="Family" />
    );
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 306, behavior: 'smooth' });
    rerender(
      <PrintStrip frames={eight} selectedKey="f0" onSelect={() => undefined} label="Family" />
    );
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'smooth' });
    expect(left).toBe(0);
  });

  it('puts priced frames on one scale and names the ones left off', () => {
    const { rerender } = render(
      <FamilyScale frames={frames} selectedKey="raw" onSelect={() => undefined} />
    );
    expect(screen.getByRole('button', { name: 'Frame 01, Holofoil, raw, $100.00' })).toBeTruthy();
    expect(screen.getByText(/Not on the scale, no price on file: 03\./)).toBeInTheDocument();
    rerender(
      <FamilyScale frames={[frames[0], frames[2]]} selectedKey="raw" onSelect={() => undefined} />
    );
    expect(screen.getByText(/Only one frame has a price/)).toBeInTheDocument();
    rerender(<FamilyScale frames={[frames[2]]} selectedKey="jp" onSelect={() => undefined} />);
    expect(screen.getByText(/No frame in this family has a price on file/)).toBeInTheDocument();
  });
});

describe('EvidenceSnippet', () => {
  it('links a supported statement to its rows and renders nothing otherwise', () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <EvidenceSnippet
          template="You need {count} cards. {n} are under your targets."
          values={{ count: 12, n: 3 }}
          to="/wishlist?under=target"
          rowsLabel="See the 3 cards"
          rows={3}
        />
      </MemoryRouter>
    );
    expect(container).toHaveTextContent('You need 12 cards. 3 are under your targets.');
    expect(screen.getByRole('link', { name: 'See the 3 cards' })).toHaveAttribute(
      'href',
      '/wishlist?under=target'
    );
    rerender(
      <MemoryRouter>
        <EvidenceSnippet
          template="You need {count} cards. {n} are under your targets."
          values={{ count: 12, n: null }}
          to="/wishlist"
          rowsLabel="See them"
        />
        <EvidenceSnippet
          template="A 9 loses {amount} after fees."
          values={{ amount: '$41.20' }}
          to="/grading"
          rowsLabel="See the fee lines"
          rows={0}
        />
      </MemoryRouter>
    );
    expect(container).toBeEmptyDOMElement();
  });
});

describe('observed series', () => {
  const points = [
    { date: '2026-12-01', price: 10 },
    { date: '2026-12-02', price: 12 },
    { date: '2026-12-15', price: 11 },
  ];

  it('explains an empty series and says a flat one is flat', () => {
    const { rerender } = render(<MiniSeries points={[]} label="Holofoil" />);
    expect(screen.getByText('No observed prices on file for this print.')).toBeInTheDocument();
    rerender(
      <MiniSeries
        points={[
          { date: '2026-12-01', price: 0.58 },
          { date: '2026-12-02', price: 0.58 },
        ]}
        label="Holofoil"
      />
    );
    expect(screen.getByText('Flat: all 2 observations were $0.58.')).toBeInTheDocument();
  });

  it('reads each observation from the keyboard and reports a shared cursor', async () => {
    const onCursorDay = vi.fn();
    render(<MiniSeries points={points} label="Holofoil" onCursorDay={onCursorDay} />);
    expect(screen.getByText(/1 gap longer than 7 days, drawn dashed\./)).toBeInTheDocument();
    const chart = screen.getByRole('img', { name: /Holofoil: observed prices in USD/ });
    chart.focus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(onCursorDay).toHaveBeenLastCalledWith('2026-12-15');
    expect(screen.getByText('$11.00 · Dec 15, 2026')).toBeInTheDocument();
    await userEvent.keyboard('{Home}');
    expect(screen.getByText('$10.00 · Dec 1, 2026')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(onCursorDay).toHaveBeenLastCalledWith(null);
  });

  it('holds the last observation under a cursor that falls in a gap', () => {
    render(<MiniSeries points={points} label="Holofoil" cursorDay="2026-12-09" />);
    expect(screen.getByText('$12.00 · Dec 2, 2026')).toBeInTheDocument();
  });

  it('explains an empty step chart only when asked to', () => {
    const { container, rerender } = render(<StepPriceChart title="Empty" series={[]} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<StepPriceChart title="Empty" series={[]} emptyText="Nothing observed." />);
    expect(screen.getByText('Nothing observed.')).toBeInTheDocument();
  });
});

describe('Artwork, shelf and fields', () => {
  it('draws a plate with the real number, set code and print name when there is no art', () => {
    const { container } = render(<Artwork card={art} printName="Reverse Holofoil" />);
    // It walks this exact card's own image URLs first; when every one fails it draws the plate.
    for (let i = 0; i < 10 && container.querySelector('img'); i += 1) {
      fireEvent.error(container.querySelector('img')!);
    }
    const plate = screen.getByRole('img', { name: 'Test Print, ZZ1 7: no artwork on file' });
    expect(within(plate).getByText('ZZ1')).toBeInTheDocument();
    expect(within(plate).getAllByText('7').length).toBeGreaterThanOrEqual(1);
    expect(within(plate).getByText('Test Print, Reverse Holofoil')).toBeInTheDocument();
    expect(plate.getAttribute('style')).toContain('--art-ink-light');
  });

  it('numbers the shelf, marks the current print and will not pick one that failed to load', async () => {
    const onPick = vi.fn();
    render(
      <ShelfList
        currentId="b"
        onPick={onPick}
        items={[
          { id: 'a', art, name: 'First', meta: 'Test Set · No. 7', price: 3 },
          { id: 'b', art, name: 'Second', meta: 'Test Set · No. 8', price: null },
          { id: 'c', missing: true },
        ]}
      />
    );
    expect(screen.getByText('II')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Second/ })).toHaveAttribute('aria-current', 'true');
    await userEvent.click(screen.getByRole('button', { name: /First/ }));
    expect(onPick).toHaveBeenCalledWith('a');
    expect(screen.getByRole('button', { name: /did not load/ })).toBeDisabled();
  });

  it('shows a move on a shelf row with an arrow and a sign, and says when none is on file', () => {
    const items = [
      { id: 'a', art, name: 'First', price: 3, change: { pct: 12.34, period: '7d' } },
      { id: 'b', art, name: 'Second', price: 4, change: { pct: -3, period: '7d' } },
      { id: 'c', art, name: 'Third', price: 5, change: { pct: null, period: '7d' } },
      { id: 'd', art, name: 'Fourth', price: 6 },
    ];
    const { rerender } = render(<ShelfList items={items} onPick={() => undefined} />);
    const first = screen.getByRole('button', { name: /First/ });
    expect(within(first).getByText('+12.3%')).toBeInTheDocument();
    expect(within(first).getByText('+12.3%').closest('span')?.querySelector('svg')).toBeTruthy();
    expect(within(screen.getByRole('button', { name: /Second/ })).getByText('-3.0%')).toBeTruthy();
    expect(
      within(screen.getByRole('button', { name: /Third/ })).getByText('No 7d change on file')
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('button', { name: /Fourth/ })).queryByText(/%|change/)
    ).toBeNull();
    rerender(<ShelfList items={items} onPick={() => undefined} hideMoney />);
    expect(screen.queryByText('+12.3%')).not.toBeInTheDocument();
    expect(screen.queryByText('No 7d change on file')).not.toBeInTheDocument();
  });

  it('names the frame under the featured art, without a counter for a single print', () => {
    const items = frames.slice(0, 2).map((frame) => ({
      frame,
      name: 'Test Print',
      caption: ['Test Set', 'No. 7'],
      series: [],
    }));
    const { rerender } = render(
      <FeaturedPrint items={items} selectedKey="raw" onSelect={() => undefined} label="Family" />
    );
    expect(screen.getByText('01 of 02')).toBeInTheDocument();
    rerender(
      <FeaturedPrint
        items={items.slice(0, 1)}
        selectedKey="raw"
        onSelect={() => undefined}
        label="Family"
      />
    );
    expect(screen.queryByText(/01 of 01/)).not.toBeInTheDocument();
    expect(screen.queryByRole('group', { name: 'Family' })).not.toBeInTheDocument();
    expect(screen.getAllByText('Holofoil, raw').length).toBeGreaterThanOrEqual(1);
  });

  it('picks a condition with one press', async () => {
    const onChange = vi.fn();
    render(<ConditionPicker value="NM" onChange={onChange} />);
    expect(screen.getByRole('radio', { name: 'Near Mint' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Moderately Played' }));
    expect(onChange).toHaveBeenCalledWith('MP');
  });
});
