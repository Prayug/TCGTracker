import { useId, useState, type Ref } from 'react';
import type { CatalogFacets, CatalogState, FacetOption, PriceBand } from './catalogFilters';
import { PRICE_BANDS } from './catalogFilters';
import { FINISH_LABEL, type Finish } from '../../components/collectible/finish';
import { cn } from '@/lib/utils';

interface FilterRailProps {
  state: CatalogState;
  /** Options for the current search with their counts. null while they load. */
  facets: CatalogFacets | null;
  typeLabel: string;
  onChange: (patch: Partial<CatalogState>) => void;
  onReset: () => void;
  activeCount: number;
  /** Receives focus when the panel opens, so the keyboard lands in the filters. */
  headingRef?: Ref<HTMLHeadingElement>;
  /** What the counts beside each option describe. */
  note: string;
}

const COLLAPSED = 8;

/** Rows are 44px tall wherever the panel is a touch drawer, and compact in the desktop rail. */
const ROW = 'min-h-[44px] lg:min-h-[32px]';

function FacetGroup({
  legend,
  name,
  options,
  value,
  onSelect,
  labelOf = (v) => v,
}: {
  legend: string;
  name: string;
  options: FacetOption[];
  value: string;
  onSelect: (value: string) => void;
  labelOf?: (value: string) => string;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  if (options.length === 0 && !value) return null;
  const shown = expanded ? [...options] : options.slice(0, COLLAPSED);
  // Keep the selected option visible when the list is collapsed, and when it is
  // not among this search's options at all (a filter carried in from a link).
  if (value && !shown.some((o) => o.value === value)) {
    shown.push(options.find((o) => o.value === value) ?? { value });
  }
  return (
    <fieldset className="border-t border-rule py-3">
      <legend className="float-left mb-1.5 w-full text-h3">{legend}</legend>
      <div className="clear-both space-y-px">
        <Radio
          id={`${id}-any`}
          name={name}
          checked={!value}
          onChange={() => onSelect('')}
          label="Any"
        />
        {shown.map((o, i) => (
          <Radio
            key={o.value}
            id={`${id}-${i}`}
            name={name}
            checked={value === o.value}
            onChange={() => onSelect(o.value)}
            label={labelOf(o.value)}
            count={o.count}
          />
        ))}
      </div>
      {options.length > COLLAPSED ? (
        <button
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className={cn(
            ROW,
            'mt-1 inline-flex items-center px-1.5 text-[12.5px] text-accent hover:underline'
          )}
          aria-expanded={expanded}
        >
          {expanded ? 'Show fewer' : `Show all ${options.length}`}
        </button>
      ) : null}
    </fieldset>
  );
}

function Radio({
  id,
  name,
  checked,
  onChange,
  label,
  count,
}: {
  id: string;
  name: string;
  checked: boolean;
  onChange: () => void;
  label: string;
  count?: number;
}) {
  return (
    <label
      htmlFor={id}
      className={cn(
        ROW,
        'flex cursor-pointer items-center gap-2 rounded-md px-1.5 text-[13px] hover:bg-surface-hover',
        checked ? 'text-ink-primary' : 'text-ink-secondary'
      )}
    >
      <input
        id={id}
        type="radio"
        name={name}
        checked={checked}
        onChange={onChange}
        className="h-4 w-4 shrink-0 accent-[var(--accent)] lg:h-3.5 lg:w-3.5"
      />
      <span className={cn('min-w-0 flex-1 truncate', checked && 'font-medium')} title={label}>
        {label}
      </span>
      {count != null ? (
        <span className="font-mono text-[11.5px] tabular-nums text-ink-muted">
          <span aria-hidden>{count.toLocaleString()}</span>
          <span className="sr-only">
            {count.toLocaleString()} {count === 1 ? 'card' : 'cards'}
          </span>
        </span>
      ) : null}
    </label>
  );
}

function PendingGroups() {
  return (
    <div role="status" className="border-t border-rule py-3">
      <span className="sr-only">Loading filter options</span>
      <div className="space-y-2.5" aria-hidden>
        {[70, 85, 60, 75, 50, 80].map((w, i) => (
          <div key={i} className="skeleton h-4 rounded" style={{ width: `${w}%` }} />
        ))}
      </div>
    </div>
  );
}

/**
 * The catalog's filters. Options and counts describe every card matching the
 * current search, not the cards loaded so far, so a filter never leads to an
 * empty page you could not have predicted.
 */
export function FilterRail({
  state,
  facets,
  typeLabel,
  onChange,
  onReset,
  activeCount,
  headingRef,
  note,
}: FilterRailProps) {
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between pb-2">
        <h2 ref={headingRef} tabIndex={-1} className="text-h2 focus:outline-none">
          Filters
        </h2>
        {activeCount > 0 ? (
          <button
            type="button"
            onClick={onReset}
            className={cn(ROW, 'px-1.5 text-[12.5px] text-accent hover:underline lg:min-h-0')}
          >
            Clear {activeCount}
            <span className="sr-only"> {activeCount === 1 ? 'filter' : 'filters'}</span>
          </button>
        ) : null}
      </div>
      <fieldset className="border-t border-rule py-3">
        <legend className="float-left mb-1.5 w-full text-h3">Market price</legend>
        <div className="clear-both space-y-px">
          <Radio
            id={`${id}-p-all`}
            name={`${id}-price`}
            checked={state.price === 'all'}
            onChange={() => onChange({ price: 'all' })}
            label="Any, including unpriced"
          />
          {PRICE_BANDS.map((b) => (
            <Radio
              key={b.value}
              id={`${id}-p-${b.value}`}
              name={`${id}-price`}
              checked={state.price === b.value}
              onChange={() => onChange({ price: b.value as PriceBand })}
              label={b.label}
            />
          ))}
        </div>
      </fieldset>
      {facets ? (
        <>
          <FacetGroup
            legend="Set"
            name={`${id}-set`}
            options={facets.sets}
            value={state.set}
            onSelect={(set) => onChange({ set })}
          />
          <FacetGroup
            legend="Rarity"
            name={`${id}-rarity`}
            options={facets.rarities}
            value={state.rarity}
            onSelect={(rarity) => onChange({ rarity })}
          />
          <FacetGroup
            legend={typeLabel}
            name={`${id}-type`}
            options={facets.types}
            value={state.type}
            onSelect={(type) => onChange({ type })}
          />
          <FacetGroup
            legend="Finish"
            name={`${id}-finish`}
            options={facets.finishes}
            value={state.finish}
            onSelect={(finish) => onChange({ finish: finish as Finish | '' })}
            labelOf={(v) => FINISH_LABEL[v as Finish] ?? v}
          />
        </>
      ) : (
        <PendingGroups />
      )}
      <p className="border-t border-rule pt-3 text-[11.5px] leading-relaxed text-ink-muted">
        {note} Price bands use the TCGplayer Near Mint market estimate and leave out cards with no
        price.
      </p>
    </div>
  );
}
