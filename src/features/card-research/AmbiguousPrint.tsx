import { Link } from 'react-router-dom';
import { cardPath } from '../../components/exchange/paths';
import type { AmbiguousCardQuote } from './quote';

/**
 * Several One Piece printings share this image id, so no single price can be
 * shown for it. The collector picks the printing; the list keeps the catalog's
 * order and is never sorted or pre-selected by price.
 */
export function AmbiguousPrint({ candidates }: { candidates: AmbiguousCardQuote['candidates'] }) {
  return (
    <div role="status" aria-live="polite">
      <p className="text-[15px] font-medium text-ink-primary">Which printing is this copy?</p>
      <p className="mt-1 max-w-[60ch] text-meta text-ink-muted">
        {candidates.length > 1
          ? `${candidates.length} printings share this image, and each has its own price. Choose the one in front of you to see its price and receipt.`
          : 'More than one printing shares this image, and each has its own price. Open the exact printing to see its price and receipt.'}
      </p>
      {candidates.length > 0 ? (
        <ul className="mt-3 divide-y divide-rule border-y border-rule">
          {candidates.map((c) => {
            // The candidates share the image id that made this ambiguous, so only the catalog id
            // names one printing: linking by image id would land back on this same choice.
            const mark = c.setId ?? c.cardSetId ?? c.cardImageId ?? '';
            return (
              <li key={c.catalogId}>
                <Link
                  to={cardPath(c.catalogId)}
                  className="flex min-h-11 items-center justify-between gap-3 py-2 text-[14px] hover:bg-surface-hover"
                >
                  <span className="min-w-0">
                    <span className="block truncate font-serif text-[15px]">
                      {c.cardName ?? 'Unnamed printing'}
                    </span>
                    <span className="block text-meta text-ink-muted">
                      {[c.setName, c.cardSetId].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-meta text-ink-secondary">{mark}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
