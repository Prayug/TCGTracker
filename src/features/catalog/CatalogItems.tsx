import { Fragment, useEffect, useState } from 'react';
import { Heart, Plus } from 'lucide-react';
import type { PokemonCard } from '../../types/pokemon';
import type { AnyCard } from '../../utils/cardPrice';
import { cardWishlistService } from '../../services/cardWishlistService';
import { CardArt } from '../../components/exchange/CardArt';
import { HolographicCard } from '../../components/collectible/HolographicCard';
import { finishOf } from '../../components/collectible/finish';
import { Delta, Price } from '../../components/exchange/Price';
import { cardPath } from '../../contexts/CardModalContext';
import { cardMove } from './catalogFilters';
import { resultQuote, type ResultQuote } from './resultQuote';
import { cn } from '@/lib/utils';

type Game = 'pokemon' | 'onepiece';

export interface CatalogItemActions {
  onOpen: (card: AnyCard) => void;
  onAdd: (card: AnyCard) => void;
  /** Quick preview that grows out of the tile (shared layout id). Falls back to onOpen. */
  onPreview?: (card: AnyCard, layoutId: string) => void;
}

function useWishlisted(card: AnyCard, game: Game) {
  const [on, setOn] = useState(() => cardWishlistService.isWishlisted(card.id, game));
  useEffect(() => {
    const sync = () => setOn(cardWishlistService.isWishlisted(card.id, game));
    sync();
    window.addEventListener('tcg:wishlist-updated', sync);
    return () => window.removeEventListener('tcg:wishlist-updated', sync);
  }, [card.id, game]);
  return [on, () => setOn(cardWishlistService.toggle(card as PokemonCard, game))] as const;
}

/** Action buttons grow to a 44px target on touch screens, where there is no hover to aim with. */
const ACTION =
  'grid h-8 w-8 place-items-center rounded-md hover:bg-surface-hover [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11';

/**
 * The basis line under a result's price; the receipt reference rides along for the detail
 * page to match. `wrap` lets it take a second line in a narrow column so the date is never cut.
 */
function QuoteBasis({
  quote,
  className,
  wrap = false,
}: {
  quote: ResultQuote;
  className?: string;
  wrap?: boolean;
}) {
  if (!quote.basis) return null;
  return (
    <span
      className={cn(
        'block font-sans text-[11.5px] leading-tight text-ink-muted',
        wrap ? 'whitespace-normal' : 'truncate',
        className
      )}
      title={quote.traceRef ? `${quote.basis}. Receipt ${quote.traceRef}` : quote.basis}
    >
      {wrap
        ? // Wrap only between parts, so "Dec 18" or "Unlimited holo" never splits.
          quote.basis.split(' · ').map((part, i) => (
            <Fragment key={i}>
              {i > 0 ? ' · ' : ''}
              <span className="whitespace-nowrap">{part}</span>
            </Fragment>
          ))
        : quote.basis}
    </span>
  );
}

/**
 * The printed number, or for a One Piece parallel art the image id that tells it
 * apart ("OP05-119_p2"): every art of a number shares the number and usually the name.
 */
function printCode(card: AnyCard): string {
  const art = (card as { cardImageId?: string }).cardImageId;
  return art && card.number && art !== card.number && art.startsWith(card.number)
    ? art
    : (card.number ?? '');
}

function subtitle(card: AnyCard): string {
  const code = printCode(card);
  return [card.set?.name, code ? `No. ${code}` : null].filter(Boolean).join(' · ');
}

/**
 * Set and number on one line; a long set name gives way so the number is never cut.
 * `numberFirst` leads with the number, for columns too narrow to show any of the set.
 */
function Subtitle({
  card,
  className,
  numberFirst = false,
}: {
  card: AnyCard;
  className?: string;
  numberFirst?: boolean;
}) {
  const code = printCode(card);
  const set = card.set?.name;
  if (numberFirst && code) {
    return (
      <span
        className={cn('flex min-w-0 text-meta text-ink-muted', className)}
        title={subtitle(card)}
      >
        <span className="shrink-0 whitespace-nowrap">No. {code}</span>
        {set ? <span className="truncate">{`\u00a0· ${set}`}</span> : null}
      </span>
    );
  }
  return (
    <span className={cn('flex min-w-0 text-meta text-ink-muted', className)} title={subtitle(card)}>
      {set ? <span className="truncate">{set}</span> : null}
      {code ? (
        <span className="shrink-0 whitespace-nowrap">
          {set ? '\u00a0· ' : ''}No. {code}
        </span>
      ) : null}
    </span>
  );
}

