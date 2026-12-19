import { useEffect, useState } from 'react';
import { BookOpen, Check, Heart } from 'lucide-react';
import { Link } from 'react-router-dom';
import { markOnboardingStep } from '../../../components/common/OnboardingChecklist';
import { cardPath } from '../../../components/exchange/paths';
import { Price } from '../../../components/exchange/Price';
import type { IdentifyCandidate } from '../../../services/cardScannerApi';
import { cardWishlistService } from '../../../services/cardWishlistService';
import {
  OnePieceAmbiguousIdError,
  OnePiecePrintCandidate,
  onePieceApi,
} from '../../../services/onepieceApi';
import { pokemonApi } from '../../../services/pokemonApi';
import { setWishlistService } from '../../../services/setWishlistService';
import { PokemonCard } from '../../../types/pokemon';
import { AnyCard, getCardQuote, isPokemonCard, orderedFinishKeys } from '../../../utils/cardPrice';
import { PrintingChoice } from '../../capture/components/PrintingChoice';
import { AddToVaultModal } from '../../vault/components/AddToVaultModal';
import { finishName } from '../../vault/lots/lotModel';
import { candidateLine } from '../confidence';
import { MatchCompare } from './ScanVisuals';

type Catalog =
  | { state: 'loading' }
  | { state: 'found'; card: AnyCard }
  /** The print is not in the price catalog. Nothing else is substituted for it. */
  | { state: 'missing' }
  /** Several printings share the matched id: the collector picks one by catalog id. */
  | { state: 'ambiguous'; candidates: OnePiecePrintCandidate[] }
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
  onResolve,
  onEstimate,
  onScanAnother,
  savedToVault,
  onSaved,
  finish,
  onFinish,
}: {
  candidate: IdentifyCandidate;
  photo: string | null;
  onChange: () => void;
  /** The collector chose one of several printings; the draft now carries its catalog id. */
  onResolve: (next: IdentifyCandidate) => void;
  onEstimate: () => void;
  onScanAnother: () => void;
  /** These photos are already a vault lot: one photographed copy is saved once. */
  savedToVault: boolean;
  onSaved: () => void;
  /** The finish picked for this print (kept on the capture draft); null: the card's default. */
  finish: string | null;
  onFinish: (finish: string) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>({ state: 'loading' });
  const [vaultOpen, setVaultOpen] = useState(false);
  const [wishlisted, setWishlisted] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setCatalog({ state: 'loading' });
    setMessage(null);
    exactCard(candidate).then(
      (card) => {
        if (cancelled) return;
        setCatalog(card ? { state: 'found', card } : { state: 'missing' });
        if (card) markOnboardingStep('scan');
      },
      (err: unknown) => {
        if (cancelled) return;
        setCatalog(
          err instanceof OnePieceAmbiguousIdError && err.candidates.length > 0
            ? { state: 'ambiguous', candidates: err.candidates }
            : { state: 'failed' }
        );
      }
    );
    return () => {
      cancelled = true;
    };
  }, [candidate]);

  const card = catalog.state === 'found' ? catalog.card : null;
  const pokemon = card && isPokemonCard(card) ? card : null;
  const finishes = pokemon ? orderedFinishKeys(pokemon) : [];
  // One Piece records carry one price, so no finish is named for them.
  const quote = card ? getCardQuote(card, pokemon ? finish : null) : null;
  const vaultFinish = pokemon ? (quote?.finish ?? null) : null;

  const choosePrinting = (choice: OnePiecePrintCandidate) =>
    onResolve({
      ...candidate,
      cardId: choice.catalogId,
      name: choice.cardName,
      setCode: choice.setId,
      setName: choice.setName,
      number: choice.cardSetId,
    });

  return (
    <section data-confirmed-print={candidate.cardId} className="space-y-4">
      <div className="border-b border-rule pb-2">
        <h2 className="font-display text-h2 text-ink-primary">{candidate.name}</h2>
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
          {catalog.state === 'ambiguous' ? (
            <PrintingChoice
              requestedId={candidate.cardId}
              candidates={catalog.candidates}
              onChoose={choosePrinting}
            />
          ) : (
            <div>
              <p className="text-meta text-ink-muted">
                Market price, ungraded
                {vaultFinish ? ` · ${finishName(vaultFinish)}` : ''}
              </p>
              {catalog.state === 'loading' ? (
                <span className="skeleton mt-1 block h-6 w-24 rounded-sm" />
              ) : card ? (
                <Price
                  value={quote?.value ?? null}
                  size="lg"
                  unavailableLabel="No price on record"
                />
              ) : (
                <p className="text-[13px] text-ink-secondary">
                  {catalog.state === 'missing'
                    ? 'This print is not in the price catalog, so no price is shown. You can still estimate its condition.'
                    : 'The catalog did not answer, so no price is shown.'}
                </p>
              )}
            </div>
          )}

          {finishes.length > 1 && (
            <fieldset data-finish-choice>
              <legend className="text-meta text-ink-muted">Which finish is your copy?</legend>
              <div className="mt-1 flex flex-wrap gap-2">
                {finishes.map((key) => (
                  <label
                    key={key}
                    className={`inline-flex h-11 cursor-pointer items-center rounded-md border border-border-control px-3 text-[13px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--focus-ring)] sm:h-9 ${
                      vaultFinish === key
                        ? 'bg-ink-primary text-surface-base'
                        : 'bg-surface-raised text-ink-secondary hover:bg-surface-hover'
                    }`}
                  >
                    <input
                      type="radio"
                      name={`finish-${candidate.cardId}`}
                      value={key}
                      className="sr-only"
                      checked={vaultFinish === key}
                      disabled={savedToVault}
                      onChange={() => onFinish(key)}
                    />
                    {finishName(key)}
                  </label>
                ))}
              </div>
            </fieldset>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!card || savedToVault}
              onClick={() => setVaultOpen(true)}
              className="btn-primary h-11 sm:h-9"
            >
              {savedToVault ? (
                <Check className="h-4 w-4" aria-hidden />
              ) : (
                <BookOpen className="h-4 w-4" aria-hidden />
              )}
              {savedToVault ? 'In your vault' : 'Add to vault'}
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
              className="btn-secondary h-11 sm:h-9"
            >
              <Heart className={`h-4 w-4 ${wishlisted ? 'fill-current' : ''}`} aria-hidden />
              {wishlisted ? 'On your wishlist' : 'Add to wishlist'}
            </button>
            <button
              type="button"
              onClick={onEstimate}
              disabled={!photo}
              className="btn-secondary h-11 sm:h-9"
            >
              Estimate condition
            </button>
          </div>

          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
            {card ? (
              <Link to={cardPath(card.id)} className="text-accent hover:underline">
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
        finish={vaultFinish}
        marketReferenceCents={quote ? quote.cents : undefined}
        isOpen={vaultOpen && !savedToVault}
        onClose={() => setVaultOpen(false)}
        onSuccess={() => {
          setVaultOpen(false);
          // This photo is one copy: it is saved once. Scan another card to add more.
          onSaved();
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
