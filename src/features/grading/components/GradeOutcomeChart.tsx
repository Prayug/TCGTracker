import { useId, useMemo, useState } from 'react';
import { money } from '../../../components/exchange/rangeMath';
import { GradingResult, NOT_A_CERTIFICATION } from '../../../types/grading';
import type { DefectDispute, GemHurdle, GradeMarket } from '../gradingDecision';
import {
  barShare,
  buildOutcomeModel,
  loadOutcomeInputs,
  OutcomeInputs,
  OutcomeModel,
  OutcomeRow,
  saveOutcomeInputs,
} from '../outcomeChart';

const plain = (cents: number) => (cents / 100).toFixed(2);

/**
 * What this copy nets at each PSA grade against selling it raw now, after the
 * shared cost engine's grading, shipping and selling costs. Every price and
 * chance is editable; chances start empty because no measured odds exist for
 * an ungraded copy. Mount with key={result.id} so each estimate keeps its own
 * scenario.
 */
export function GradeOutcomeChart({
  result,
  market,
  marketLoading = false,
  disputes,
  identified,
  className = '',
}: {
  result: GradingResult;
  market: GradeMarket | null;
  marketLoading?: boolean;
  disputes?: DefectDispute[];
  identified: boolean;
  className?: string;
}) {
  const headingId = useId();
  const [inputs, setInputs] = useState<OutcomeInputs>(() => loadOutcomeInputs(result.id));
  const model = useMemo(
    () => buildOutcomeModel(result, { market, inputs, identified, disputes }),
    [result, market, inputs, identified, disputes]
  );

  const update = (next: OutcomeInputs) => {
    setInputs(next);
    saveOutcomeInputs(result.id, next);
  };
  const setPrice = (grade: number, text: string) =>
    update({ ...inputs, prices: { ...inputs.prices, [grade]: text } });
  const setChance = (grade: number, text: string) =>
    update({ ...inputs, chances: { ...inputs.chances, [grade]: text } });
  const edited =
    inputs.raw !== '' ||
    Object.values(inputs.prices).some((v) => v !== '') ||
    Object.values(inputs.chances).some((v) => v !== '');

  return (
    <section aria-labelledby={headingId} data-outcome-chart className={className}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-rule pb-2">
        <h3 id={headingId} className="text-h3 text-ink-primary">
          What you keep at each grade
        </h3>
        <p className="text-meta text-ink-muted">After costs, against selling raw now</p>
      </div>

      {marketLoading && model.rawCents == null ? (
        <p className="mt-2 text-meta text-ink-muted" role="status">
          Looking up prices for this print
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-end gap-x-4 gap-y-2">
        <CompactMoney
          label="Sells raw now for"
          value={inputs.raw}
          placeholder={
            model.rawSource === 'comps' && model.rawCents != null ? plain(model.rawCents) : 'Price'
          }
          invalid={model.rawInvalid}
          onChange={(text) => update({ ...inputs, raw: text })}
          showLabel
        />
        <p className="pb-2 text-meta text-ink-secondary">
          {model.rawNetCents != null && model.rawNetCents < 0 ? (
            // money() drops the sign: a cheap card can cost more to sell than it fetches.
            <>
              Selling raw loses{' '}
              <span className="font-mono tabular-nums text-loss">{money(model.rawNetCents)}</span>{' '}
              after fees and postage
              {model.rawSource === 'comps' ? ' (raw comps)' : ' (your price)'}
            </>
          ) : model.rawNetCents != null ? (
            <>
              You keep{' '}
              <span className="font-mono tabular-nums text-ink-primary">
                {money(model.rawNetCents)}
              </span>{' '}
              after selling fees{model.rawSource === 'comps' ? ' (raw comps)' : ' (your price)'}
            </>
          ) : marketLoading ? null : (
            'No raw price on file. Type what it sells for raw to compare.'
          )}
        </p>
      </div>

      <table className="mt-3 w-full border-collapse text-[13px]">
        <caption className="sr-only">
          After-cost result at each PSA grade compared with selling this copy raw now, with your own
          chance for each grade
        </caption>
        <thead>
          <tr className="text-left text-meta text-ink-muted">
            <th scope="col" className="pb-1.5 pr-2 font-normal">
              Grade
            </th>
            <th scope="col" className="pb-1.5 pr-2 font-normal">
              Sells for
            </th>
            <th scope="col" className="w-full pb-1.5 pr-2 font-normal">
              Against raw
            </th>
            <th scope="col" className="pb-1.5 text-right font-normal">
              Chance
            </th>
          </tr>
        </thead>
        <tbody>
          {model.rows.map((row) => (
            <OutcomeRowView
              key={row.grade}
              row={row}
              scaleCents={model.scaleCents}
              price={inputs.prices[row.grade] ?? ''}
              chance={inputs.chances[row.grade] ?? ''}
              onPrice={(text) => setPrice(row.grade, text)}
              onChance={(text) => setChance(row.grade, text)}
            />
          ))}
        </tbody>
      </table>

      <div className="mt-3 space-y-2 text-[13px]" aria-live="polite">
        <ExpectedLine model={model} />
        <HurdleLine hurdle={model.hurdle} />
      </div>

      <div className="mt-3 space-y-1 text-meta text-ink-muted">
        {model.gradingCostCents != null ? (
          <p>
            Grading and shipping costs{' '}
            <span className="font-mono tabular-nums text-ink-secondary">
              {money(model.gradingCostCents)}
            </span>{' '}
            ({model.feeTier}). {model.feeSource}
          </p>
        ) : null}
        <p>
          Chances are yours to set; nothing here is a measured probability for this copy.{' '}
          {NOT_A_CERTIFICATION}
        </p>
        {edited ? (
          <button
            type="button"
            className="min-h-[44px] text-accent hover:underline sm:min-h-0"
            onClick={() => update({ raw: '', prices: {}, chances: {} })}
          >
            Clear your prices and chances
          </button>
        ) : null}
      </div>
    </section>
  );
}

function OutcomeRowView({
  row,
  scaleCents,
  price,
  chance,
  onPrice,
  onChance,
}: {
  row: OutcomeRow;
  scaleCents: number;
  price: string;
  chance: string;
  onPrice: (text: string) => void;
  onChance: (text: string) => void;
}) {
  const share = barShare(row.vsRawCents, scaleCents);
  const tone =
    row.vsRawCents == null || row.vsRawCents === 0
      ? 'text-ink-secondary'
      : row.vsRawCents > 0
        ? 'text-gain'
        : 'text-loss';
  return (
    <tr
      className="border-t border-rule align-top"
      data-grade={row.grade}
      data-in-estimate={row.inEstimate || undefined}
    >
      <th
        scope="row"
        className={`py-2 pr-2 text-left font-normal ${
          row.inEstimate ? 'border-l-2 border-l-ink-primary pl-1.5' : 'pl-[calc(0.375rem+2px)]'
        }`}
      >
        <span
          className={`block whitespace-nowrap font-mono text-[13.5px] ${
            row.inEstimate ? 'font-medium text-ink-primary' : 'text-ink-secondary'
          }`}
        >
          {row.label}
        </span>
        {row.inEstimate ? (
          <span className="block text-[11.5px] leading-tight text-ink-secondary">
            Photo estimate
          </span>
        ) : null}
      </th>
      <td className="py-2 pr-2">
        <CompactMoney
          label={`${row.label} sale price`}
          value={price}
          placeholder={
            row.priceSource === 'comps' && row.priceCents != null ? plain(row.priceCents) : 'Price'
          }
          invalid={row.priceInvalid}
          onChange={onPrice}
        />
        <span className="mt-0.5 block text-[11.5px] leading-tight text-ink-secondary">
          {row.priceInvalid
            ? 'Not a price'
            : row.priceSource === 'comps'
              ? 'Comps'
              : row.priceSource === 'yours'
                ? 'Your price'
                : 'Not on file'}
        </span>
      </td>
      <td className="py-2 pr-2">
        {row.vsRawCents == null ? (
          <span className="text-ink-muted">Unknown</span>
        ) : (
          <span className={`whitespace-nowrap font-mono tabular-nums ${tone}`}>
            {money(row.vsRawCents, { signed: true })}
          </span>
        )}
        <span aria-hidden className="relative mt-1.5 block h-1.5 w-full bg-surface-inset">
          <span className="absolute -top-0.5 left-1/2 h-2.5 w-px bg-rule-strong" />
          {share > 0 && row.vsRawCents != null ? (
            <span
              className={`absolute top-0 h-full ${row.vsRawCents > 0 ? 'bg-gain' : 'bg-loss'}`}
              style={
                row.vsRawCents > 0
                  ? { left: '50%', width: `${share * 50}%` }
                  : { right: '50%', width: `${share * 50}%` }
              }
            />
          ) : null}
        </span>
        {row.netFromHereCents != null ? (
          <span className="mt-1 hidden text-[11.5px] text-ink-secondary sm:block">
            {row.netFromHereCents < 0 ? 'Lose' : 'Keep'} {money(row.netFromHereCents)}
          </span>
        ) : null}
      </td>
      <td className="py-2 text-right">
        <label className="sr-only" htmlFor={`chance-${row.grade}`}>
          Your chance of {row.label}, in percent
        </label>
        <span className="relative inline-block">
          <input
            id={`chance-${row.grade}`}
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            value={chance}
            placeholder="–"
            onChange={(e) => onChance(e.target.value)}
            aria-invalid={row.chanceInvalid || undefined}
            className={`h-11 w-14 rounded-md border bg-surface-raised pl-1.5 pr-5 text-right font-mono text-[16px] tabular-nums text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)] sm:h-9 sm:text-[14px] ${
              row.chanceInvalid ? 'border-loss' : 'border-border-control'
            }`}
          />
          <span
            aria-hidden
            className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 font-mono text-[13px] text-ink-muted"
          >
            %
          </span>
        </span>
      </td>
    </tr>
  );
}

/** A dollar input small enough for a table row. The kit's MoneyField always shows a label above. */
function CompactMoney({
  label,
  value,
  placeholder,
  invalid,
  onChange,
  showLabel = false,
}: {
  label: string;
  value: string;
  placeholder: string;
  invalid: boolean;
  onChange: (text: string) => void;
  showLabel?: boolean;
}) {
  const id = useId();
  return (
    <span className="block">
      <label
        htmlFor={id}
        className={showLabel ? 'mb-1 block text-meta text-ink-secondary' : 'sr-only'}
      >
        {label}
      </label>
      <span className="relative block">
        <span
          aria-hidden
          className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 font-mono text-[13px] text-ink-muted"
        >
          $
        </span>
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid || undefined}
          className={`h-11 rounded-md border bg-surface-raised pl-5 pr-1.5 font-mono text-[16px] tabular-nums text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)] sm:h-9 sm:text-[14px] ${
            showLabel ? 'w-[8.5rem]' : 'w-[6.5rem]'
          } ${invalid ? 'border-loss' : 'border-border-control'}`}
        />
      </span>
    </span>
  );
}

function ExpectedLine({ model }: { model: OutcomeModel }) {
  if (model.expected.status === 'none') {
    return (
      <p className="text-ink-secondary">
        Type your own chance for each grade to weigh them. They start empty: there are no measured
        odds for an ungraded copy.
      </p>
    );
  }
  if (model.expected.status === 'refused') {
    return (
      <p className="text-ink-secondary">
        <span className="font-mono tabular-nums text-ink-muted">{model.chanceTotalPct}%</span> of
        100% entered. {model.expected.message}
      </p>
    );
  }
  const { upsideCents, slabCents } = model.expected;
  return (
    <div>
      <p className="text-ink-secondary">With your chances, grading comes out</p>
      <p
        className={`font-mono text-[22px] tabular-nums leading-tight ${
          upsideCents > 0 ? 'text-gain' : upsideCents < 0 ? 'text-loss' : 'text-ink-primary'
        }`}
      >
        {money(upsideCents, { signed: true })}
        <span className="ml-2 font-sans text-[13px] text-ink-secondary">
          {upsideCents >= 0 ? 'ahead of' : 'behind'} selling raw
        </span>
      </p>
      {slabCents != null ? (
        <p className="text-meta text-ink-muted">
          Average slab sale under your chances{' '}
          <span className="font-mono tabular-nums">{money(slabCents)}</span>
        </p>
      ) : null}
    </div>
  );
}

function HurdleLine({ hurdle }: { hurdle: GemHurdle | null }) {
  if (!hurdle) return null;
  if (hurdle.status === 'always') {
    return (
      <p className="text-ink-secondary">
        PSA {hurdle.missGrade} and PSA {hurdle.hitGrade} both beat selling raw at these prices.
      </p>
    );
  }
  if (hurdle.status === 'impossible') {
    return (
      <p className="text-ink-secondary">
        Even a certain PSA {hurdle.hitGrade} does not beat selling raw at these prices.
      </p>
    );
  }
  if (hurdle.chancePct == null) return null;
  const pct =
    hurdle.chancePct >= 10 ? Math.ceil(hurdle.chancePct) : Math.ceil(hurdle.chancePct * 10) / 10;
  return (
    <p className="text-ink-secondary">
      If PSA {hurdle.hitGrade} and PSA {hurdle.missGrade} were the only results, it takes at least a{' '}
      <span className="font-mono tabular-nums text-ink-primary">{pct}%</span> chance of the{' '}
      {hurdle.hitGrade} to come out even. That is a bar to clear, not an estimate for this copy.
    </p>
  );
}
