import { useMemo, useState, type ReactNode } from 'react';
import { cost } from '@tcgtracker/shared';
import type { GradedPriceEntry } from '../../services/gradedPricesApi';
import { formatCurrency } from '../../utils/cardDisplay';
import { buildCalculatorModel, calculatorDefaults, type CalculatorModel } from './gradingEconomics';
import { gradeLabel, graderLabel } from './useCardResearch';
import { cn } from '@/lib/utils';

function Field({
  id,
  label,
  value,
  onChange,
  help,
  placeholder,
  unit = '$',
  step = '0.01',
  allowNegative = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  help?: ReactNode;
  placeholder?: string;
  unit?: '$' | '%' | 'none';
  step?: string;
  allowNegative?: boolean;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-[12.5px] font-medium text-ink-secondary">
        {label}
      </label>
      <div className="relative">
        {unit === '$' ? (
          <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 font-mono text-[13px] text-ink-muted">
            $
          </span>
        ) : null}
        <input
          id={id}
          type="number"
          inputMode="decimal"
          min={allowNegative ? undefined : '0'}
          step={step}
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={cn('input h-9 font-mono', unit === '$' && 'pl-6', unit === '%' && 'pr-7')}
        />
        {unit === '%' ? (
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-[13px] text-ink-muted">
            %
          </span>
        ) : null}
      </div>
      {help ? <p className="mt-1 text-[11.5px] leading-snug text-ink-muted">{help}</p> : null}
    </div>
  );
}

