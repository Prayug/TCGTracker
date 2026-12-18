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
  rawVersusGraded,
  resaleTermsWords,
  type SellerBasis,
  type SellerType,
} from './sellerCheck';
import { goToSection } from './researchNav';

const SELLERS: Array<{ key: SellerType; label: string }> = [
  { key: 'in-person', label: 'In person' },
  { key: 'online', label: 'Online' },
];

const NO_SLABS: Array<{ key: string; label: string; cents: number }> = [];

/** One way out of the purchase: its profit, signed so colour is never the only cue. */
function OutcomeLine({
  label,
  detail,
  profitCents,
}: {
  label: string;
  detail: string;
  profitCents: number | null;
}) {
  return (
    <li className="flex items-baseline justify-between gap-4 py-2">
      <span className="min-w-0">
        <span className="block text-ink-primary">{label}</span>
        <span className="block text-[12.5px] text-ink-muted">{detail}</span>
      </span>
      <span className="shrink-0 text-right font-mono tabular-nums">
        <span className="sr-only">Profit: </span>
        {profitCents == null ? (
          <span className="text-ink-muted">Unknown</span>
        ) : (
          <span className={profitCents >= 0 ? 'text-gain' : 'text-loss'}>
            {money(profitCents, { signed: true })}
          </span>
        )}
      </span>
    </li>
  );
}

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
  comps = [],
  grader = 'psa',
  slabs = NO_SLABS,
  onLogPurchase,
}: {
  /** Card id and finish: the check resets when the print changes. */
  printKey: string;
  printLabel: string;
  basis: SellerBasis | null;
  observed: Obs[];
  /** What the collector paid for a copy of this print, when a lot records it. */
  paidCents: number | null;
  /** Other figures for this print, each saying what kind it is (a lowest listing is an ask). */
  comps?: Array<{ key: string; label: string; cents: number; detail: string }>;
  /** Grader whose fee applies to `slabs`. */
  grader?: string;
  /** Priced graded outcomes for this print from one grader, best grade first. */
  slabs?: Array<{ key: string; label: string; cents: number }>;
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
  // Grading outcomes only for a call on a Near Mint copy: a worn copy is not a candidate for the
  // top grades, and a withheld call has no price to build on.
  const graded = useMemo(
    () =>
      result.status === 'verdict' && condition === 'NM' && basis && askCents != null
        ? rawVersusGraded({
            askCents,
            shippingCents: shippingCents ?? (seller === 'in-person' ? 0 : null),
            taxCents: 0,
            basisCents: basis.cents,
            grader,
            slabs,
          })
        : null,
    [result.status, condition, basis, askCents, shippingCents, seller, grader, slabs]
  );

  const rangeMarks: RangeMark[] = [];
  if (basis)
    rangeMarks.push({
      key: 'basis',
      tone: 'basis',
      cents: basis.cents,
      label: 'Basis',
      detail: `The quote for ${printLabel}${basis.date ? `, observed ${shortDate(basis.date)}` : ''}.`,
    });
  // Comps go before the seller's flag so the seller's figure is drawn last and stays readable.
  // A comp at exactly the basis adds a flag and no information. Comp keys are namespaced so a
  // caller's "ask" can never collide with the seller's own mark.
  for (const c of comps)
    if (c.cents !== basis?.cents) rangeMarks.push({ ...c, key: `comp:${c.key}`, tone: 'comp' });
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
          {result.resale && !graded ? (
            <div className="border-t border-rule pt-2">
              <dt className="text-meta text-ink-muted">
                {/* money() drops the sign: a cheap card can cost more to sell than it fetches. */}
                Resold raw at {money(result.resale.saleCents)}, after fees you{' '}
                {result.resale.netCents < 0 ? 'lose' : 'keep'}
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
      {graded ? (
        <div className="max-w-[44rem] border-t border-rule pt-3">
          <h3 className="text-[14px] font-medium text-ink-primary">
            Raw or graded, bought at this price
          </h3>
          <ul className="mt-1 divide-y divide-rule text-[13.5px]">
            <OutcomeLine
              label="Resell raw"
              detail={`Sells at the ${money(graded.raw.saleCents)} basis; ${
                // money() drops the sign: a cheap card can cost more to sell than it fetches.
                graded.raw.netCents < 0
                  ? `selling it loses ${money(graded.raw.netCents)} after fees and postage.`
                  : `you keep ${money(graded.raw.netCents)} after fees.`
              }`}
              profitCents={graded.raw.profitCents}
            />
            {graded.graded.map((g) => (
              <OutcomeLine
                key={g.key}
                label={`Grade it: ${g.label}`}
                detail={[
                  g.saleCents != null ? `Sells at ${money(g.saleCents)}` : 'No sold price',
                  g.gradingCents != null
                    ? `grading ${money(g.gradingCents)}`
                    : 'grading fee not on file',
                  g.vsRawCents != null
                    ? `${money(Math.abs(g.vsRawCents))} ${g.vsRawCents >= 0 ? 'more' : 'less'} than reselling raw`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                profitCents={g.profitCents}
              />
            ))}
          </ul>
          <p className="mt-2 max-w-[68ch] text-[12.5px] text-ink-muted">
            Profit after the seller’s price, postage and selling fees. Slabs use sold-guide prices
            per grade and the grading fee estimate; whether this copy earns a grade is the real
            uncertainty.{' '}
            <button
              type="button"
              onClick={() => goToSection('grading')}
              className="inline-flex min-h-11 items-center text-accent underline-offset-2 hover:underline sm:min-h-0"
            >
              Change the assumptions in Grading economics
            </button>
          </p>
        </div>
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
