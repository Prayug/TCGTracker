import { beforeEach, describe, expect, it } from 'vitest';
import { BINDER_COVERS, coverFor, setCover } from '../binderCovers';

describe('album covers', () => {
  beforeEach(() => window.localStorage.clear());

  it("shows the album's stored swatch on any device, over this browser's choice", () => {
    setCover(7, 'gold');
    expect(coverFor(7, { kind: 'swatch', id: 'forest' }).id).toBe('forest');
  });

  it("uses this browser's choice for albums saved before covers were stored, and behind art covers", () => {
    setCover(7, 'gold');
    expect(coverFor(7).id).toBe('gold');
    expect(coverFor(7, null).id).toBe('gold');
    expect(coverFor(7, { kind: 'art', cardId: 'swsh7-215' }).id).toBe('gold');
  });

  it('falls back to a fixed colour per album when nothing is stored or the swatch is unknown', () => {
    const ids = BINDER_COVERS.map((c) => c.id);
    expect(ids).toContain(coverFor(3).id);
    expect(coverFor(3).id).toBe(coverFor(3, { kind: 'swatch', id: 'no-such-swatch' }).id);
  });
});
