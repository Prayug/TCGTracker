import type { OnePiecePrintCandidate } from '../../../services/onepieceApi';

/**
 * Several One Piece printings share the number the photo matched. The
 * collector picks theirs by catalog entry; the list keeps the catalog's order
 * and never shows or sorts by price, so price cannot steer the choice.
 */
export function PrintingChoice({
  requestedId,
  candidates,
  onChoose,
}: {
  requestedId: string;
  candidates: OnePiecePrintCandidate[];
  onChoose: (candidate: OnePiecePrintCandidate) => void;
}) {
  return (
    <div role="group" aria-labelledby="printing-choice-heading" data-printing-choice={requestedId}>
      <p id="printing-choice-heading" className="text-[13.5px] font-medium text-ink-primary">
        {candidates.length} printings carry {requestedId}. Which one is yours?
      </p>
      <p className="mt-0.5 text-meta text-ink-muted">
        No price is shown until you choose: parallels and reprints are priced separately.
      </p>
      <ul className="mt-2 divide-y divide-rule border-y border-rule">
        {candidates.map((candidate) => (
          <li key={candidate.catalogId}>
            <button
              type="button"
              onClick={() => onChoose(candidate)}
              data-catalog-id={candidate.catalogId}
              className="flex min-h-11 w-full items-baseline justify-between gap-3 px-1 py-2 text-left hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
            >
              <span className="min-w-0">
                <span className="block font-display text-[15px] text-ink-primary">
                  {candidate.cardName}
                </span>
                <span className="block text-meta text-ink-muted">
                  {candidate.setName} · {candidate.setId}
                </span>
              </span>
              <span className="shrink-0 font-mono text-[12px] tabular-nums text-ink-secondary">
                {candidate.cardImageId}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
