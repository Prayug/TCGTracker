import React from 'react';
import { Artwork } from '../../../components/exchange/Artwork';
import { EditionCaption } from '../../../components/exchange/FeaturedPrint';
import { Basis, Price } from '../../../components/exchange/Price';
import { formatCurrency } from '../../../utils/cardDisplay';
import { cn } from '../../../lib/utils';
import { formatBracketRange, formatChance, formatGradePremium } from '../packPresentation';
import { versusPrice } from '../packSheetMath';
import type { ResolvedPull } from '../types';

/** What a pull is, in the words a collector would use for the caption line. */
function pullParts(pull: ResolvedPull): string[] {
  const card = pull.card;
  const parts: string[] = [];
  if (card.set?.name) parts.push(card.set.name);
  if (card.number) parts.push(`#${card.number}`);
  if (card.rarity) parts.push(card.rarity);
  parts.push(
    pull.kind === 'slab'
      ? `${pull.grader ?? 'PSA'} ${pull.grade ?? '10'} graded holder`
      : 'Raw, near mint'
  );
  return parts;
}

/**
 * The result of a simulated pull, filed like a print: the card art whole at
 * its own proportions, an editorial caption, the value with its basis and the
 * play-money result against the pack price. Nothing is drawn over the art.
 */
export const PackPullSheet: React.FC<{ pull: ResolvedPull; className?: string }> = ({
  pull,
  className,
}) => {
  const versus = versusPrice(pull);
  const premium =
    pull.kind === 'slab' ? formatGradePremium(pull.valueCents, pull.rawPriceCents) : null;
  return (
    <article
      className={cn(
        'grid shrink-0 grid-cols-1 items-start gap-5 sm:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] sm:gap-8',
        className
      )}
      aria-label={`${pull.card.name}, simulated pull`}
    >
      <div className="mx-auto w-[min(48vw,11rem)] sm:w-full">
        <Artwork
          card={{
            id: pull.card.id,
            name: pull.card.name,
            images: pull.card.images ?? null,
            number: pull.card.number ?? null,
            set: pull.card.set ? { id: pull.card.set.id, name: pull.card.set.name } : null,
          }}
          size="large"
          priority
        />
      </div>

      <div className="min-w-0 space-y-4">
        <EditionCaption name={pull.card.name} parts={pullParts(pull)} as="h3" />

        <div className="border-t border-rule-strong pt-3">
          <p className="text-[12.5px] text-ink-muted">
            {pull.kind === 'slab' ? 'Graded value' : 'Market value'}
          </p>
          <Price value={pull.valueCents / 100} size="lg" />
          <Basis
            className="mt-1"
            kind="Simulated pull"
            source="pool price, latest market row"
            asOf={pull.pricesTo}
          />
          {pull.kind === 'slab' && pull.rawPriceCents > 0 ? (
            <p className="mt-1 text-meta text-ink-muted">
              Raw copy{' '}
              <span className="font-mono tabular-nums">
                {formatCurrency(pull.rawPriceCents / 100)}
              </span>
              {premium ? ` · ${premium}` : ''}
            </p>
          ) : null}
        </div>

        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 border-t border-rule pt-3 text-[13px]">
          <dt className="text-ink-muted">Pack price</dt>
          <dd className="text-right font-mono tabular-nums">
            {formatCurrency(pull.pack.priceCents / 100)}
          </dd>
          <dt className="text-ink-muted">Versus price</dt>
          <dd
            className={cn(
              'text-right font-mono tabular-nums',
              versus.tone === 'gain' && 'text-gain',
              versus.tone === 'loss' && 'text-loss'
            )}
          >
            {versus.label}
          </dd>
          <dt className="text-ink-muted">Bracket rolled</dt>
          <dd className="text-right font-mono tabular-nums">
            {formatBracketRange(pull.bracket.minCents, pull.bracket.maxCents)}
            <span className="ml-1.5 font-sans text-ink-muted">
              {formatChance(pull.bracket.effectivePercent)}
            </span>
          </dd>
        </dl>
      </div>
    </article>
  );
};
