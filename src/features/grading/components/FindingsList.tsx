import type { GradingClaim, GradingResult } from '../../../types/grading';
import { orderedClaims } from '../findings';
import { isPictureSource } from '../pictureSource';

/**
 * Each finding with the side, crop and severity it came from, numbered to
 * match the marks on the straightened card, and what two photos cannot rule
 * out. Selecting a finding turns the loupe to its side.
 */
export function FindingsList({
  result,
  activeId,
  onSelect,
  className = '',
}: {
  result: GradingResult;
  activeId: string | null;
  onSelect: (claim: GradingClaim) => void;
  className?: string;
}) {
  const claims = orderedClaims(result);
  const cannot = Array.isArray(result.cannotRuleOut) ? result.cannotRuleOut : [];
  if (claims.length === 0 && cannot.length === 0) return null;

  return (
    <div className={`space-y-4 ${className}`}>
      {claims.length > 0 ? (
        <section aria-labelledby="findings-heading">
          <h3 id="findings-heading" className="text-h3 text-ink-primary">
            Findings on the card
          </h3>
          <ol className="mt-1 divide-y divide-rule border-y border-rule">
            {claims.map((claim, i) => {
              const active = claim.id === activeId;
              return (
                <li key={claim.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(claim)}
                    aria-pressed={active}
                    data-claim={claim.id}
                    className={`flex min-h-[44px] w-full items-start gap-3 px-1 py-2 text-left ${
                      active ? 'bg-surface-selected' : 'hover:bg-surface-hover'
                    }`}
                  >
                    <span className="w-5 shrink-0 pt-0.5 font-mono text-[12.5px] tabular-nums text-ink-muted">
                      {i + 1}
                    </span>
                    {isPictureSource(claim.crop) ? (
                      <img
                        src={claim.crop}
                        alt=""
                        className="h-12 w-12 shrink-0 rounded-sm border border-border-subtle bg-surface-inset object-contain"
                      />
                    ) : null}
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13.5px] text-ink-primary">{claim.label}</span>
                      <span className="block text-meta text-ink-muted">
                        {claim.side === 'back' ? 'Back' : 'Front'} · {claim.severity}
                        {claim.confidence != null
                          ? ` · ${Math.round(claim.confidence * 100)}% detector confidence`
                          : ''}
                        {claim.mergedFrom != null && claim.mergedFrom > 1
                          ? ` · ${claim.mergedFrom} overlapping detections counted once`
                          : ''}
                        {claim.affectsScore ? '' : ' · does not change the score'}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ) : null}

      {cannot.length > 0 ? (
        <section aria-labelledby="cannot-heading">
          <h3 id="cannot-heading" className="text-h3 text-ink-primary">
            What these photos cannot rule out
          </h3>
          <ul className="mt-1 space-y-1 text-[13px] text-ink-secondary">
            {cannot.map((item) => (
              <li key={item.kind}>{item.reason}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