/**
 * Collector grid tile: artwork first, then identity, then a mono price.
 * Actions sit under the price. On pointer devices they appear on hover or
 * focus; on touch they are always visible, since there is no hover.
 */
export function CatalogTile({
  card,
  game,
  onOpen,
  onAdd,
  onPreview,
  layoutId,
  dense = false,
}: { card: AnyCard; game: Game; layoutId: string; dense?: boolean } & CatalogItemActions) {
  const [wished, toggleWish] = useWishlisted(card, game);
  const quote = resultQuote(card);
  const move = cardMove(card, '7d');
  return (
    <article className="group relative min-w-0" data-card-id={card.id}>
      <HolographicCard
        card={card as PokemonCard}
        layoutId={layoutId}
        // Foil and tilt only on large tiles; dense grids stay calm.
        level={!dense && finishOf(card as PokemonCard) !== 'none' ? 'featured' : 'standard'}
        interactive={!dense}
        elevated={!dense}
        label={`${card.name}, ${subtitle(card)}`}
        onSelect={() => (onPreview ? onPreview(card, layoutId) : onOpen(card))}
      />
      <div className={cn('min-w-0', dense ? 'mt-1.5' : 'mt-2.5')}>
        <p
          className={cn(
            'truncate font-medium leading-snug',
            dense ? 'text-[12.5px]' : 'text-[13.5px]'
          )}
          title={card.name}
        >
          {/* The art opens the quick preview; the name goes straight to research (or a new tab). */}
          <a
            href={cardPath(card.id)}
            onClick={(e) => {
              if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onOpen(card);
            }}
            className="hover:underline"
          >
            {card.name}
          </a>
        </p>
        {dense ? null : <Subtitle card={card} />}
        <div className="mt-1 flex items-start justify-between gap-2">
          {/* On a narrow tile the change wraps under the price instead of running under the actions. */}
          <div
            className="flex min-w-0 flex-wrap items-baseline gap-x-2"
            data-receipt={quote.traceRef ?? undefined}
          >
            <Price value={quote.price} size="sm" />
            {move != null && !dense ? <Delta pct={move} /> : null}
          </div>
          <div className="flex shrink-0 gap-0.5 transition-opacity duration-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100">
            <button
              type="button"
              onClick={toggleWish}
              aria-pressed={wished}
              aria-label={wished ? `Remove ${card.name} from wishlist` : `Wishlist ${card.name}`}
              className={cn(ACTION, wished ? 'text-loss' : 'text-ink-secondary')}
            >
              <Heart className="h-4 w-4" fill={wished ? 'currentColor' : 'none'} aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => onAdd(card)}
              aria-label={`Add ${card.name} to collection`}
              className={cn(ACTION, 'text-ink-secondary hover:text-ink-primary')}
            >
              <Plus className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
        {/* The basis takes the tile's full width so the observation date is never cut. */}
        {dense ? null : <QuoteBasis quote={quote} className="mt-0.5" />}
      </div>
    </article>
  );
}

export function CatalogGrid({
  cards,
  game,
  dense = false,
  ...actions
}: { cards: AnyCard[]; game: Game; dense?: boolean } & CatalogItemActions) {
  return (
    <ul
      className={cn(
        'grid',
        dense
          ? 'grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6'
          : 'grid-cols-2 gap-x-4 gap-y-9 sm:grid-cols-3 md:gap-x-7 lg:grid-cols-4 2xl:grid-cols-5'
      )}
    >
      {cards.map((card, i) => (
        <li key={`${card.id}-${i}`} className="min-w-0">
          <CatalogTile
            card={card}
            game={game}
            dense={dense}
            layoutId={`cat-${card.id}-${i}`}
            {...actions}
          />
        </li>
      ))}
    </ul>
  );
}

