import { Link } from 'react-router-dom';
import { finishLabel } from './useCardResearch';
import type { LotLine } from './collectionLots';

/** Your copies of this card, from the vault: this finish first, each lot on one line. */
export function CollectionLots({ lines }: { lines: LotLine[] }) {
  if (lines.length === 0) {
    return <p className="text-[13px] text-ink-muted">Not in your collection.</p>;
  }
  const copies = lines.reduce((s, l) => s + l.quantity, 0);
  return (
    <div className="text-[13px]">
      <p>
        <span className="text-gold">
          You own {copies} {copies === 1 ? 'copy' : 'copies'}
        </span>{' '}
        in {lines.length} {lines.length === 1 ? 'lot' : 'lots'}.{' '}
        <Link to="/vault" className="text-accent hover:underline">
          Open in vault
        </Link>
      </p>
      <ul className="mt-1.5 hidden border-t border-rule sm:block">
        {lines.slice(0, 4).map((l) => (
          <li key={l.lotId} className="flex flex-wrap gap-x-2 border-b border-rule py-1.5">
            <span className="font-mono tabular-nums">{l.quantity}×</span>
            <span>{l.holding}</span>
            {!l.sameFinish && l.variant ? (
              <span className="text-ink-muted">· {finishLabel(l.variant)}</span>
            ) : null}
            <span className="ml-auto font-mono tabular-nums text-ink-secondary">{l.cost}</span>
          </li>
        ))}
      </ul>
      {lines.length > 4 ? (
        <p className="mt-1 hidden text-meta text-ink-muted sm:block">
          {lines.length - 4} more in the vault.
        </p>
      ) : null}
    </div>
  );
}
