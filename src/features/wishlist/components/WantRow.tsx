import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, Check, ChevronDown, RotateCcw, Trash2 } from 'lucide-react';
import { Artwork } from '../../../components/exchange/Artwork';
import { finishLabel } from '../finishLabel';
import { SinceAddedSeries } from './SinceAddedSeries';
import { Delta, Price } from '../../../components/exchange/Price';
import { PriceReceipt } from '../../../components/exchange/PriceReceipt';
import { cardPath } from '../../../components/exchange/paths';
import { finishName } from '../../vault/lots/lotModel';
import {
  cardWishlistService,
  type WantCondition,
  type WantCurrency,
  type WishlistPriority,
} from '../../../services/cardWishlistService';
import { formatMinor, parseTargetCents, type WantRow as Row } from '../wantModel';
import type { WantPrice } from '../useWantQuotes';
import { cn } from '@/lib/utils';

const PRIORITIES: { id: WishlistPriority; label: string }[] = [
  { id: 'high', label: 'High' },
  { id: 'medium', label: 'Medium' },
  { id: 'low', label: 'Low' },
];

const CURRENCY_CHOICES: { value: WantCurrency; label: string }[] = [
  { value: 'USD', label: 'Dollars' },
  { value: 'JPY', label: 'Yen' },
];

const CONDITION_CHOICES: { value: WantCondition | null; label: string; title: string }[] = [
  { value: null, label: 'Any', title: 'Any condition' },
  { value: 'NM', label: 'NM', title: 'Near Mint' },
  { value: 'LP', label: 'LP', title: 'Lightly Played or better' },
  { value: 'MP', label: 'MP', title: 'Moderately Played or better' },
  { value: 'HP', label: 'HP', title: 'Heavily Played or better' },
  { value: 'DMG', label: 'DMG', title: 'Damaged or better' },
];

const ORIGIN_LABEL: Record<string, string> = {
  card: 'Card page',
  set: 'Set checklist',
  binder: 'Binder',
  search: 'Search',
  scan: 'Scan',
  deal: 'Deals',
  show: 'Card show',
  market: 'Market',
  import: 'Import',
};

