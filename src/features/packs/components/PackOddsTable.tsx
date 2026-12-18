import React from 'react';
import { cn } from '../../../lib/utils';
import { bracketChance, formatBracketRange, formatChance } from '../packPresentation';
import type { CatalogMode, PoolSummary } from '../types';

interface PackOddsTableProps {
  mode: CatalogMode;
  pool: PoolSummary;
  /** Whether a bracket can also resolve to a graded slab in this game. */
  slabs: boolean;
  boosted?: boolean;
  packName: string;
  className?: string;
}

function formatDay(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Where the numbers come from, in one sentence a collector can check. */
export function oddsSourceLine(pool: PoolSummary, slabs: boolean): string {
  const values = slabs
    ? 'Card values are the latest market price for each card, or a verified PSA 10 price for a slab'
    : 'Card values are the latest market price for each card';
  if (pool.status !== 'ready') {
    return `Bracket chances are set by this simulator, not taken from a real product. ${values}.`;
  }
  const asOf = formatDay(pool.pricesTo);
  const count = pool.cards != null ? `${pool.cards.toLocaleString('en-US')} cards` : 'the pool';
  return `Bracket chances are set by this simulator, not taken from a real product. ${values}, across ${count}${asOf ? ` priced up to ${asOf}` : ''}.`;
}

export const PackOddsTable: React.FC<PackOddsTableProps> = ({
  mode,
  pool,
  slabs,
  boosted = false,
  packName,
  className,
}) => {
  const anyEmpty = mode.brackets.some((bracket) => bracket.available === false);
  return (
    <div className={className}>
      <table className="w-full text-[13px]">
        <caption className="sr-only">
          {packName} pull rates{boosted ? ', boosted' : ''}
        </caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">Pull value</th>
            <th scope="col">Chance</th>
          </tr>
        </thead>
        <tbody>
          {mode.brackets.map((bracket) => {
            const off = bracket.available === false;
            const chance = bracketChance(bracket);
            return (
              <tr key={bracket.index} className={cn(off && 'text-ink-muted')}>
                <th scope="row" className="w-28 py-1 text-left font-normal text-ink-secondary">
                  <span className={cn('font-mono tabular-nums', off && 'line-through')}>
                    {formatBracketRange(bracket.minCents, bracket.maxCents)}
                  </span>
                </th>
                <td className="py-1">
                  <span className="flex items-center gap-2">
                    <span
                      className="h-1.5 flex-1 overflow-hidden rounded-sm bg-surface-hover"
                      aria-hidden
                    >
                      <span
                        className="block h-full bg-ink-secondary"
                        style={{ width: `${Math.min(chance, 100)}%` }}
                      />
                    </span>
                    <span className="w-14 text-right font-mono tabular-nums">
                      {formatChance(chance)}
                    </span>
                  </span>
                  {off ? (
                    <span className="block text-[11.5px] text-ink-muted">
                      No cards in the pool at this price (listed at{' '}
                      {formatChance(bracket.configuredPercent)})
                    </span>
                  ) : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 max-w-[62ch] text-[12px] leading-relaxed text-ink-muted">
        {oddsSourceLine(pool, slabs)}
        {anyEmpty
          ? ' A bracket with no cards is switched off and the others are scaled up to 100%; a pull never comes from outside its bracket.'
          : ''}
      </p>
    </div>
  );
};
