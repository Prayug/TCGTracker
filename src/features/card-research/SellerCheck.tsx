import { useMemo, useState } from 'react';
import { ConditionPicker, MoneyField } from '../../components/exchange/Fields';
import { RangeMarker, type RangeMark } from '../../components/exchange/RangeMarker';
import {
  money,
  parseMoney,
  shortDate,
  type Condition,
  type Obs,
} from '../../components/exchange/rangeMath';
import { useMarks } from '../print-family/marks';
import { cn } from '@/lib/utils';
import {
  evaluateSellerPrice,
  observedBand,
  resaleTermsWords,
  type SellerBasis,
  type SellerType,
} from './sellerCheck';

const SELLERS: Array<{ key: SellerType; label: string }> = [
  { key: 'in-person', label: 'In person' },
  { key: 'online', label: 'Online' },
];

/**
 * "Is the seller's price good for this copy?" One quote, the copy's
 * condition, shipping and who is selling, held against the evidence for
 * exactly the print on screen.
 */
export function SellerCheck({
  printKey,
  printLabel,
  basis,
  observed,
  paidCents,
  onLogPurchase,
}: {
  /** Card id and finish: the check resets when the print changes. */
  printKey: string;
  printLabel: string;
  basis: SellerBasis | null;
  observed: Obs[];
  /** What the collector paid for a copy of this print, when a lot records it. */
  paidCents: number | null;
  onLogPurchase: () => void;
}) {
  const [ask, setAsk] = useState('');
  const [shipping, setShipping] = useState('');
  const [seller, setSeller] = useState<SellerType>('in-person');
  const [condition, setCondition] = useState<Condition>('NM');
  const [marks, setMarks] = useMarks(printKey);

  const askCents = parseMoney(ask);
  const shippingCents = shipping.trim() === '' ? null : parseMoney(shipping);
  const result = useMemo(
    () =>
      evaluateSellerPrice({
        askCents,
        shippingCents,
        sellerType: seller,
        condition,
        basis,
        observed,
      }),
    [askCents, shippingCents, seller, condition, basis, observed]
  );
  const band = useMemo(() => observedBand(observed), [observed]);
  const targetCents = parseMoney(marks.target);

  const rangeMarks: RangeMark[] = [];
  if (basis)
    rangeMarks.push({
      key: 'basis',
      tone: 'basis',
      cents: basis.cents,
      label: 'Basis',
      detail: `The quote for ${printLabel}${basis.date ? `, observed ${shortDate(basis.date)}` : ''}.`,
    });
  if (result.knownCents != null)
    rangeMarks.push({
      key: 'ask',
      tone: 'ask',
      cents: result.knownCents,
      label: 'Seller',
      detail:
        result.deliveredCents != null
          ? `The seller’s price delivered: ${money(result.deliveredCents)}.`
          : `The seller’s price before postage: ${money(result.knownCents)}.`,
    });
  if (paidCents != null)
    rangeMarks.push({
      key: 'paid',
      tone: 'paid',
      cents: paidCents,
      label: 'Paid',
      detail: `What you paid for your latest copy: ${money(paidCents)}.`,
    });
  if (targetCents != null)
    rangeMarks.push({
      key: 'target',
      tone: 'target',
      cents: targetCents,
      label: 'Target',
      detail: `Your target: ${money(targetCents)}. Click the rule to move it.`,
    });

  const answered = result.status !== 'need-quote';

  return (
    <div className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <MoneyField
          label="Seller’s price"
          value={ask}
          onChange={setAsk}
          invalid={ask.trim() !== '' && askCents == null}
          hint={
            ask.trim() !== '' && askCents == null ? 'Enter an amount like 120 or 120.50' : undefined
          }
        />
        <MoneyField
          label="Shipping"
          value={shipping}
          onChange={setShipping}
          placeholder={seller === 'in-person' ? '0 in person' : 'Not stated'}
          invalid={shipping.trim() !== '' && shippingCents == null}
        />
        <div>
          <p
            id={`${printKey}-seller`}
            className="mb-1.5 text-[13px] font-medium text-ink-secondary"
          >
            Seller
          </p>
          <div role="radiogroup" aria-labelledby={`${printKey}-seller`} className="segmented">
            {SELLERS.map((s) => (
              <button
                key={s.key}
                type="button"
                role="radio"
                aria-checked={seller === s.key}
                onClick={() => setSeller(s.key)}
                className="min-h-11"
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <ConditionPicker value={condition} onChange={setCondition} />

      <div aria-live="polite" className="border-t border-rule pt-4">
        {!answered ? (
          <p className="max-w-[62ch] text-[13.5px] text-ink-secondary">
            {basis
              ? `Enter the seller’s price to hold it against the ${money(basis.cents)} basis for ${printLabel}${basis.date ? ` (${shortDate(basis.date)})` : ''}.`
              : `No price is on file for ${printLabel}, so any quote you enter can only be compared with what you paid or your target.`}
          </p>
        ) : (
          <div>
            <p
              className={cn(
                'font-display text-[22px] leading-tight',
                result.status === 'withheld' && 'text-ink-secondary'
              )}
            >
              {result.copy.headline}
            </p>
            {result.withheld ? (
              <div className="mt-2 max-w-[62ch] space-y-1 text-[13.5px] text-ink-secondary">
                <p>{result.withheld.why}</p>
                <p>
                  <span className="font-medium text-ink-primary">What would settle it:</span>{' '}
                  {result.withheld.wouldSettle}
                </p>
              </div>
            ) : (
              <ul className="mt-2 max-w-[62ch] space-y-1 text-[13.5px] text-ink-secondary">
                {result.copy.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <RangeMarker
        marks={rangeMarks}
        observed={band}
        onTarget={(cents) => setMarks({ target: (cents / 100).toFixed(2) })}
        emptyText={
          observed.length === 1
            ? `One observation on file (${money(Math.round(observed[0].price * 100))}, ${shortDate(observed[0].date)}): a single point has no range.`
            : 'No dated prices observed for this print yet, so there is no range to place the quote on.'
        }
        tableLabel={`Where the seller’s price sits for ${printLabel}`}
      />

      {answered ? (
        <dl className="grid gap-x-8 gap-y-3 text-[13.5px] sm:grid-cols-2">
          <div className="border-t border-rule pt-2">
            <dt className="text-meta text-ink-muted">You would pay</dt>
            <dd className="font-mono tabular-nums">
              {result.deliveredCents != null
                ? money(result.deliveredCents)
                : result.knownCents != null
                  ? `${money(result.knownCents)} + shipping`
                  : 'Unknown'}
            </dd>
          </div>
          {result.resale ? (
            <div className="border-t border-rule pt-2">
              <dt className="text-meta text-ink-muted">
                Resold raw at {money(result.resale.saleCents)}, after fees you keep
              </dt>
              <dd className="font-mono tabular-nums">
                {money(result.resale.netCents)}
                {result.resale.marginCents != null ? (
                  <span
                    className={cn(
                      'block text-[12.5px]',
                      result.resale.marginCents >= 0 ? 'text-gain' : 'text-loss'
                    )}
                  >
                    {result.resale.marginCents >= 0
                      ? `${money(result.resale.marginCents)} more than you pay`
                      : `${money(-result.resale.marginCents)} less than you pay`}
                  </span>
                ) : null}
              </dd>
            </div>
          ) : null}
          <div className="border-t border-rule pt-2">
            <dt className="text-meta text-ink-muted">Biggest uncertainty</dt>
            <dd className="text-ink-secondary">{result.uncertainty}</dd>
          </div>
          <div className="border-t border-rule pt-2">
            <dt className="text-meta text-ink-muted">Next</dt>
            <dd className="text-ink-secondary">
              {result.next}{' '}
              {result.status === 'verdict' &&
              (result.verdict.kind === 'under' ||
                result.verdict.kind === 'at' ||
                result.verdict.kind === 'under-range') ? (
                <button
                  type="button"
                  onClick={onLogPurchase}
                  className="ml-1 inline-flex min-h-11 items-center text-accent underline-offset-2 hover:underline"
                >
                  Add to collection
                </button>
              ) : null}
            </dd>
          </div>
        </dl>
      ) : null}
      {answered && result.resale ? (
        <p className="text-[12.5px] text-ink-muted">
          Resale uses the app’s editable fee estimate ({resaleTermsWords()}), not any marketplace’s
          quoted terms.
        </p>
      ) : null}
    </div>
  );
}
