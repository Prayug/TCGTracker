import React from 'react';
import { cn } from '../../../lib/utils';
import { formatBracketRange } from '../packPresentation';
import { bracketShare, bracketStanding, type BracketStanding } from '../packSheetMath';
import type { CatalogBracket } from '../types';

const TONE: Record<BracketStanding, string> = {
  above: 'bg-ink-primary',
  straddles: 'bg-ink-muted',
  below: 'bg-ink-faint',
};

/** The swatch that ties the strip's darkest segments to the "beats the price" figure. */
export const BeatsSwatch: React.FC = () => (
  <span className="mr-1.5 inline-block h-2 w-2 bg-ink-primary align-[0.05em]" aria-hidden />
);

/**
 * A pack's spread of outcomes on one rule, cheapest bracket on the left: each
 * segment is a price bracket as wide as its chance. The boldest segments are priced
 * above the pack, so the shape answers "how often does this pack pay for
 * itself" at a glance. The exact figures live in the pull-rate table; this
 * strip only draws them, so it is hidden from screen readers.
 */
export const PackRateStrip: React.FC<{
  brackets: CatalogBracket[];
  priceCents: number;
  className?: string;
}> = ({ brackets, priceCents, className }) => {
  const live = brackets
    .filter((bracket) => bracketShare(bracket) > 0)
    .sort((a, b) => a.minCents - b.minCents);
  const total = live.reduce((sum, bracket) => sum + bracketShare(bracket), 0);
  if (live.length === 0 || total <= 0) return null;
  const first = live[0];
  const last = live[live.length - 1];
  return (
    <div className={cn('space-y-1', className)} aria-hidden data-testid="pack-rate-strip">
      <div className="flex h-2.5 w-full gap-px overflow-hidden rounded-sm">
        {live.map((bracket) => {
          const standing = bracketStanding(bracket, priceCents);
          return (
            <span
              key={bracket.index}
              data-standing={standing}
              className={cn('h-full min-w-[2px]', TONE[standing])}
              style={{ width: `${(bracketShare(bracket) / total) * 100}%` }}
            />
          );
        })}
      </div>
      <div className="flex justify-between gap-3 font-mono text-[11.5px] tabular-nums text-ink-muted">
        <span>{formatBracketRange(first.minCents, first.maxCents)}</span>
        {last !== first ? <span>{formatBracketRange(last.minCents, last.maxCents)}</span> : null}
      </div>
    </div>
  );
};
