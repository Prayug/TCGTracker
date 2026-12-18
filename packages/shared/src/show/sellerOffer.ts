/**
 * The seller-facing view of an offer: the agreed card list and the offer,
 * nothing else. It is built field by field from a fixed list, never by
 * copying an offer and deleting what is private, so a new private field can
 * never leak by being forgotten.
 */

import type { Cents } from '../cost';
import { SHOW_CONTRACT_VERSION, type ShowGame } from './types';

export interface SellerOfferCard {
  name: string;
  game: ShowGame;
  setName: string | null;
  number: string | null;
  variant: string | null;
  condition: string;
  quantity: number;
  imageUrl: string | null;
}

export interface SellerOffer {
  contractVersion: number;
  cards: SellerOfferCard[];
  /** Cards the collector hands over as part of the deal. */
  tradeCards: SellerOfferCard[];
  offer: {
    cashCents: Cents;
    tradeCreditCents: Cents;
    totalCents: Cents;
  };
  createdAt: string;
  expiresAt: string;
}

/** Every key a seller payload may contain, at any depth. Tests check payloads against it. */
export const SELLER_OFFER_KEYS: readonly string[] = [
  'contractVersion',
  'cards',
  'tradeCards',
  'offer',
  'createdAt',
  'expiresAt',
  'name',
  'game',
  'setName',
  'number',
  'variant',
  'condition',
  'quantity',
  'imageUrl',
  'cashCents',
  'tradeCreditCents',
  'totalCents',
];

export interface SellerOfferSource {
  cards: ReadonlyArray<Partial<SellerOfferCard> & { name: string; quantity: number }>;
  tradeCards?: ReadonlyArray<Partial<SellerOfferCard> & { name: string; quantity: number }>;
  cashCents: Cents;
  tradeCreditCents: Cents;
  createdAt: string;
  expiresAt: string;
}

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;

/** Only http(s) image links are passed on; anything else is dropped. */
const imageUrl = (value: unknown): string | null => {
  const url = text(value, 1000);
  return url && /^https?:\/\//i.test(url) ? url : null;
};

function card(source: SellerOfferSource['cards'][number]): SellerOfferCard {
  return {
    name: text(source.name, 300) ?? 'Card',
    game: source.game === 'onepiece' ? 'onepiece' : 'pokemon',
    setName: text(source.setName, 200),
    number: text(source.number, 40),
    variant: text(source.variant, 100),
    condition: text(source.condition, 60) ?? 'Not stated',
    quantity: source.quantity,
    imageUrl: imageUrl(source.imageUrl),
  };
}

export function buildSellerOffer(source: SellerOfferSource): SellerOffer {
  return {
    contractVersion: SHOW_CONTRACT_VERSION,
    cards: source.cards.map(card),
    tradeCards: (source.tradeCards ?? []).map(card),
    offer: {
      cashCents: source.cashCents,
      tradeCreditCents: source.tradeCreditCents,
      totalCents: source.cashCents + source.tradeCreditCents,
    },
    createdAt: source.createdAt,
    expiresAt: source.expiresAt,
  };
}

/** Keys found anywhere in `payload` that a seller payload may not contain. */
export function unexpectedSellerKeys(payload: unknown): string[] {
  const allowed = new Set(SELLER_OFFER_KEYS);
  const found = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if (!allowed.has(key)) found.add(key);
        walk(inner);
      }
    }
  };
  walk(payload);
  return Array.from(found).sort();
}
