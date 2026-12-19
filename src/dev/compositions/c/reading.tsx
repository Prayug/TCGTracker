import { useId, useState, type PointerEvent, type ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import type { PokemonCard } from '../../../types/pokemon';
import type { OnePieceCard } from '../../../types/onepiece';
import type { GradedPriceEntry } from '../../../services/gradedPricesApi';
import { figuresDisagree } from '../../../features/card-research/quote';
import { formatCurrency, formatPercent } from '../../../utils/cardDisplay';
import { cn } from '@/lib/utils';
import type { Reading } from './useFamily';
import type { Marks } from './marks';
import {
  centsScale,
  checkQuote,
  formatDay,
  parseMoneyToCents,
  positive,
  sourceLabel,
  toCents,
  type SeriesStats,
  type Sibling,
} from './model';

const usd = (cents: number) => formatCurrency(cents / 100);

/* ───────────────────────── Receipt ───────────────────────── */

function restLine(sibling: Sibling, reading: Reading, now: Date): string {
  const day = formatDay(reading.asOf, now);
  const what =
    sibling.kind === 'grade'
      ? [sibling.label, 'sold average']
      : sibling.isOnePiece
        ? [sibling.label, 'market']
        : [sibling.label.replace(/, raw$/, ''), 'Near Mint'];
  return [...what, day ? (reading.stale ? `stale, last ${day}` : day) : 'undated'].join(' · ');
}

/**
 * The price receipt. One line at rest; opened, it says what kind of number
 * the headline is, which print it matches, when it was observed, what was
 * left out, and reconciles it with the other figure on file for this copy.
 */
export function Receipt({
  sibling,
  reading,
  stats,
  lastSource,
  rawGuide,
  now,
  defaultOpen = false,
}: {
  sibling: Sibling;
  reading: Reading;
  stats: SeriesStats;
  lastSource?: string;
  /** Sold-listing guide for the raw card; only meaningful for the anchor's raw frames. */
  rawGuide: GradedPriceEntry | null;
  now: Date;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();
  const g = sibling.graded;
  const pokemon = sibling.isOnePiece ? null : (sibling.card as PokemonCard);
  const asks = pokemon && sibling.finishKey ? pokemon.tcgplayer?.prices?.[sibling.finishKey] : null;
  const inventory = sibling.isOnePiece
    ? positive((sibling.card as OnePieceCard).inventoryPrice)
    : null;

  const rows: Array<[string, ReactNode]> = [];
  rows.push([
    'Kind',
    reading.kind === 'Sold average'
      ? `Sold average of ${g?.soldListings ?? 0} completed sales. Not an asking price.`
      : 'Market estimate. It follows listings and recent sales; it is not a single sale.',
  ]);
  rows.push([
    'Source',
    sibling.kind === 'grade' ? reading.source : sourceLabel(lastSource, sibling.isOnePiece),
  ]);
  rows.push(['Matching print', sibling.printLine]);
  rows.push([
    'Observed',
    reading.asOf
      ? `${formatDay(reading.asOf, now)}${reading.stale ? ', and nothing newer is on file' : ''}`
      : 'No dated observation. The figure is an undated catalog quote.',
  ]);
  if (stats.n > 0 && stats.first && stats.last) {
    rows.push([
      'Coverage',
      `${stats.n} dated observation${stats.n === 1 ? '' : 's'} from ${formatDay(stats.first.date, now)} to ${formatDay(stats.last.date, now)}${
        stats.gaps
          ? `, with ${stats.gaps} gap${stats.gaps === 1 ? '' : 's'} longer than 21 days`
          : ''
      }`,
    ]);
  }
  const left: string[] = [];
  if (asks && (asks.low || asks.high)) {
    left.push(
      `Asking prices: low ${asks.low ? formatCurrency(asks.low) : 'unknown'}, mid ${asks.mid ? formatCurrency(asks.mid) : 'unknown'}, high ${asks.high ? formatCurrency(asks.high) : 'unknown'}`
    );
  }
  if (inventory) left.push(`The source's inventory price, ${formatCurrency(inventory)}`);
  if (g?.listedCount && g.listedLow) {
    left.push(
      `${g.listedCount} asking prices (lowest ${formatCurrency(g.listedLow)}${g.listedAvg ? `, average ${formatCurrency(g.listedAvg)}` : ''})`
    );
  }
  if (sibling.kind !== 'grade') left.push('other finishes, other prints and graded copies');
  rows.push(['Left out', `${left.join('; ')}.`]);
  rows.push(['Why this figure', reading.note]);

  const other =
    sibling.kind === 'grade' && g?.lastSoldPrice
      ? {
          label: 'Last sale',
          cents: toCents(g.lastSoldPrice),
          basis: `one completed sale${g.lastSoldDate ? `, ${formatDay(g.lastSoldDate, now)}` : ''}`,
        }
      : sibling.kind === 'finish' && rawGuide?.price
        ? {
            label: 'Sold guide',
            cents: toCents(rawGuide.price),
            basis: `${rawGuide.soldListings} completed sales, PriceCharting`,
          }
        : null;
  const mine = reading.value != null ? toCents(reading.value) : null;

  return (
    <div className="border-y border-rule">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-3 py-2 text-left text-[13px] text-ink-secondary hover:text-ink-primary"
      >
        <span className="min-w-0">
          <span className="text-ink-primary">{restLine(sibling, reading, now)}</span>
          <span className="ml-2 text-ink-muted">
            {open ? 'Hide the receipt' : 'Where this comes from'}
          </span>
        </span>
        <ChevronDown
          className={cn('h-4 w-4 shrink-0 transition-transform duration-150', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open ? (
        <div id={id} className="pb-3">
          <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-3 text-[13px]">
            {rows.map(([k, v]) => (
              <div
                key={k}
                className="col-span-2 grid grid-cols-subgrid border-t border-rule py-1.5"
              >
                <dt className="text-ink-muted">{k}</dt>
                <dd className="text-ink-primary">{v}</dd>
              </div>
            ))}
          </dl>
          {other && mine != null ? (
            <div className="mt-3 border-l-2 border-rule-strong pl-3">
              <p className="text-[13px] font-semibold">Two figures for the same copy</p>
              <table className="mt-1 w-full max-w-[30rem] text-[13px]">
                <tbody>
                  <tr>
                    <th scope="row" className="py-0.5 text-left font-normal text-ink-secondary">
                      {reading.kind}
                    </th>
                    <td className="py-0.5 text-right font-mono tabular-nums">{usd(mine)}</td>
                  </tr>
                  <tr>
                    <th scope="row" className="py-0.5 text-left font-normal text-ink-secondary">
                      {other.label}, {other.basis}
                    </th>
                    <td className="py-0.5 text-right font-mono tabular-nums">{usd(other.cents)}</td>
                  </tr>
                  <tr className="border-t border-rule">
                    <th scope="row" className="py-0.5 text-left font-normal text-ink-secondary">
                      Difference
                    </th>
                    <td className="py-0.5 text-right font-mono tabular-nums">
                      {formatCurrency((mine - other.cents) / 100, { signed: true })} (
                      {formatPercent(Math.round(((mine - other.cents) * 1000) / other.cents) / 10, {
                        signed: true,
                      })}
                      )
                    </td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-1 max-w-[60ch] text-meta text-ink-muted">
                {figuresDisagree(mine, other.cents)
                  ? 'They measure different things and sit more than 25% apart, so neither stands in for the other. Check recent sales before paying the higher one.'
                  : 'They measure different things and agree within 25%.'}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MoneyField({
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  hint?: string;
}) {
  const id = useId();
  const bad = value.trim() !== '' && parseMoneyToCents(value) == null;
  return (
    <div className="min-w-0">
      <label htmlFor={id} className="block text-[12.5px] font-medium text-ink-secondary">
        {label}
      </label>
      <div className="relative mt-1">
        <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-[13px] text-ink-muted">
          $
        </span>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-invalid={bad}
          aria-describedby={hint || bad ? `${id}-hint` : undefined}
          className="input h-10 pl-6 font-mono tabular-nums"
        />
      </div>
      {bad || hint ? (
        <p id={`${id}-hint`} className="mt-1 text-[11.5px] text-ink-muted">
          {bad ? 'Enter dollars and cents, like 1900 or 1,900.50.' : hint}
        </p>
      ) : null}
    </div>
  );
}

/* ───────────────────────── Range marker ───────────────────────── */

/**
 * Where a price sits: current, the observed low and high, what you paid and
 * your target on one cents scale. Click the scale to set the target. When
 * there is one distinct value the scale is not drawn and the text says so.
 */
export function RangeMarker({
  reading,
  stats,
  marks,
  onMarks,
  now,
}: {
  reading: Reading;
  stats: SeriesStats;
  marks: Marks;
  onMarks: (next: Partial<Marks>) => void;
  now: Date;
}) {
  const current = reading.value != null ? toCents(reading.value) : null;
  const low = stats.low ? toCents(stats.low.price) : null;
  const high = stats.high ? toCents(stats.high.price) : null;
  const paid = parseMoneyToCents(marks.paid);
  const target = parseMoneyToCents(marks.target);
  const all = [current, low, high, paid, target].filter((v): v is number => v != null);
  const scale = centsScale(all);
  const pct = (c: number) => `${(scale.pos(c) * 100).toFixed(2)}%`;
  const wholeDollars = scale.hi - scale.lo > 20_000;

  const setTargetFromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    let cents = scale.at((e.clientX - box.left) / box.width);
    if (wholeDollars) cents = Math.round(cents / 100) * 100;
    onMarks({ target: (cents / 100).toFixed(2) });
  };

  const vsPaid = current != null && paid != null && paid > 0 ? current - paid : null;
  const vsTarget = current != null && target != null ? current - target : null;

  return (
    <div>
      {all.length === 0 ? (
        <p className="text-[13.5px] text-ink-secondary">
          No price has been observed for this copy, so there is no range yet. You can still record
          what you paid and a target.
        </p>
      ) : scale.collapsed ? (
        <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
          One value, no range: <span className="font-mono text-ink-primary">{usd(all[0])}</span>.{' '}
          {stats.flat && stats.first && stats.last
            ? `All ${stats.n} observations between ${formatDay(stats.first.date, now)} and ${formatDay(stats.last.date, now)} were the same price, which usually means the source repeated one quote rather than that the card traded there every day.`
            : stats.n === 1
              ? 'Only one observation is on file.'
              : 'The only figure on file is the current quote.'}{' '}
          Add what you paid or a target to place it on a scale.
        </p>
      ) : (
        <>
          {/* Pointer shortcut; the Target field below is the keyboard path. */}
          <div
            className="relative h-14 cursor-crosshair touch-none select-none"
            onPointerDown={setTargetFromPointer}
            title="Click to set your target here"
          >
            <span className="absolute inset-x-0 top-7 h-px bg-rule-strong" aria-hidden />
            {low != null && high != null && high > low ? (
              <span
                aria-hidden
                className="absolute top-[23px] h-[9px] border-x-2 border-ink-primary bg-border-strong"
                style={{
                  left: pct(low),
                  width: `${((scale.pos(high) - scale.pos(low)) * 100).toFixed(2)}%`,
                }}
              />
            ) : null}
            {target != null ? (
              <span
                aria-hidden
                className="absolute top-1 h-12 -translate-x-1/2 border-l border-dashed border-ink-primary"
                style={{ left: pct(target) }}
              >
                <span className="absolute -left-px top-0 block h-0 w-0 border-y-[5px] border-l-[8px] border-y-transparent border-l-ink-primary" />
              </span>
            ) : null}
            {paid != null ? (
              <span
                aria-hidden
                className="absolute top-[34px] h-0 w-0 -translate-x-1/2 border-x-[6px] border-b-[10px] border-x-transparent border-b-ink-primary"
                style={{ left: pct(paid) }}
              />
            ) : null}
            {current != null ? (
              <span
                aria-hidden
                className="absolute top-[21px] h-[13px] w-[13px] -translate-x-1/2 rounded-full border-2 border-surface-base bg-ink-primary ring-1 ring-ink-primary"
                style={{ left: pct(current) }}
              />
            ) : null}
          </div>
          <div className="flex justify-between font-mono text-[10.5px] text-ink-muted">
            <span>{usd(scale.lo)}</span>
            <span>{usd(scale.hi)}</span>
          </div>
        </>
      )}

      <table className="mt-3 w-full text-[13px]">
        <caption className="sr-only">Marks on the range, with exact values</caption>
        <tbody>
          {current != null ? (
            <MarkRow glyph="●" name="Current" value={usd(current)}>
              {reading.kind.toLowerCase()}
              {reading.asOf ? `, ${formatDay(reading.asOf, now)}` : ', undated'}
            </MarkRow>
          ) : (
            <MarkRow glyph="○" name="Current" value="Unknown">
              no price on file for this copy
            </MarkRow>
          )}
          {low != null && high != null && stats.low && stats.high && !stats.flat && stats.n > 1 ? (
            <>
              <MarkRow glyph="├" name="Observed low" value={usd(low)}>
                {formatDay(stats.low.date, now)}
              </MarkRow>
              <MarkRow glyph="┤" name="Observed high" value={usd(high)}>
                {formatDay(stats.high.date, now)}
              </MarkRow>
            </>
          ) : null}
          {paid != null ? (
            <MarkRow glyph="▲" name="You paid" value={usd(paid)}>
              {vsPaid == null
                ? 'no current price to compare with'
                : vsPaid === 0
                  ? 'the same as the current price'
                  : `current is ${formatCurrency(Math.abs(vsPaid) / 100)} (${formatPercent(Math.abs(Math.round((vsPaid * 1000) / (paid as number)) / 10))}) ${vsPaid > 0 ? 'above' : 'below'} it, before fees`}
            </MarkRow>
          ) : null}
          {target != null ? (
            <MarkRow glyph="▸" name="Target" value={usd(target)}>
              {vsTarget == null
                ? 'no current price to compare with'
                : vsTarget <= 0
                  ? 'reached: the current price is at or under it'
                  : `${formatCurrency(vsTarget / 100)} to go`}
            </MarkRow>
          ) : null}
        </tbody>
      </table>

      <div className="mt-3 grid max-w-[26rem] grid-cols-2 gap-3">
        <MoneyField
          label="You paid"
          value={marks.paid}
          onChange={(paidValue) => onMarks({ paid: paidValue })}
          placeholder="not recorded"
        />
        <MoneyField
          label="Target"
          value={marks.target}
          onChange={(targetValue) => onMarks({ target: targetValue })}
          placeholder="none"
        />
      </div>
    </div>
  );
}

function MarkRow({
  glyph,
  name,
  value,
  children,
}: {
  glyph: string;
  name: string;
  value: string;
  children: ReactNode;
}) {
  return (
    <tr className="border-t border-rule">
      <th scope="row" className="w-[8.5rem] py-1.5 text-left font-normal text-ink-secondary">
        <span aria-hidden className="mr-2 inline-block w-3 text-center font-mono text-ink-primary">
          {glyph}
        </span>
        {name}
      </th>
      <td className="w-[7rem] py-1.5 text-right font-mono tabular-nums text-ink-primary">
        {value}
      </td>
      <td className="py-1.5 pl-4 text-meta text-ink-muted">{children}</td>
    </tr>
  );
}

/* ───────────────────────── The seller's price ───────────────────────── */

/**
 * "Is the seller's price good for this copy?" Quote, condition and shipping
 * in; an answer from the evidence that exists out. Choosing a different
 * holder re-selects that frame, so the answer always matches the reading.
 */
export function SellerCheck({
  siblings,
  selected,
  onSelect,
  reading,
  stats,
  rawGuide,
  now,
  onLogPaid,
}: {
  siblings: Sibling[];
  selected: Sibling;
  onSelect: (key: string) => void;
  reading: Reading;
  stats: SeriesStats;
  rawGuide: GradedPriceEntry | null;
  now: Date;
  onLogPaid: (cents: number) => void;
}) {
  const [quote, setQuote] = useState('');
  const [shipping, setShipping] = useState('');
  const [played, setPlayed] = useState(false);
  const conditionId = useId();
  const sameCard = siblings.filter((s) => s.card.id === selected.card.id);
  const rawFrame = sameCard.find((s) => s.kind !== 'grade');
  const isPlayed = played && selected.kind !== 'grade';

  const quoteCents = parseMoneyToCents(quote);
  const shippingCents = parseMoneyToCents(shipping);
  const refCents = reading.value != null ? toCents(reading.value) : null;
  const result = checkQuote({
    quoteCents,
    shippingCents,
    referenceCents: refCents,
    evidence: isPlayed ? 'ceiling' : 'exact',
    observedLowCents: stats.n > 1 && stats.low ? toCents(stats.low.price) : null,
    observedHighCents: stats.n > 1 && stats.high ? toCents(stats.high.price) : null,
    lowestAskCents: selected.graded?.listedLow ? toCents(selected.graded.listedLow) : null,
  });
  const kind = isPlayed ? 'Near Mint market estimate' : reading.kind.toLowerCase();
  const allIn = result.allInCents;
  const pctAbs = result.diffPct != null ? formatPercent(Math.abs(result.diffPct)) : '';
  const diffAbs = result.diffCents != null ? usd(Math.abs(result.diffCents)) : '';

  let answer: string;
  switch (result.status) {
    case 'need-quote':
      answer =
        refCents != null
          ? `Enter the seller's price to set it against the ${kind} of ${usd(refCents)}.`
          : "Enter the seller's price. There is no price on file for this copy, so the answer will say what is missing.";
      break;
    case 'no-reference':
      answer = `${usd(allIn as number)} all in cannot be judged: no price is on file for this copy. Pick another frame on the sheet to compare against a relative.`;
      break;
    case 'near':
      answer = `${usd(allIn as number)} all in is within 5% of the ${kind}. That is about market.`;
      break;
    case 'below':
      answer = `${usd(allIn as number)} all in is ${diffAbs} (${pctAbs}) under the ${kind} for this copy.`;
      break;
    case 'above':
      answer = `${usd(allIn as number)} all in is ${diffAbs} (${pctAbs}) over the ${kind} for this copy.`;
      break;
    case 'under-ceiling':
      answer = `${usd(allIn as number)} all in is ${pctAbs} under the Near Mint estimate. That is all the evidence can say: nothing on file shows what a played copy sells for, so weigh the discount against the wear you can see.`;
      break;
    default:
      answer = `${usd(allIn as number)} all in is at or above the Near Mint estimate. A played copy should cost less than a Near Mint one.`;
  }

  const notes: string[] = [];
  if (quoteCents != null) {
    if (!result.shippingKnown) {
      notes.push(
        'Shipping is not entered. Add it, or enter 0 for an in-person deal: the comparison is on the all-in price.'
      );
    }
    if (result.discountGoneAfterShipping && shippingCents) {
      notes.push(`The apparent discount disappears after ${usd(shippingCents)} shipping.`);
    }
    if (result.belowObserved && stats.low) {
      notes.push(
        `Lower than anything observed for this copy (low ${formatCurrency(stats.low.price)}, ${formatDay(stats.low.date, now)}). Check the print and the photos before paying.`
      );
    }
    if (result.aboveObserved && stats.high) {
      notes.push(
        `Higher than anything observed for this copy (high ${formatCurrency(stats.high.price)}, ${formatDay(stats.high.date, now)}).`
      );
    }
    if (result.cheaperAskCents != null) {
      notes.push(`A lower asking price is on file: ${usd(result.cheaperAskCents)}.`);
    }
    if (selected.kind === 'finish' && rawGuide?.price && refCents != null && allIn != null) {
      const guide = toCents(rawGuide.price);
      if (figuresDisagree(refCents, guide)) {
        const d = allIn - guide;
        notes.push(
          `Biggest uncertainty: ${rawGuide.soldListings} completed sales average ${usd(guide)}, far from the listing-based estimate. Against sales, this quote is ${usd(Math.abs(d))} ${d >= 0 ? 'over' : 'under'}.`
        );
      }
    }
    if (reading.stale && reading.asOf) {
      notes.push(`The reference is stale: last observed ${formatDay(reading.asOf, now)}.`);
    }
  }

  return (
    <div>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1fr)]">
        <MoneyField label="Seller's price" value={quote} onChange={setQuote} placeholder="0.00" />
        <div className="min-w-0">
          <label
            htmlFor={conditionId}
            className="block text-[12.5px] font-medium text-ink-secondary"
          >
            This copy is
          </label>
          <select
            id={conditionId}
            className="input mt-1 h-10"
            value={isPlayed ? 'played' : selected.key}
            onChange={(e) => {
              if (e.target.value === 'played') {
                setPlayed(true);
                if (selected.kind === 'grade' && rawFrame) onSelect(rawFrame.key);
              } else {
                setPlayed(false);
                if (e.target.value !== selected.key) onSelect(e.target.value);
              }
            }}
          >
            {sameCard.map((s) => (
              <option key={s.key} value={s.key}>
                {s.kind === 'grade'
                  ? `Graded, ${s.label}`
                  : s.isOnePiece
                    ? 'Raw, Near Mint'
                    : `Raw, Near Mint (${s.label.replace(/, raw$/, '')})`}
              </option>
            ))}
            {rawFrame ? <option value="played">Raw, lightly played or worse</option> : null}
          </select>
        </div>
        <MoneyField
          label="Shipping"
          value={shipping}
          onChange={setShipping}
          placeholder="0 in person"
        />
      </div>

      <div className="mt-4 border-l-2 border-rule-strong pl-4" aria-live="polite">
        <p className="max-w-[58ch] font-display text-[19px] leading-snug text-ink-primary">
          {answer}
        </p>
        {notes.length ? (
          <ul className="mt-2 max-w-[64ch] space-y-1 text-[13px] text-ink-secondary">
            {notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
        <p className="mt-2 text-meta text-ink-muted">
          Compared with {reading.kind.toLowerCase()} {refCents != null ? usd(refCents) : 'unknown'}{' '}
          · {selected.printLine}
          {reading.asOf ? ` · ${formatDay(reading.asOf, now)}` : ''}
        </p>
        {allIn != null && result.status !== 'need-quote' ? (
          <button
            type="button"
            onClick={() => onLogPaid(allIn)}
            className="btn-secondary mt-3 h-10"
          >
            I paid this: mark {usd(allIn)} on the range
          </button>
        ) : null}
      </div>
    </div>
  );
}
