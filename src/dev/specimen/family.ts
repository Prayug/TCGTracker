import type { PokemonSet } from '../../types/pokemon';
import type { ArtworkSource } from '../../components/exchange/Artwork';
import type { PrintFrame } from '../../components/exchange/PrintStrip';
import type { AnyCard, Sibling } from '../compositions/c/model';

/** The art source for a catalog card, filed under the band it is shown in. */
export function artOf(card: AnyCard, band?: { id: string; name: string }): ArtworkSource {
  const productId = (card as { tcgplayer?: { productId?: string | number } }).tcgplayer?.productId;
  return {
    id: card.id,
    name: card.name,
    images: card.images,
    number: card.number,
    set: band ?? { id: card.set.id, name: card.set.name },
    tcgplayer: productId != null ? { productId } : null,
  };
}

/**
 * A frame for `PrintStrip`, `FamilyScale` and `FeaturedPrint` from the
 * contact-sheet model's sibling. A graded holder keeps its grader and grade
 * as the caption and its sold count as the second line.
 */
export function toPrintFrame(s: Sibling, sets?: Map<string, PokemonSet>): PrintFrame {
  const set = sets?.get(s.band.id.toLowerCase());
  const released = set?.releaseDate ?? s.band.releaseDate;
  return {
    key: s.key,
    kind: s.kind,
    art: artOf(s.card, s.band),
    label: s.label,
    detail: s.kind === 'grade' && s.graded ? `${s.graded.soldListings} sold` : null,
    price: s.price,
    band: {
      id: s.band.id,
      name: s.band.name,
      year: released ? released.slice(0, 4) : null,
      symbol: set?.images?.symbol ?? null,
    },
    title: s.printLine,
  };
}
