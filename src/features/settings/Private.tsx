import type { ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { DETAIL_MASK, MONEY_MASK, setPrivacy, usePrivacy } from './privacy';

/**
 * Wrap a personal amount (cost, holding value, gain, budget, target).
 * Market prices are not personal: leave those unwrapped.
 */
export function PrivateMoney({ children, className }: { children: ReactNode; className?: string }) {
  const { hideMoney } = usePrivacy();
  if (!hideMoney) return <>{children}</>;
  return (
    <span
      className={cn('font-mono tabular-nums text-ink-muted', className)}
      data-private="money"
      title="Hidden while Hide my values is on"
    >
      <span aria-hidden>{MONEY_MASK}</span>
      <span className="sr-only">Amount hidden</span>
    </span>
  );
}

/** Wrap an identifying detail (note, location, date acquired, certificate number, email). */
export function PrivateDetail({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { hideDetails } = usePrivacy();
  if (!hideDetails) return <>{children}</>;
  return (
    <span
      className={cn('text-ink-muted', className)}
      data-private="detail"
      title="Hidden while Hide identifying details is on"
    >
      {DETAIL_MASK}
    </span>
  );
}

/**
 * One-tap switch for the money mask, for the top of personal screens (vault,
 * binders, yearbook) so a screenshot is one tap away.
 */
export function HideMoneyToggle({ className }: { className?: string }) {
  const { hideMoney } = usePrivacy();
  const Icon = hideMoney ? EyeOff : Eye;
  return (
    <button
      type="button"
      aria-pressed={hideMoney}
      onClick={() => setPrivacy({ hideMoney: !hideMoney })}
      className={cn(
        'inline-flex min-h-[44px] items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-ink-secondary',
        'hover:bg-surface-raised hover:text-ink-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
        className
      )}
    >
      <Icon className="h-4 w-4" aria-hidden strokeWidth={1.75} />
      {hideMoney ? 'Values hidden' : 'Hide my values'}
    </button>
  );
}
