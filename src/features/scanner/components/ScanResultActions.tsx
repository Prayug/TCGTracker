import { useEffect, useState } from 'react';
import { BookOpen, Heart } from 'lucide-react';
import { Link } from 'react-router-dom';
import { markOnboardingStep } from '../../../components/common/OnboardingChecklist';
import { cardPath } from '../../../components/exchange/paths';
import { Price } from '../../../components/exchange/Price';
import type { IdentifyCandidate } from '../../../services/cardScannerApi';
import { cardWishlistService } from '../../../services/cardWishlistService';
import { onePieceApi } from '../../../services/onepieceApi';
import { pokemonApi } from '../../../services/pokemonApi';
import { setWishlistService } from '../../../services/setWishlistService';
import { PokemonCard } from '../../../types/pokemon';
import { AnyCard, getCardPrice } from '../../../utils/cardPrice';
import { AddToVaultModal } from '../../vault/components/AddToVaultModal';
import { candidateLine } from '../confidence';
import { MatchCompare } from './ScanVisuals';

type Catalog =
  | { state: 'loading' }
  | { state: 'found'; card: AnyCard }
  /** The print is not in the price catalog. Nothing else is substituted for it. */
  | { state: 'missing' }
  | { state: 'failed' };

/** Look a print up by its exact id. A near match is never used in its place. */
async function exactCard(candidate: IdentifyCandidate): Promise<AnyCard | null> {
  return candidate.game === 'onepiece'
    ? onePieceApi.getCardById(candidate.cardId)
    : pokemonApi.getCardById(candidate.cardId);
}

/**
 * The print the collector confirmed, with its catalog entry and price. This is
 * the first point at which a price is fetched or shown.
 */
export function ConfirmedPrint({
  candidate,
  photo,
  onChange,
  onEstimate,
  onScanAnother,
}: {
  candidate: IdentifyCandidate;
  photo: string | null;
  onChange: () => void;
  onEstimate: () => void;
  onScanAnother: () => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>({ state: 'loading' });
  const [vaultOpen, setVaultOpen] = useState(false);
  const [wishlisted, setWishlisted] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCatalog({ state: 'loading' });
    exactCard(candidate).then(
      (card) => {
        if (cancelled) return;
        setCatalog(card ? { state: 'found', card } : { state: 'missing' });
        if (card) markOnboardingStep('scan');
      },
      () => {
        if (!cancelled) setCatalog({ state: 'failed' });
      }
    );
    return () => {
      cancelled = true;
    };
  }, [candidate]);

  const card = catalog.state === 'found' ? catalog.card : null;
  const price = card ? getCardPrice(card) : null;

  return (
    <section data-confirmed-print={candidate.cardId} className="space-y-4">
      <div className="border-b border-rule pb-2">
        <h2 className="text-h2 text-ink-primary">{candidate.name}</h2>
        <p className="mt-0.5 text-[13px] text-ink-secondary">{candidateLine(candidate)}</p>
        <p className="mt-0.5 text-meta text-ink-muted">You confirmed this print.</p>
      </div>

      <div className="grid gap-5 sm:grid-cols-[minmax(0,22rem)_1fr] sm:items-start">
        <MatchCompare
          photo={photo}
          card={{
            name: candidate.name,
            image: card?.images,
            number: candidate.number ?? undefined,
            set: candidate.setName ?? undefined,
          }}
          confidence={candidate.score}
        />

        <div className="space-y-3">
          <div>
            <p className="text-meta text-ink-muted">Market price, ungraded</p>
            {catalog.state === 'loading' ? (
              <span className="skeleton mt-1 block h-6 w-24 rounded-sm" />
            ) : card ? (
              <Price value={price} size="lg" unavailableLabel="No price on record" />
            ) : (
              <p className="text-[13px] text-ink-secondary">
                {catalog.state === 'missing'
                  ? 'This print is not in the price catalog, so no price is shown. You can still estimate its condition.'
                  : 'The catalog did not answer, so no price is shown.'}
              </p>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!card}
              onClick={() => setVaultOpen(true)}
              className="btn-primary"
            >
              <BookOpen className="h-4 w-4" aria-hidden />
              Add to vault
            </button>
            <button
              type="button"
              disabled={!card}
              aria-pressed={wishlisted}
              onClick={() => {
                if (!card) return;
                const now = cardWishlistService.toggle(card, candidate.game);
                setWishlisted(now);
                setMessage(now ? 'Added to your wishlist' : 'Removed from your wishlist');
              }}
              className="btn-secondary"
            >
              <Heart className={`h-4 w-4 ${wishlisted ? 'fill-current' : ''}`} aria-hidden />
              {wishlisted ? 'On your wishlist' : 'Add to wishlist'}
            </button>
            <button type="button" onClick={onEstimate} disabled={!photo} className="btn-secondary">
              Estimate condition
            </button>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
            {card ? (
              <Link to={cardPath(candidate.cardId)} className="text-accent hover:underline">
                Open the card page
              </Link>
            ) : null}
            <button type="button" onClick={onChange} className="text-accent hover:underline">
              Not this print
            </button>
            <button type="button" onClick={onScanAnother} className="text-accent hover:underline">
              Scan another card
            </button>
          </div>

          {message && (
            <p className="text-meta text-ink-muted" aria-live="polite">
              {message}
            </p>
          )}
        </div>
      </div>

      <AddToVaultModal
        card={card as PokemonCard | null}
        game={candidate.game}
        isOpen={vaultOpen}
        onClose={() => setVaultOpen(false)}
        onSuccess={() => {
          setVaultOpen(false);
          setMessage('Added to vault');
          markOnboardingStep('vault');
          if (card && 'set' in card && card.set?.id) {
            setWishlistService.removeFromWishlist(card.set.id, card.id);
          }
        }}
      />
    </section>
  );
}
