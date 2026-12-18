import type { Binder, SharedAlbum } from '../types';

/** A shared album as a read-only binder: the same pocket shapes, nothing to edit. */
export function sharedAsBinder(album: SharedAlbum): Binder {
  const perPage = album.rows * album.cols;
  return {
    id: 0,
    userId: 0,
    name: album.name,
    game: album.game,
    pages: album.pages,
    slotsPerPage: perPage,
    layout: album.layout,
    themeDescription: album.themeDescription,
    budgetCents: null,
    constraintsJson: null,
    totalCostCents: null,
    createdAt: '',
    updatedAt: '',
    slots: album.pockets.map((p, i) => ({
      id: i + 1,
      binderId: 0,
      pageNumber: Math.floor(p.index / perPage) + 1,
      slotPosition: p.index % perPage,
      index: p.index,
      kind: p.kind,
      mirror: p.mirror,
      cardId: p.cardId,
      cardSnapshot: JSON.stringify({
        cardId: p.cardId,
        cardName: p.cardName ?? undefined,
        cardNumber: p.cardNumber ?? undefined,
        setName: p.setName ?? undefined,
        imageSmall: p.imageSmall,
        imageLarge: p.imageLarge,
      }),
      marketPriceCents: null,
      notes: null,
      createdAt: '',
    })),
  };
}
