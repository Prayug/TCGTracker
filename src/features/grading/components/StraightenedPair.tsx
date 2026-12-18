import type { GradingClaim, GradingResult } from '../../../types/grading';
import { isPictureSource } from '../pictureSource';

/**
 * The photo as taken beside the perspective-corrected card the service
 * measured, so the collector can see that straightening hid nothing. Shown
 * only when the service sent the straightened image for this side.
 */
export function StraightenedPair({
  result,
  side,
  claims = [],
  activeId = null,
  className = '',
}: {
  result: GradingResult;
  side: 'front' | 'back';
  /** All findings in display order; those on this side are drawn, numbered to match the list. */
  claims?: GradingClaim[];
  activeId?: string | null;
  className?: string;
}) {
  const rectified = result.rectified?.[side];
  const original = side === 'back' ? result.backImageUrl : result.imageUrl;
  if (!isPictureSource(rectified) || !isPictureSource(original)) return null;
  return (
    <figure className={`border-t border-rule pt-3 ${className}`} data-straightened={side}>
      <figcaption className="text-[13.5px] font-medium text-ink-primary">
        Your {side} photo beside the straightened card
      </figcaption>
      <div className="mt-2 grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <img
            src={original}
            alt={`The ${side} as photographed`}
            className="block aspect-[3/4] w-full rounded-sm border border-border-subtle bg-surface-inset object-contain"
          />
          <p className="mt-1 text-meta text-ink-muted">As photographed</p>
        </div>
        <div className="relative min-w-0 self-start">
          <img
            src={rectified}
            alt={`The ${side} straightened for measuring`}
            className="block aspect-[63/88] w-full rounded-sm border border-border-subtle bg-surface-inset object-contain"
          />
          {claims.map((claim, i) =>
            claim.side === side && claim.regionSpace === 'rectified' && claim.region ? (
              <span
                key={claim.id}
                aria-hidden
                data-mark={claim.id}
                className={`pointer-events-none absolute border-2 ${
                  claim.id === activeId ? 'border-warn' : 'border-ink-primary'
                }`}
                style={{
                  left: `${claim.region.x * 100}%`,
                  top: `${claim.region.y * 100}%`,
                  width: `${claim.region.width * 100}%`,
                  height: `${claim.region.height * 100}%`,
                  // Keep the box on the image even though the caption sits below it.
                  maxHeight: 'calc(100% - 1.5rem)',
                }}
              >
                <span className="absolute left-0 top-0 bg-surface-raised px-0.5 font-mono text-[10.5px] leading-none text-ink-primary">
                  {i + 1}
                </span>
              </span>
            ) : null
          )}
          <p className="mt-1 text-meta text-ink-muted">Straightened for measuring</p>
        </div>
      </div>
      <p className="mt-1.5 text-meta text-ink-muted">
        A plain perspective correction: no smoothing, sharpening or colour change, so wear is not
        hidden.
      </p>
    </figure>
  );
}
