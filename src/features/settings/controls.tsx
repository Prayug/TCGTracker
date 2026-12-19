import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Small settings controls that the exchange kit does not have: an on/off
 * switch row, a segmented single choice and a percent field styled like the
 * kit's MoneyField.
 */

export function SettingSwitch({
  label,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  description?: ReactNode;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex min-h-[44px] items-start justify-between gap-4 py-3">
      <div className="min-w-0">
        <p id={`${id}-l`} className="text-[14px] font-medium text-ink-primary">
          {label}
        </p>
        {description ? (
          <p id={`${id}-d`} className="mt-0.5 max-w-[60ch] text-[12.5px] text-ink-muted">
            {description}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-labelledby={`${id}-l`}
        aria-describedby={description ? `${id}-d` : undefined}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className="group -my-1.5 disabled:cursor-not-allowed disabled:opacity-60 inline-flex h-11 w-14 shrink-0 items-center justify-center rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
      >
        <span
          aria-hidden
          className={cn(
            'relative inline-flex h-6 w-10 items-center rounded-full border transition-colors duration-150',
            checked
              ? 'border-ink-primary bg-ink-primary'
              : 'border-border-control bg-surface-inset group-hover:border-ink-muted'
          )}
        >
          <span
            className={cn(
              'absolute h-4 w-4 rounded-full transition-transform duration-150',
              checked ? 'translate-x-[19px] bg-surface-base' : 'translate-x-[3px] bg-ink-muted'
            )}
          />
        </span>
      </button>
    </div>
  );
}

export function ChoiceGroup<T extends string>({
  legend,
  value,
  options,
  onChange,
  hint,
}: {
  legend: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (next: T) => void;
  hint?: ReactNode;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0 py-3">
      <legend className="text-[14px] font-medium text-ink-primary">{legend}</legend>
      {hint ? <p className="mt-0.5 text-[12.5px] text-ink-muted">{hint}</p> : null}
      <div className="mt-2 flex flex-wrap gap-1 rounded-md border border-border-control p-0.5 sm:inline-flex">
        {options.map((option) => {
          const checked = option.value === value;
          return (
            <label
              key={option.value}
              className={cn(
                'inline-flex min-h-[44px] flex-1 cursor-pointer items-center justify-center rounded px-3 text-[13.5px] font-medium focus-within:outline focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-[var(--focus-ring)] sm:min-h-[36px] sm:flex-none',
                checked
                  ? 'bg-ink-primary text-surface-base'
                  : 'text-ink-secondary hover:bg-surface-hover hover:text-ink-primary'
              )}
            >
              <input
                type="radio"
                name={name}
                value={option.value}
                checked={checked}
                onChange={() => onChange(option.value)}
                className="sr-only"
              />
              {option.label}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export function PercentField({
  label,
  value,
  onChange,
  invalid = false,
  hint,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  invalid?: boolean;
  hint?: string;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-meta text-ink-secondary">
        {label}
      </label>
      <div className="relative mt-1">
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid || undefined}
          aria-describedby={hint ? `${id}-h` : undefined}
          className={cn(
            'h-11 w-full rounded-md border bg-surface-raised pl-3 pr-7 font-mono text-[16px] tabular-nums text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]',
            invalid ? 'border-loss' : 'border-border-control'
          )}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[15px] text-ink-muted"
        >
          %
        </span>
      </div>
      {hint ? (
        <p
          id={`${id}-h`}
          className={cn('mt-1 text-[11.5px]', invalid ? 'text-loss' : 'text-ink-muted')}
        >
          {hint}
        </p>
      ) : null}
    </div>
  );
}
