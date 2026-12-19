export interface BinderCard {
  cardId: string;
  cardName: string;
  setId: string;
  setName: string;
  cardNumber: string;
  rarity: string;
  types: string;
  imageSmall: string | null;
  imageLarge: string | null;
  marketPrice: number | null;
  score: number;
  slotPosition?: number;
}

export interface BinderSlot {
  id: number;
  binderId: number;
  pageNumber: number;
  slotPosition: number;
  cardId: string;
  cardSnapshot: string | null;
  marketPriceCents: number | null;
  notes: string | null;
  createdAt: string;
  /** Album fields (the albums API); absent on plans that were never saved. */
  index?: number;
  page?: number;
  row?: number;
  col?: number;
  kind?: PocketKind;
  vaultLotId?: string | null;
  copyIndex?: number | null;
  mirror?: boolean;
  locked?: boolean;
  vacatedAt?: string | null;
  vacancyReason?: string | null;
}

export type AlbumLayout = '2x2' | '3x3' | '3x4';

/**
 * A real owned copy (a vault lot and one of its copies), a planned print, or
 * an intentional vacancy left by a sale. An empty pocket has no slot.
 */
export type PocketKind = 'owned' | 'planned' | 'vacant';

export interface AlbumCover {
  kind: 'swatch' | 'art';
  id?: string;
  cardId?: string;
  image?: string | null;
  cardName?: string | null;
}

export interface AlbumCounts {
  owned: number;
  planned: number;
  vacant: number;
  mirrors: number;
  empty: number;
}

export interface Binder {
  id: number;
  userId: number;
  name: string;
  game: string;
  pages: number;
  slotsPerPage: number;
  themeDescription: string | null;
  budgetCents: number | null;
  constraintsJson: string | null;
  totalCostCents: number | null;
  createdAt: string;
  updatedAt: string;
  slots: BinderSlot[];
  layout?: AlbumLayout;
  rows?: number;
  cols?: number;
  version?: number;
  cover?: AlbumCover | null;
  shared?: boolean;
  counts?: AlbumCounts;
}

export interface ReflowPlan {
  from: AlbumLayout;
  layout: AlbumLayout;
  pages: number;
  placements: { id: number; index: number }[];
  conflicts: { id: number; index: number; page: number; row: number; col: number }[];
  shifted: number;
}

/** The answer of GET /api/binders/next-pocket (Card Show Mode and Home use it). */
export interface NextPocket {
  binderId: number;
  binderName: string;
  game: string;
  layout: AlbumLayout;
  slotId: number;
  index: number;
  page: number;
  pocket: number;
  kind: 'planned' | 'vacant';
  cardId: string;
  cardName: string | null;
  imageSmall: string | null;
  plannedPriceCents: number | null;
  reason: 'owned_copy' | 'planned';
  lotId: string | null;
  candidates: number;
}

/** The private read-only preview: no prices, costs, notes or account data. */
export interface SharedAlbum {
  name: string;
  game: string;
  layout: AlbumLayout;
  rows: number;
  cols: number;
  pages: number;
  themeDescription: string | null;
  cover: AlbumCover | null;
  pockets: {
    index: number;
    kind: PocketKind;
    mirror: boolean;
    cardId: string;
    cardName: string | null;
    cardNumber: string | null;
    setName: string | null;
    imageSmall: string | null;
    imageLarge: string | null;
  }[];
}

export interface BinderPlan {
  slots: BinderCard[];
  totalCost: number;
  remainingBudget: number;
  constraints: BinderConstraints;
  originalPrompt: string;
  filledSlots: number;
  totalSlots: number;
}

export interface BinderConstraints {
  pokemonTypes?: string[];
  rarityPreferences?: string[];
  eraBias?: string;
  specificSets?: string[];
  excludeSets?: string[];
  themeKeywords?: string[];
  compositionRules?: string[];
  maxSingleCardPrice?: number;
}

export interface ThemeOption {
  id: string;
  label: string;
  types: string[];
}

export interface CompositionOption {
  id: string;
  label: string;
}

export interface ConstraintOptions {
  themes: ThemeOption[];
  pokemonTypes: string[];
  rarities: string[];
  compositionRules: CompositionOption[];
}
