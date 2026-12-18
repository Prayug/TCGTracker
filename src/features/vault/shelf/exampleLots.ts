import type { VaultGame, VaultLot } from '@tcgtracker/shared';

interface ExampleCard {
  cardId: string;
  name: string;
  number: string;
  set: { id: string; name: string; series?: string; releaseDate?: string };
  variant: string | null;
  priceUsd: number;
  language?: string;
  /** Official art; omitted when we have no exact image, so the plate draws the real number. */
  image?: string;
}

const POKEMON: ExampleCard[] = [
  {
    cardId: 'swsh7-215',
    name: 'Umbreon VMAX',
    number: '215',
    set: {
      id: 'swsh7',
      name: 'Evolving Skies',
      series: 'Sword & Shield',
      releaseDate: '2021/08/27',
    },
    variant: 'holofoil',
    priceUsd: 1400,
    image: 'https://images.pokemontcg.io/swsh7/215.png',
  },
  {
    cardId: 'swsh7-95',
    name: 'Umbreon VMAX',
    number: '95',
    set: {
      id: 'swsh7',
      name: 'Evolving Skies',
      series: 'Sword & Shield',
      releaseDate: '2021/08/27',
    },
    variant: 'holofoil',
    priceUsd: 60,
    image: 'https://images.pokemontcg.io/swsh7/95.png',
  },
  {
    cardId: 'base1-4',
    name: 'Charizard',
    number: '4',
    set: { id: 'base1', name: 'Base', series: 'Base', releaseDate: '1999/01/09' },
    variant: 'unlimitedHolofoil',
    priceUsd: 400,
    image: 'https://images.pokemontcg.io/base1/4.png',
  },
  {
    cardId: 'sv2a-201',
    name: 'リザードンex',
    number: '201',
    set: {
      id: 'sv2a',
      name: 'Pokémon Card 151',
      series: 'Scarlet & Violet',
      releaseDate: '2023/06/16',
    },
    variant: 'holofoil',
    priceUsd: 150,
    language: 'ja',
  },
];

const ONE_PIECE: ExampleCard[] = [
  {
    cardId: 'OP-05::OP05-119::Monkey.D.Luffy',
    name: 'Monkey.D.Luffy',
    number: 'OP05-119',
    set: { id: 'OP-05', name: 'Awakening of the New Era', releaseDate: '2023/12/08' },
    variant: null,
    priceUsd: 90,
    image: 'https://en.onepiece-cardgame.com/images/cardlist/card/OP05-119.png',
  },
  {
    cardId: 'OP-01::OP01-120::Shanks',
    name: 'Shanks',
    number: 'OP01-120',
    set: { id: 'OP-01', name: 'Romance Dawn', releaseDate: '2022/12/02' },
    variant: null,
    priceUsd: 45,
    image: 'https://en.onepiece-cardgame.com/images/cardlist/card/OP01-120.png',
  },
];

/**
 * Lots for the labelled example preview. Built in memory on request; they are
 * never written to vault storage, never synced and never enter any total.
 */
export function exampleLots(game: VaultGame): VaultLot[] {
  const cards = game === 'onepiece' ? ONE_PIECE : POKEMON;
  const at = '2026-01-15T00:00:00.000Z';
  return cards.map((c, i) => ({
    lotId: `example-${game}-${i}`,
    game,
    cardId: c.cardId,
    cardName: c.name,
    variant: c.variant,
    condition: 'near-mint',
    quantity: i === 1 ? 2 : 1,
    cost:
      i === 2 ? { state: 'unknown' } : { state: 'known', unitCents: Math.round(c.priceUsd * 80) },
    acquisition: 'purchase',
    acquiredAt: at.slice(0, 10),
    notes: null,
    grade: null,
    card: {
      id: c.cardId,
      name: c.name,
      number: c.number,
      set: c.set,
      language: c.language,
      images: c.image ? { small: c.image, large: c.image } : undefined,
      ...(game === 'onepiece'
        ? { marketPrice: c.priceUsd }
        : { tcgplayer: { prices: { [c.variant ?? 'normal']: { market: c.priceUsd } } } }),
    },
    extra: null,
    links: [],
    sales: [],
    origin: 'client',
    gameSource: 'explicit',
    version: 0,
    createdVersion: 0,
    deletedAt: null,
    createdAt: at,
    updatedAt: at,
  }));
}
