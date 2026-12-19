import { useId } from 'react';
import { cn } from '@/lib/utils';
import { CONDITIONS, type Condition } from './rangeMath';

/** A dollar field sized for a thumb: 44px tall, decimal keypad, mono figures. Parse with `parseMoney`. */
export function MoneyField({
  label,
  value,
  onChange,
  placeholder = '0.00',
  invalid = false,
  hint,
  inputRef,
  className,
}: {
  label: string;
  /** The text as typed; the parent parses it. */
  value: string;
  onChange: (text: string) => void;
  placeholder?: string;
  invalid?: boolean;
  /** Help or error text under the field. */
  hint?: string;
  inputRef?: (el: HTMLInputElement | null) => void;
  className?: string;
}) {
  const id = useId();
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-meta text-ink-secondary">
        {label}
      </label>
      <div className="relative mt-1">
        <span
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 font-mono text-[15px] text-ink-muted"
        >
          $
        </span>
        <input
          id={id}
          ref={inputRef}
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={hint ? `${id}-h` : undefined}
          className={cn(
            'h-11 w-full rounded-md border bg-surface-raised pl-7 pr-2 font-mono text-[16px] tabular-nums text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]',
            invalid ? 'border-loss' : 'border-border-control'
          )}
        />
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

/** Raw condition as five segmented buttons (NM LP MP HP DMG): one tap, no menu. */
export function ConditionPicker({
  value,
  onChange,
  label = 'Condition of this copy',
  className,
}: {
  value: Condition;
  onChange: (condition: Condition) => void;
  label?: string;
  className?: string;
}) {
  // Two pickers can be mounted for one entry (desk and phone placements); each needs its own group.
  const name = useId();
  return (
    <fieldset className={className}>
      <legend className="text-meta text-ink-secondary">{label}</legend>
      <div className="mt-1 grid h-11 grid-cols-5 overflow-hidden rounded-md border border-border-control">
        {CONDITIONS.map((c) => (
          <label
            key={c.key}
            title={c.label}
            className={cn(
              'flex cursor-pointer items-center justify-center border-l border-border-control font-mono text-[13px] first:border-l-0 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-[var(--focus-ring)]',
              value === c.key
                ? 'bg-ink-primary text-surface-base'
                : 'bg-surface-raised text-ink-secondary hover:bg-surface-hover'
            )}
          >
            <input
              type="radio"
              name={name}
              className="sr-only"
              checked={value === c.key}
              onChange={() => onChange(c.key)}
              aria-label={c.label}
            />
            {c.key}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
