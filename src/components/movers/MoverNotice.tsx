import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { MoverView } from '../../utils/topMovers';
import { cn } from '@/lib/utils';

/**
 * The line a mover surface shows when the ranking is late, partial, empty or
 * failed: what happened, as of when, and somewhere to go meanwhile.
 */
export function MoverNotice({
  view,
  onRetry,
  explore = true,
  children,
  className,
}: {
  view: MoverView;
  onRetry?: () => void;
  /** Offer the catalog and recent sets as a way to keep going. */
  explore?: boolean;
  children?: ReactNode;
  className?: string;
}) {
  if (!view.title) return null;
  const problem = view.tone === 'problem';
  return (
    <div
      role={problem ? 'alert' : 'status'}
      data-mover-state={view.kind}
      className={cn('border-l-2 py-2 pl-3', problem ? 'border-loss' : 'border-warn', className)}
    >
      <p className="text-[13.5px] font-medium text-ink-primary">{view.title}</p>
      {view.detail ? (
        <p className="mt-0.5 max-w-[70ch] text-meta text-ink-secondary">{view.detail}</p>
      ) : null}
      {children}
      {explore || (view.canRetry && onRetry) ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
          {view.canRetry && onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              className="btn-secondary h-11 text-[12.5px] md:h-8"
            >
              Try again
            </button>
          ) : null}
          {explore ? (
            <>
              <Link
                to="/browse"
                className="inline-flex min-h-11 items-center text-accent hover:underline md:min-h-0"
              >
                Search the catalog
              </Link>
              <Link
                to="/sets"
                className="inline-flex min-h-11 items-center text-accent hover:underline md:min-h-0"
              >
                Browse recent sets
              </Link>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
