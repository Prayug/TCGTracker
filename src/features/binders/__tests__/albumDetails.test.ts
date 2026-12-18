import { describe, expect, it } from 'vitest';
import type { AlbumLayout, BinderSlot } from '../types';
import { ALBUM_LAYOUTS, minimumPages } from '../binderLayout';

function slot(id: number, extra: Partial<BinderSlot>): BinderSlot {
  return {
    id,
    binderId: 1,
    pageNumber: 1,
    slotPosition: 0,
    cardId: `c${id}`,
    cardSnapshot: null,
    marketPriceCents: null,
    notes: null,
    createdAt: '',
    ...extra,
  };
}

const album = (layout: AlbumLayout, slots: BinderSlot[]) => ({
  layout,
  slotsPerPage: ALBUM_LAYOUTS[layout].perPage,
  slots,
});

describe('how few pages an album can have', () => {
  it('keeps one page for an empty album', () => {
    expect(minimumPages(album('3x3', []))).toBe(1);
  });

  it('keeps every page up to the last pocket in use, at every page size', () => {
    // Pocket index 12 is the 13th pocket: page 4 of 2x2, page 2 of 3x3 and of 3x4.
    const slots = [slot(1, { index: 0 }), slot(2, { index: 12 })];
    expect(minimumPages(album('2x2', slots))).toBe(4);
    expect(minimumPages(album('3x3', slots))).toBe(2);
    expect(minimumPages(album('3x4', slots))).toBe(2);
  });

  it('counts a sold copy’s open pocket as in use, so its page is not removed', () => {
    const slots = [slot(1, { index: 20, kind: 'vacant' })];
    expect(minimumPages(album('3x3', slots))).toBe(3);
  });

  it('reads old 3x3 plans saved on page 1 with positions past the ninth pocket', () => {
    const slots = [slot(1, { pageNumber: 1, slotPosition: 10 })];
    expect(minimumPages(album('3x3', slots))).toBe(2);
  });
});