function TableRow({
  card,
  game,
  onOpen,
  onAdd,
}: { card: AnyCard; game: Game } & CatalogItemActions) {
  const [wished, toggleWish] = useWishlisted(card, game);
  const d7 = cardMove(card, '7d');
  const d30 = cardMove(card, '30d');
  const quote = resultQuote(card);
  return (
    <tr className="group" data-card-id={card.id}>
      <td className="w-12 pr-0">
        <span className="block w-9">
          <CardArt card={card} flat />
        </span>
      </td>
      <td className="max-w-[18rem]">
        <button
          type="button"
          onClick={() => onOpen(card)}
          className="block max-w-[30vw] truncate text-left font-medium hover:underline sm:max-w-[18rem]"
        >
          {card.name}
        </button>
        <Subtitle card={card} numberFirst className="max-w-[30vw] sm:max-w-[18rem] md:hidden" />
      </td>
      <td className="hidden max-w-[14rem] truncate text-ink-secondary md:table-cell">
        {card.set?.name}
      </td>
      <td className="num hidden text-ink-secondary lg:table-cell">{printCode(card) || '—'}</td>
      <td className="hidden max-w-[10rem] truncate text-ink-secondary xl:table-cell">
        {card.rarity || '—'}
      </td>
      <td className="num" data-receipt={quote.traceRef ?? undefined}>
        <Price value={quote.price} size="sm" />
        <QuoteBasis quote={quote} wrap className="ml-auto max-w-[9rem] sm:max-w-none" />
        {/* The 7-day column is hidden on a phone; its change stays with the price. */}
        {d7 != null ? (
          <span className="block sm:hidden">
            <Delta pct={d7} />
          </span>
        ) : null}
      </td>
      <td className="num hidden sm:table-cell">
        <Delta pct={d7} />
      </td>
      <td className="num hidden lg:table-cell">
        <Delta pct={d30} />
      </td>
      <td className="w-11 text-right sm:w-[4.5rem]">
        {/* Stacked on a phone, so both actions stay on screen instead of in a sideways scroll. */}
        <span className="inline-flex flex-col sm:flex-row">
          <button
            type="button"
            onClick={toggleWish}
            aria-pressed={wished}
            aria-label={wished ? `Remove ${card.name} from wishlist` : `Wishlist ${card.name}`}
            className={cn(ACTION, wished ? 'text-loss' : 'text-ink-muted')}
          >
            <Heart className="h-4 w-4" fill={wished ? 'currentColor' : 'none'} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => onAdd(card)}
            aria-label={`Add ${card.name} to collection`}
            className={cn(ACTION, 'text-ink-muted hover:text-ink-primary')}
          >
            <Plus className="h-4 w-4" aria-hidden />
          </button>
        </span>
      </td>
    </tr>
  );
}

/** Research list: a real table, so columns align and can be scanned. */
export function CatalogTable({
  cards,
  game,
  ...actions
}: { cards: AnyCard[]; game: Game } & CatalogItemActions) {
  return (
    <div className="overflow-x-auto">
      <table className="ledger ledger-tight w-full">
        <caption className="sr-only">
          Catalog results. Market is the Near Mint market quote for the card&apos;s default finish,
          with its finish and observation date under it; changes compare it with the same source 7
          and 30 days earlier.
        </caption>
        <thead>
          <tr>
            <th scope="col">
              <span className="sr-only">Artwork</span>
            </th>
            <th scope="col">Card</th>
            <th scope="col" className="hidden md:table-cell">
              Set
            </th>
            <th scope="col" className="num hidden lg:table-cell">
              No.
            </th>
            <th scope="col" className="hidden xl:table-cell">
              Rarity
            </th>
            <th scope="col" className="num">
              Market
            </th>
            <th scope="col" className="num hidden sm:table-cell">
              7 days
            </th>
            <th scope="col" className="num hidden lg:table-cell">
              30 days
            </th>
            <th scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {cards.map((card, i) => (
            <TableRow key={`${card.id}-${i}`} card={card} game={game} {...actions} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