/** A typed amount, or null when the field is blank or not a usable number. */
const amount = (s: string): number | null => {
  if (s.trim() === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

const signedPercent = (s: string): number => {
  const n = Number(s);
  return s.trim() !== '' && Number.isFinite(n) ? n : 0;
};

const money = (n: number) => n.toFixed(2);

/** formatCurrency drops the sign: a cheap card can cost more to sell than it fetches. */
function netMoney(net: number): string {
  return formatCurrency(net, { signed: net < 0 });
}

function percentFromPpm(ppm: number): string {
  const pct = ppm / 10_000;
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

/**
 * Interactive grading economics on the shared cost engine. Every assumption
 * is editable. Results are scenarios ("if it comes back a 10"); an expected
 * figure appears only for a chance the user types in, and is refused when the
 * other outcome has no price.
 */
export function GradingCalculator({
  rawPrice,
  gradedRows,
}: {
  rawPrice: number | null;
  gradedRows: GradedPriceEntry[];
}) {
  const graders = useMemo(() => {
    const set = new Set(gradedRows.filter((r) => (r.price ?? 0) > 0).map((r) => r.grader));
    return [...set];
  }, [gradedRows]);
  const [grader, setGrader] = useState<string>(() =>
    graders.includes('psa') ? 'psa' : (graders[0] ?? 'psa')
  );
  const start = useMemo(() => calculatorDefaults('psa', null), []);

  const [paid, setPaid] = useState(rawPrice ? money(rawPrice) : '');
  const [extras, setExtras] = useState(money(start.purchaseExtras));
  const [declared, setDeclared] = useState('');
  const [fee, setFee] = useState('');
  const [shipTo, setShipTo] = useState(money(start.shipToGrader));
  const [shipBack, setShipBack] = useState(money(start.returnShipping));
  const [insurance, setInsurance] = useState('');
  const [batch, setBatch] = useState('1');
  const [sellerPct, setSellerPct] = useState(String(start.sellerFeePct));
  const [fixedFee, setFixedFee] = useState(money(start.fixedFee));
  const [slabPostage, setSlabPostage] = useState(money(start.slabPostage));
  const [rawPostage, setRawPostage] = useState(money(start.rawPostage));
  const [move, setMove] = useState('');
  const [chance, setChance] = useState('');
  const [overrides, setOverrides] = useState<Record<string, string>>({});

  const visible = gradedRows.filter((r) => r.grader === grader && (r.price ?? 0) > 0).slice(0, 5);
  const batchSize = Math.max(1, Math.floor(amount(batch) ?? 1));

  const model: CalculatorModel = buildCalculatorModel({
    grader,
    paid: amount(paid),
    purchaseExtras: amount(extras),
    rawPrice: rawPrice && rawPrice > 0 ? rawPrice : null,
    slabs: visible.map((r) => {
      const key = `${r.grader}-${r.grade}`;
      return {
        key,
        label: gradeLabel(r),
        price: overrides[key] != null ? amount(overrides[key]) : r.price,
      };
    }),
    declaredValue: amount(declared),
    gradingFee: amount(fee),
    shipToGrader: amount(shipTo),
    returnShipping: amount(shipBack),
    insurance: amount(insurance),
    batchSize,
    sellerFeePct: amount(sellerPct),
    fixedFee: amount(fixedFee),
    slabPostage: amount(slabPostage),
    rawPostage: amount(rawPostage),
    priceChangePct: signedPercent(move),
    topGradeChancePct: amount(chance),
  });

  const d = model.defaults;
  const company = graderLabel(grader);
  const paidKnown = model.cashCost != null;
  const maxAbs = Math.max(1, ...model.rows.map((r) => Math.abs(r.vsRaw ?? 0)));
  const insuranceRule = cost.DEFAULT_COST_ASSUMPTIONS.grading.insurance;

  return (
    <div className="min-w-0 space-y-8">
      <div className="min-w-0">
        {model.error ? (
          <p role="alert" className="text-[13.5px] text-loss">
            {model.error}
          </p>
        ) : (
          <Results
            model={model}
            paidKnown={paidKnown}
            maxAbs={maxAbs}
            batchSize={batchSize}
            company={company}
            visible={visible}
            overrides={overrides}
            onOverride={(key, value) => setOverrides((o) => ({ ...o, [key]: value }))}
          />
        )}
      </div>

      <div>
        <h3 className="text-h3">Your assumptions</h3>
        <p className="mt-1 text-meta text-ink-muted">
          Every figure above follows from these. Change any of them; a blank field goes back to the
          estimate shown in grey.
        </p>
        <div className="mt-4 grid gap-x-8 gap-y-6 sm:grid-cols-3">
          <fieldset>
            <legend className="mb-2 text-[13px] font-semibold">The raw copy</legend>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-1">
              <Field
                id="gc-paid"
                label="Purchase price"
                value={paid}
                onChange={setPaid}
                placeholder="Not known"
                help="What you paid, or what it costs to buy now. Leave blank if you do not know: the comparison with selling raw still works."
              />
              <Field
                id="gc-extras"
                label="Shipping and tax on it"
                value={extras}
                onChange={setExtras}
                placeholder={money(d.purchaseExtras)}
              />
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-[13px] font-semibold">Grading</legend>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-1">
              {graders.length > 1 ? (
                <div>
                  <label
                    htmlFor="gc-grader"
                    className="mb-1 block text-[12.5px] font-medium text-ink-secondary"
                  >
                    Grading company
                  </label>
                  <select
                    id="gc-grader"
                    className="input h-9"
                    value={grader}
                    onChange={(e) => setGrader(e.target.value)}
                  >
                    {graders.map((g) => (
                      <option key={g} value={g}>
                        {graderLabel(g)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              <Field
                id="gc-fee"
                label="Grading fee"
                value={fee}
                onChange={setFee}
                placeholder={d.gradingFee != null ? money(d.gradingFee) : 'Enter fee'}
                help={
                  d.gradingFee != null
                    ? `Blank uses our ${company} ${d.feeTier} estimate, ${formatCurrency(d.gradingFee)}. Check ${company}'s current prices.`
                    : `We have no fee schedule for ${company}. Enter the fee you expect to pay.`
                }
              />
              <Field
                id="gc-ship-to"
                label="Shipping to the grader"
                value={shipTo}
                onChange={setShipTo}
                placeholder={money(d.shipToGrader)}
              />
              <Field
                id="gc-ship-back"
                label="Return shipping"
                value={shipBack}
                onChange={setShipBack}
                placeholder={money(d.returnShipping)}
              />
              <Field
                id="gc-batch"
                label="Cards in the submission"
                value={batch}
                onChange={setBatch}
                unit="none"
                step="1"
                placeholder="1"
                help="Shipping is paid once and split across them."
              />
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-[13px] font-semibold">Selling</legend>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-1">
              <Field
                id="gc-seller"
                label="Selling fees"
                value={sellerPct}
                onChange={setSellerPct}
                unit="%"
                placeholder={String(d.sellerFeePct)}
                help="Marketplace and payment fees."
              />
              <Field
                id="gc-slab-post"
                label="Postage on a slab sale"
                value={slabPostage}
                onChange={setSlabPostage}
                placeholder={money(d.slabPostage)}
              />
            </div>
          </fieldset>
        </div>
        <details className="mt-6 border-t border-rule pt-3">
          <summary className="cursor-pointer text-[13px] font-medium text-ink-secondary">
            More assumptions
          </summary>
          <div className="mt-3 grid grid-cols-2 gap-x-8 gap-y-3 lg:grid-cols-3">
            <Field
              id="gc-declared"
              label="Declared value"
              value={declared}
              onChange={setDeclared}
              placeholder={d.declaredValue != null ? money(d.declaredValue) : ''}
              help="Blank uses the best graded price, which sets the fee tier and insurance."
            />
            <Field
              id="gc-insurance"
              label="Insurance"
              value={insurance}
              onChange={setInsurance}
              placeholder={d.insurance != null ? money(d.insurance) : ''}
              help={
                insuranceRule
                  ? `Counted once, here. Blank uses ${insuranceRule.ratePpm / 10_000}% of declared value above ${formatCurrency(cost.fromCents(insuranceRule.aboveCents))}.`
                  : 'Counted once, here.'
              }
            />
            <Field
              id="gc-fixed"
              label="Fixed fee per sale"
              value={fixedFee}
              onChange={setFixedFee}
              placeholder={money(d.fixedFee)}
            />
            <Field
              id="gc-raw-post"
              label="Postage on a raw sale"
              value={rawPostage}
              onChange={setRawPostage}
              placeholder={money(d.rawPostage)}
            />
            <Field
              id="gc-move"
              label="Slab price change while it is away"
              value={move}
              onChange={setMove}
              unit="%"
              step="1"
              allowNegative
              placeholder="0"
              help="Use a minus sign for a drop."
            />
            <Field
              id="gc-chance"
              label="Your chance of the top grade"
              value={chance}
              onChange={setChance}
              unit="%"
              step="1"
              placeholder="None"
              help="Optional. Your own estimate; we do not supply one."
            />
          </div>
        </details>
      </div>
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-meta text-ink-muted">{label}</p>
      <p className="font-mono text-[20px] font-medium tabular-nums">{value}</p>
      {note ? <p className="mt-0.5 max-w-[30ch] text-meta text-ink-muted">{note}</p> : null}
    </div>
  );
}

function breakEvenText(solved: cost.BreakEvenSale | null): { value: string; note: string } {
  if (!solved) return { value: 'Not available', note: '' };
  if (solved.status === 'impossible') {
    return {
      value: 'Not available',
      note:
        solved.reason === 'missing-costs'
          ? `Needs ${solved.missing.map((m) => m.label).join(' and ')}.`
          : solved.message,
    };
  }
  const band = solved.lossBands[0];
  return {
    value: formatCurrency(cost.fromCents(solved.salePriceCents)),
    note: band
      ? `The slab has to sell for this to match selling raw now. Between ${formatCurrency(cost.fromCents(band.fromCents))} and ${formatCurrency(cost.fromCents(band.toCents))} a higher fee tier takes it back under.`
      : 'The slab has to sell for this to match selling raw now.',
  };
}

function hurdleText(model: CalculatorModel): string | null {
  const h = model.hurdle;
  if (!h) return null;
  if (!h.result) {
    return `No chance needed can be worked out for ${h.hitLabel} against ${h.missLabel} until both have a price and every cost is filled in.`;
  }
  if (h.result.status === 'always') {
    return `Even ${h.missLabel} nets at least as much as selling raw, so in a ${h.hitLabel}-or-${h.missLabel} case grading comes out ahead either way.`;
  }
  if (h.result.status === 'inverted') {
    return `${h.hitLabel} nets less than selling raw now while ${h.missLabel} nets more, so there is no minimum chance of the ${h.hitLabel} to clear. Check those two prices.`;
  }
  if (h.result.status === 'impossible') {
    return `Even a certain ${h.hitLabel} nets less than selling raw now.`;
  }
  return `If it can only come back ${h.hitLabel} or ${h.missLabel}, grading matches selling raw at a ${percentFromPpm(h.result.probabilityPpm)} chance of the ${h.hitLabel}. That is the bar to clear, not a prediction for your copy.`;
}

function expectedText(model: CalculatorModel): string | null {
  const e = model.expected;
  if (!e) return null;
  if (e.result.status === 'refused') {
    return `At your ${e.chancePct}% chance of ${e.hitLabel}: ${e.result.message}`;
  }
  const value = cost.fromCents(e.result.expectedCents);
  return `At your ${e.chancePct}% chance of ${e.hitLabel}, otherwise ${e.missLabel}: grading averages ${formatCurrency(value, { signed: true })} against selling raw now.`;
}

function Results({
  model,
  paidKnown,
  maxAbs,
  batchSize,
  company,
  visible,
  overrides,
  onOverride,
}: {
  model: CalculatorModel;
  paidKnown: boolean;
  maxAbs: number;
  batchSize: number;
  company: string;
  visible: GradedPriceEntry[];
  overrides: Record<string, string>;
  onOverride: (key: string, value: string) => void;
}) {
  const g = model.gradingCost;
  const breakEven = breakEvenText(model.breakEvenVsRaw);
  const hurdle = hurdleText(model);
  const expected = expectedText(model);
  const costParts = [
    g.fee != null ? `${formatCurrency(g.fee)} fee${g.tier ? ` (${g.tier})` : ''}` : null,
    g.freight != null
      ? `${formatCurrency(g.freight)} shipping${batchSize > 1 ? ` (1 of ${batchSize} cards)` : ''}`
      : null,
    g.insurance != null && g.insurance > 0 ? `${formatCurrency(g.insurance)} insurance` : null,
  ].filter(Boolean);

  return (
    <>
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 border-b border-rule-strong pb-4 sm:grid-cols-3">
        <Stat
          label="Selling raw now nets"
          value={model.sellRaw ? netMoney(model.sellRaw.net) : 'No raw price'}
          note={
            model.sellRaw
              ? `From a ${formatCurrency(model.sellRaw.salePrice)} sale, after fees and postage.`
              : 'Without one there is nothing to compare grading against.'
          }
        />
        <Stat
          label="Grading costs per card"
          value={g.total != null ? formatCurrency(g.total) : 'Not available'}
          note={
            g.total != null
              ? costParts.join(', ')
              : g.fee == null
                ? `Enter the ${company} fee to see this.`
                : 'Fill in the missing costs to see this.'
          }
        />
        <Stat label="Break-even slab price" value={breakEven.value} note={breakEven.note} />
      </div>

      {model.rows.length === 0 ? (
        <p className="mt-4 text-[13.5px] text-ink-secondary">
          No sold-guide prices for graded copies of this finish, so there is nothing to compare
          against. You can still use the break-even price above against listings you find yourself.
        </p>
      ) : (
        <div className="-mx-1 overflow-x-auto px-1">
          <table className="ledger ledger-tight mt-1">
            <caption className="sr-only">Net outcome by grade after all costs</caption>
            <thead>
              <tr>
                <th>If it comes back</th>
                <th className="num">Sale price</th>
                <th className="num hidden sm:table-cell">Net after selling</th>
                <th className="num">Against selling raw</th>
                {paidKnown ? <th className="num hidden sm:table-cell">Profit</th> : null}
                <th className="hidden w-[22%] md:table-cell">
                  <span className="sr-only">Against selling raw, as a bar</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {model.rows.map((row, i) => {
                const entry = visible[i];
                return (
                  <tr key={row.key}>
                    <td className="whitespace-nowrap font-medium">
                      {row.label}
                      {row.upcharge > 0 ? (
                        <span className="block text-meta font-normal text-ink-muted">
                          includes a {formatCurrency(row.upcharge)} upcharge to {row.upchargedTo}
                        </span>
                      ) : null}
                    </td>
                    <td className="num">
                      <label className="sr-only" htmlFor={`gc-sale-${row.key}`}>
                        Sale price for {row.label}
                      </label>
                      <input
                        id={`gc-sale-${row.key}`}
                        type="number"
                        min="0"
                        step="1"
                        inputMode="decimal"
                        value={
                          overrides[row.key] ?? (entry?.price != null ? money(entry.price) : '')
                        }
                        onChange={(e) => onOverride(row.key, e.target.value)}
                        className="w-20 rounded border border-border-default bg-transparent px-1 py-0.5 text-right font-mono tabular-nums focus:border-accent focus:outline-none sm:w-24"
                      />
                    </td>
                    <td className="num hidden sm:table-cell">
                      {row.netAfterSelling != null ? netMoney(row.netAfterSelling) : '—'}
                    </td>
                    <SignedCell
                      value={row.vsRaw}
                      strong
                      phoneNote={paidKnown ? profitNote(row.profit) : null}
                    />
                    {paidKnown ? <SignedCell value={row.profit} hideOnPhone /> : null}
                    <td className="hidden md:table-cell">
                      {row.vsRaw != null ? <ProfitBar value={row.vsRaw} max={maxAbs} /> : null}
                    </td>
                  </tr>
                );
              })}
              {model.sellRaw ? (
                <tr>
                  <td className="whitespace-nowrap text-ink-secondary">Sell raw instead</td>
                  <td className="num text-ink-secondary">
                    {formatCurrency(model.sellRaw.salePrice)}
                  </td>
                  <td className="num hidden text-ink-secondary sm:table-cell">
                    {netMoney(model.sellRaw.net)}
                  </td>
                  <td className="num text-ink-muted">
                    baseline
                    {paidKnown ? (
                      <span className="block text-meta sm:hidden">
                        {profitNote(model.sellRaw.profit)}
                      </span>
                    ) : null}
                  </td>
                  {paidKnown ? <SignedCell value={model.sellRaw.profit} hideOnPhone /> : null}
                  <td className="hidden md:table-cell" />
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      )}

      {model.missing.length > 0 ? (
        <p className="mt-3 text-[13px] text-ink-secondary">
          Still missing: {model.missing.join(', ')}. Figures that depend on{' '}
          {model.missing.length > 1 ? 'them' : 'it'} are left blank rather than guessed.
        </p>
      ) : null}
      {hurdle ? <p className="mt-3 text-[13px] text-ink-secondary">{hurdle}</p> : null}
      {expected ? <p className="mt-2 text-[13px] text-ink-secondary">{expected}</p> : null}

      <p className="mt-3 text-meta text-ink-muted">
        Sale prices start from the PriceCharting sold guide for each grade and can be edited.
        “Against selling raw” is what grading adds or loses compared with selling the raw copy
        today, after every cost on both sides
        {paidKnown ? '; profit also takes off what the copy cost.' : '.'} These are scenarios, not
        odds: the grade a copy receives depends on its condition, which we cannot see here.
      </p>
      <p className="mt-2 text-meta text-ink-muted">
        {model.feeSource} {model.assumptionsSource}
      </p>
    </>
  );
}

/** The profit column is folded under the comparison on a phone, where it has no room. */
function profitNote(profit: number | null): string {
  return profit == null ? 'profit not known' : `profit ${formatCurrency(profit, { signed: true })}`;
}

function SignedCell({
  value,
  strong,
  hideOnPhone,
  phoneNote,
}: {
  value: number | null;
  strong?: boolean;
  hideOnPhone?: boolean;
  phoneNote?: string | null;
}) {
  return (
    <td
      className={cn(
        'num',
        strong && 'font-medium',
        hideOnPhone && 'hidden sm:table-cell',
        value == null ? 'text-ink-muted' : value >= 0 ? 'text-gain' : 'text-loss'
      )}
    >
      {value == null ? '—' : formatCurrency(value, { signed: true })}
      {phoneNote ? (
        <span className="block text-meta font-normal text-ink-muted sm:hidden">{phoneNote}</span>
      ) : null}
    </td>
  );
}

/** Diverging bar around a zero line: original figure for the profit column. */
function ProfitBar({ value, max }: { value: number; max: number }) {
  const pct = Math.min(1, Math.abs(value) / max) * 50;
  const positive = value >= 0;
  return (
    <div className="relative h-3 w-full" aria-hidden>
      <div className="absolute inset-y-0 left-1/2 w-px bg-border-strong" />
      <div
        className={cn('absolute inset-y-0.5 rounded-sm', positive ? 'bg-gain' : 'bg-loss')}
        style={positive ? { left: '50%', width: `${pct}%` } : { right: '50%', width: `${pct}%` }}
      />
    </div>
  );
}
