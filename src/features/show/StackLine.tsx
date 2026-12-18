import { useState } from 'react';
import type { pricing, show } from '@tcgtracker/shared';
import { cn } from '@/lib/utils';
import { Artwork } from '@/components/exchange/Artwork';
import { MoneyField } from '@/components/exchange/Fields';
import { PriceReceipt } from '@/components/exchange/PriceReceipt';
import { money, parseMoney } from '@/components/exchange/rangeMath';
import type { TableItem } from './useShowTable';

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

function artOf(item: { cardId: string; cardName: string; card: Record<string, unknown> | null }) {
  const card = item.card ?? {};
  const set = (card.set ?? null) as { id?: string; name?: string } | null;
  const images = (card.images ?? null) as { small?: string; large?: string } | null;
  return {
    id: item.cardId,
    name: item.cardName,
    number: text(card.number) ?? undefined,
    set: set ? { id: set.id ?? undefined, name: set.name ?? undefined } : undefined,
    images: images ?? undefined,
  };
}

/** One print on the table: what it is, what it is worth, and what the seller says. */
export function StackLine({
  item,
  receipt,
  ceiling,
  owned,
  onChange,
  onRemove,
}: {
  item: TableItem;
  receipt: pricing.QuoteReceipt | null;
  ceiling: show.ItemCeiling | null;
  owned: number;
  onChange: (item: TableItem) => void;
  onRemove: () => void;
}) {
  const [askText, setAskText] = useState(
    item.askCents == null ? '' : (item.askCents / 100).toFixed(2)
  );
  const [ownText, setOwnText] = useState(
    item.unknownTreatment?.kind === 'own-value'
      ? (item.unknownTreatment.unitCents / 100).toFixed(2)
      : ''
  );
  const [valuing, setValuing] = useState(false);
  const askCents = askText.trim() === '' ? null : parseMoney(askText);
  const ownCents = parseMoney(ownText);
  const unknown = item.reference.unitCents == null;
  const card = item.card ?? {};
  const meta = [
    text(card.number) ? `No. ${text(card.number)}` : null,
    text(card.setName),
    item.condition,
  ]
    .filter(Boolean)
    .join(' · ');

  const commitAsk = () => {
    if (askText.trim() !== '' && askCents == null) return;
    if (askCents !== item.askCents) onChange({ ...item, askCents });
  };

  return (
    <li className="grid grid-cols-[64px_1fr] gap-3 border-b border-border-subtle py-4 last:border-b-0 sm:grid-cols-[80px_1fr]">
      <div className="w-16 sm:w-20">
        <Artwork card={artOf(item)} flat alt={item.cardName} />
      </div>
      <div className="min-w-0">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="font-serif text-[19px] leading-tight text-ink-primary">
              {item.cardName}
            </h3>
            <p className="mt-0.5 text-meta text-ink-muted">{meta}</p>
          </div>
          <button
            type="button"
            onClick={onRemove}
            className="-mr-2 h-11 shrink-0 rounded-md px-3 text-[13px] text-ink-secondary hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-accent)]"
            aria-label={`Remove ${item.cardName} from the table`}
          >
            Remove
          </button>
        </div>

        {unknown ? (
          <div className="mt-2 rounded-md border border-dashed border-border-strong p-3">
            <p className="text-[14px] text-ink-primary">
              No market price.{' '}
              <span className="text-ink-muted">
                {item.reference.unknownReason ?? 'No price is known.'}
              </span>
            </p>
            {item.unknownTreatment?.kind === 'own-value' && !valuing ? (
              <p className="mt-1 text-[13.5px] text-ink-secondary">
                Your own value:{' '}
                <span className="font-mono tabular-nums">
                  {money(item.unknownTreatment.unitCents)}
                </span>{' '}
                (an estimate, not a market price)
              </p>
            ) : null}
            {item.unknownTreatment?.kind === 'leave-out' && !valuing ? (
              <p className="mt-1 text-[13.5px] text-ink-secondary">
                Left out: it adds nothing to your offer.
              </p>
            ) : null}
            {valuing ? (
              <div className="mt-2 flex items-end gap-2">
                <MoneyField
                  label="Your value for one copy"
                  value={ownText}
                  onChange={setOwnText}
                  invalid={ownText.trim() !== '' && ownCents == null}
                  className="flex-1"
                />
                <button
                  type="button"
                  disabled={ownCents == null}
                  onClick={() => {
                    if (ownCents == null) return;
                    onChange({
                      ...item,
                      unknownTreatment: { kind: 'own-value', unitCents: ownCents },
                    });
                    setValuing(false);
                  }}
                  className="h-11 rounded-md bg-accent px-4 text-[14px] font-medium text-accent-foreground disabled:opacity-50"
                >
                  Use
                </button>
              </div>
            ) : (
              <div
                className="mt-2 flex flex-wrap gap-2"
                role="group"
                aria-label={`How to treat ${item.cardName}`}
              >
                <button
                  type="button"
                  onClick={() => setValuing(true)}
                  className={cn(
                    'h-11 rounded-md border px-3 text-[14px]',
                    item.unknownTreatment?.kind === 'own-value'
                      ? 'border-accent text-accent'
                      : 'border-border-control text-ink-primary hover:bg-surface-hover'
                  )}
                >
                  Value it myself
                </button>
                <button
                  type="button"
                  aria-pressed={item.unknownTreatment?.kind === 'leave-out'}
                  onClick={() => onChange({ ...item, unknownTreatment: { kind: 'leave-out' } })}
                  className={cn(
                    'h-11 rounded-md border px-3 text-[14px]',
                    item.unknownTreatment?.kind === 'leave-out'
                      ? 'border-accent text-accent'
                      : 'border-border-control text-ink-primary hover:bg-surface-hover'
                  )}
                >
                  Leave it out
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-2">
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-mono text-[17px] font-medium tabular-nums text-ink-primary">
                {money(item.reference.unitCents as number)}
              </span>
              <span className="text-meta text-ink-muted">market reference</span>
            </p>
            <PriceReceipt
              receipt={receipt}
              fallback={{
                line: item.reference.receipt?.line ?? 'Reference from the shared quote',
                rows: [
                  ['Observed', item.reference.receipt?.day ?? 'Not dated'],
                  ['Trace', item.reference.receipt?.traceRef ?? 'Not on file'],
                ],
              }}
              className="mt-1"
            />
          </div>
        )}

        <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[13px]">
          <div>
            <dt className="text-ink-muted">You own</dt>
            <dd className="font-mono tabular-nums text-ink-primary">
              {owned === 0 ? 'None yet' : owned}
            </dd>
          </div>
          {ceiling ? (
            <>
              <div>
                <dt className="text-ink-muted">Most to pay</dt>
                <dd className="font-mono tabular-nums text-ink-primary">
                  {money(ceiling.unitCeilingCents)}
                </dd>
              </div>
              <div className="col-span-2">
                <dt className="sr-only">After fees</dt>
                <dd className="text-ink-secondary">
                  Sold raw instead, it would leave{' '}
                  <span className="font-mono tabular-nums">
                    {money(Math.max(0, ceiling.afterFeeUnitCents))}
                  </span>{' '}
                  after fees{ceiling.note ? `. ${ceiling.note}` : '.'}
                </dd>
              </div>
            </>
          ) : null}
        </dl>

        <MoneyField
          label="Seller's price (optional)"
          value={askText}
          onChange={setAskText}
          placeholder="Blank"
          invalid={askText.trim() !== '' && askCents == null}
          hint={
            askCents != null && ceiling && askCents > ceiling.unitCeilingCents
              ? `${money(askCents - ceiling.unitCeilingCents)} over the most you would pay for this one.`
              : undefined
          }
          className="mt-3 max-w-[220px]"
          inputRef={(el) => {
            if (el) el.onblur = commitAsk;
          }}
        />
      </div>
    </li>
  );
}