function shortDate(iso?: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

function identityLine(row: Row): string {
  const w = row.want;
  return [
    w.number ? `No. ${w.number}` : null,
    finishLabel(w.game, w.finish),
    w.condition ? `${w.condition} or better` : null,
    w.setName,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** What the target means right now, in words. A missing price is never at target. */
export function StatusLine({ row }: { row: Row }) {
  switch (row.status) {
    case 'acquired':
      return (
        <span className="text-gold">
          Acquired {shortDate(row.want.acquired?.at) ?? ''}
          {row.want.acquired?.via === 'show' ? ' at a show' : ''}
        </span>
      );
    case 'at-target':
      return (
        <span className="font-medium text-gain">
          <Check className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden />
          At target
          {row.gapCents != null && row.gapCents < 0 ? (
            <span className="font-normal">
              {' '}
              · {formatMinor(-row.gapCents, row.want.target?.currency)} under
            </span>
          ) : null}
        </span>
      );
    case 'above':
      return (
        <span className="text-ink-secondary">
          <span className="font-mono tabular-nums">
            {formatMinor(row.gapCents ?? 0, row.want.target?.currency)}
          </span>{' '}
          above target
        </span>
      );
    case 'no-price':
      return (
        <span className="text-ink-muted">
          {row.want.target && row.want.target.currency !== 'USD'
            ? 'Target is in yen; no yen price to compare'
            : 'No price to compare'}
        </span>
      );
    default:
      return <span className="text-ink-muted">No target yet</span>;
  }
}

/** Inline target editor in integer minor units. Blank clears; zero or garbage is refused. */
/** The currency a want's target is kept in, even while no amount is set. */
function targetCurrencyOf(w: Row['want']): WantCurrency {
  return w.target?.currency ?? (w.item.targetCurrency === 'JPY' ? 'JPY' : 'USD');
}

function TargetInput({ row, compact }: { row: Row; compact?: boolean }) {
  const w = row.want;
  const currency = targetCurrencyOf(w);
  const shown = (cents: number | null) =>
    cents == null ? '' : currency === 'JPY' ? String(cents) : (cents / 100).toFixed(2);
  const current = w.target?.cents ?? null;
  const [value, setValue] = useState(shown(current));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setValue(shown(current));
    setInvalid(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current, currency]);

  const commit = () => {
    const parsed = parseTargetCents(value, currency);
    if (parsed === undefined) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (parsed === current) return;
    cardWishlistService.update(w.id, { targetCents: parsed, targetCurrency: currency }, w.game);
  };

  return (
    <span className="relative inline-block">
      <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 font-mono text-[12.5px] text-ink-muted">
        {currency === 'JPY' ? '¥' : '$'}
      </span>
      <input
        inputMode="decimal"
        value={value}
        placeholder="Target"
        onChange={(e) => setValue(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setValue(shown(current));
            setInvalid(false);
          }
        }}
        aria-label={`Target price for ${w.name}${w.finish ? `, ${finishName(w.finish)}` : ''}`}
        aria-invalid={invalid || undefined}
        title={invalid ? 'Enter a price above zero, or leave blank for no target' : undefined}
        className={cn(
          'input pl-5 text-right font-mono text-[13px] tabular-nums',
          compact ? 'h-11 w-[7.5rem] sm:h-9' : 'h-9 w-[7rem]',
          invalid && 'border-loss'
        )}
      />
      {invalid ? (
        <span role="alert" className="sr-only">
          Enter a price above zero, or leave blank for no target
        </span>
      ) : null}
    </span>
  );
}

function PrioritySelect({ row }: { row: Row }) {
  const w = row.want;
  return (
    <select
      value={w.priority}
      onChange={(e) =>
        cardWishlistService.update(w.id, { priority: e.target.value as WishlistPriority }, w.game)
      }
      aria-label={`Priority for ${w.name}`}
      className="input h-11 w-[6.75rem] py-0 text-[13px] sm:h-9"
    >
      {PRIORITIES.map((p) => (
        <option key={p.id} value={p.id}>
          {p.label}
        </option>
      ))}
    </select>
  );
}

export interface WantRowProps {
  row: Row;
  price: WantPrice | null;
  checking: boolean;
  onBought: () => void;
  onAlert: () => void;
  alertBusy: boolean;
  onRemove: () => void;
}

export function WantRow({
  row,
  price,
  checking,
  onBought,
  onAlert,
  alertBusy,
  onRemove,
}: WantRowProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const w = row.want;
  const today = row.quote;
  const added = w.priceWhenAdded;
  const acquired = Boolean(w.acquired);
  // Adding from a card page is the ordinary case; only other origins are worth a line.
  const origin =
    w.origin && w.origin.kind !== 'card'
      ? `${ORIGIN_LABEL[w.origin.kind] ?? w.origin.kind}${w.origin.label ? `: ${w.origin.label}` : ''}`
      : null;

  return (
    <li className="border-b border-rule" data-want-id={w.id}>
      <div className="grid grid-cols-[40px_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 py-3 md:grid-cols-[40px_minmax(0,2fr)_minmax(8.5rem,1fr)_minmax(9rem,1fr)_auto] md:items-center">
        <Artwork
          card={w.item.card}
          printName={w.finish ? finishName(w.finish) : undefined}
          flat
          className="rounded-[3px]"
        />
        <div className="min-w-0">
          <Link
            to={cardPath(w.cardId)}
            className="font-display text-[16px] leading-tight text-ink-primary underline-offset-2 hover:underline"
          >
            {w.name}
          </Link>
          <p className="text-[12.5px] leading-snug text-ink-secondary md:truncate">
            {identityLine(row)}
          </p>
          {origin ? (
            <p className="text-[12.5px] leading-snug text-ink-muted md:truncate">From {origin}</p>
          ) : null}
        </div>
        {/* Today, and the price when the want was added, each with its basis. */}
        <div className="max-w-[10.5rem] text-right md:max-w-none md:text-left">
          {acquired ? (
            <span className="text-[12.5px] text-ink-muted">Off the list</span>
          ) : (
            <>
              <Price
                value={today?.cents != null ? today.cents / 100 : null}
                size="sm"
                className="block"
              />
              <span
                className={cn(
                  'block text-[11.5px] leading-tight',
                  price?.source === 'record' && !checking ? 'text-warn' : 'text-ink-muted'
                )}
              >
                {checking && price?.source !== 'live'
                  ? 'Checking today’s price…'
                  : (today?.basis ?? 'No quote on file')}
              </span>
            </>
          )}
          <span className="mt-0.5 block text-[11.5px] leading-tight text-ink-muted">
            {added ? (
              <>
                When added{' '}
                <span className="font-mono tabular-nums">
                  {formatMinor(added.cents, added.currency)}
                </span>
                {shortDate(added.asOf) ? `, ${shortDate(added.asOf)}` : ''}
              </>
            ) : (
              'No price on file when added'
            )}
          </span>
          {row.sinceAdded && row.sinceAdded.deltaCents === 0 && !acquired ? (
            // Added today at today's price: nothing has moved yet, so say nothing.
            added && shortDate(added.asOf) !== shortDate(new Date().toISOString()) ? (
              <span className="block text-[11.5px] leading-tight text-ink-muted">
                Unchanged since added
              </span>
            ) : null
          ) : row.sinceAdded && !acquired ? (
            <>
              {/* The narrow phone column reads the change under "When added"; wider rows name it. */}
              <Delta
                pct={row.sinceAdded.pct}
                amount={row.sinceAdded.deltaCents / 100}
                size="sm"
                className="md:hidden"
              />
              <Delta
                pct={row.sinceAdded.pct}
                amount={row.sinceAdded.deltaCents / 100}
                period="since added"
                size="sm"
                className="hidden md:inline-flex"
              />
            </>
          ) : null}
        </div>
        <div className="col-span-2 col-start-2 flex flex-wrap items-center gap-x-3 gap-y-1 md:col-span-1 md:col-start-auto md:block">
          {acquired ? null : <TargetInput row={row} compact />}
          <p className="text-[12.5px] md:mt-1">
            <StatusLine row={row} />
          </p>
        </div>
        <div className="col-span-3 flex items-center justify-end gap-1.5 md:col-span-1">
          {acquired ? null : <PrioritySelect row={row} />}
          {acquired ? (
            <button
              type="button"
              onClick={() => cardWishlistService.reopen(w.id, w.game)}
              className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border-strong px-3 text-[13px] font-medium text-ink-secondary hover:bg-surface-hover sm:h-9"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              Want again
            </button>
          ) : (
            <button
              type="button"
              onClick={onBought}
              data-want-action="bought"
              className="inline-flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-ink-primary px-3 text-[13px] font-medium text-ink-primary hover:bg-ink-primary hover:text-surface-base sm:h-9"
            >
              Bought it
            </button>
          )}
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            aria-label={`${open ? 'Close' : 'Open'} details for ${w.name}`}
            onClick={() => setOpen((o) => !o)}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-ink-secondary hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus-ring)] sm:h-9 sm:w-9"
          >
            <ChevronDown
              aria-hidden
              className={cn(
                'h-4 w-4 transition-transform duration-150 motion-reduce:transition-none',
                open && 'rotate-180'
              )}
            />
          </button>
        </div>
      </div>
      {open ? (
        <div
          id={id}
          className="grid gap-4 border-t border-dashed border-rule-strong py-3 pl-[52px] md:grid-cols-2"
        >
          <div className="min-w-0 space-y-2">
            {acquired ? null : (
              <PriceReceipt
                receipt={price?.receipt ?? null}
                label="Today’s price"
                fallback={{
                  line:
                    today?.cents == null
                      ? 'No price on file for this finish'
                      : (today.basis ?? 'Card record saved with the want'),
                  rows: [
                    [
                      'Read from',
                      price?.source === 'live' ? 'Shared quote' : 'Card record saved with the want',
                    ],
                    ['Finish', w.finish ? finishName(w.finish) : 'Card default'],
                  ],
                }}
              />
            )}
            {added ? (
              <p className="text-[12.5px] text-ink-secondary">
                The price when added was{' '}
                {added.basis === 'quote' ? 'today’s quote' : 'the card record saved with the want'}{' '}
                on {shortDate(added.asOf) ?? 'the day it was added'}. It is history, not today’s
                price.
              </p>
            ) : null}
            {acquired ? null : <SinceAddedSeries want={w} />}
          </div>
          <div className="space-y-3">
            {acquired ? null : (
              <div>
                <p id={`${id}-cond`} className="mb-1 text-[12.5px] text-ink-muted">
                  Lowest condition you will take
                </p>
                <div className="segmented" role="group" aria-labelledby={`${id}-cond`}>
                  {CONDITION_CHOICES.map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      aria-pressed={(w.condition ?? null) === c.value}
                      title={c.title}
                      onClick={() =>
                        cardWishlistService.update(w.id, { condition: c.value }, w.game)
                      }
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {acquired ? null : (
              <div>
                <p id={`${id}-cur`} className="mb-1 text-[12.5px] text-ink-muted">
                  Target currency
                  {w.target ? ' (changing it clears the amount; there is no conversion)' : ''}
                </p>
                <div className="segmented" role="group" aria-labelledby={`${id}-cur`}>
                  {CURRENCY_CHOICES.map((c) => (
                    <button
                      key={c.value}
                      type="button"
                      aria-pressed={targetCurrencyOf(w) === c.value}
                      onClick={() => {
                        if (targetCurrencyOf(w) === c.value) return;
                        cardWishlistService.update(
                          w.id,
                          { targetCents: null, targetCurrency: c.value },
                          w.game
                        );
                      }}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {acquired ? null : w.alert ? (
                <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-secondary">
                  <Bell className="h-3.5 w-3.5" aria-hidden />
                  Alert set
                  {w.alert.thresholdCents != null
                    ? ` at ${formatMinor(w.alert.thresholdCents)}`
                    : ''}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={onAlert}
                  disabled={alertBusy || !w.target || w.target.currency !== 'USD'}
                  className="inline-flex h-11 items-center gap-1.5 rounded-md border border-border-strong px-3 text-[13px] font-medium text-ink-primary hover:bg-surface-hover disabled:text-ink-disabled sm:h-9"
                  title={!w.target ? 'Set a dollar target first' : undefined}
                >
                  <Bell className="h-3.5 w-3.5" aria-hidden />
                  {alertBusy
                    ? 'Setting alert…'
                    : !w.target
                      ? 'Set a target to get an alert'
                      : w.target.currency !== 'USD'
                        ? // Alerts watch dollar prices; say so instead of a dead "Alert me at ¥…".
                          'Alerts need a dollar target'
                        : `Alert me at ${formatMinor(w.target.cents, w.target.currency)}`}
                </button>
              )}
              <button
                type="button"
                onClick={onRemove}
                className="inline-flex h-11 items-center gap-1.5 rounded-md px-3 text-[13px] text-ink-secondary hover:bg-loss-muted hover:text-loss sm:h-9"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
                Remove
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </li>
  );
}
