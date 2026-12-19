import { describe, expect, it } from 'vitest';
import {
  buildArchive,
  buildOwnedIndex,
  onePieceLine,
  ownedInSet,
  parseArchiveFilters,
  setProvenance,
  type ArchiveFilters,
  type ArchiveSetInput,
  type VaultLike,
} from '../archive/archiveModel';

const ALL: ArchiveFilters = { q: '', show: 'all', era: 'all', lang: 'all' };

const pokemonSets: ArchiveSetInput[] = [
  { id: 'base1', name: 'Base', releaseDate: '1999/01/09', total: 12, era: 'base', language: 'en' },
  {
    id: 'swsh7',
    name: 'Evolving Skies',
    releaseDate: '2021/08/27',
    total: 237,
    era: 'swsh',
    eraLabel: 'Sword & Shield',
    language: 'en',
  },
  {
    id: 'sv2a',
    name: 'Pokemon Card 151',
    releaseDate: '2023/06/16',
    total: 4,
    era: 'sv',
    language: 'ja',
  },
  {
    id: 'sv8a',
    name: 'Terastal Festival ex',
    releaseDate: '2024/12/06',
    total: 2,
    era: 'sv',
    language: 'ja',
  },
  {
    id: 'mcd21',
    name: "McDonald's Collection 2021",
    releaseDate: '2021/02/09',
    total: 25,
    era: 'other',
    language: 'en',
  },
  {
    id: 'vsj',
    name: 'VS Pack Kaigan',
    releaseDate: '2020/05/01',
    total: 8,
    era: 'other',
    language: 'ja',
  },
  {
    id: 'tk1',
    name: 'EX Trainer Kit Latias',
    releaseDate: '2004/06/01',
    total: 10,
    era: 'other',
    language: 'en',
  },
  {
    id: 'zzz',
    name: 'Mystery Box',
    releaseDate: '1970-01-01',
    total: 3,
    era: 'other',
    language: 'en',
  },
];

const vault = (cards: Array<[string, string, string?]>): VaultLike[] =>
  cards.map(([setId, number, id]) => ({
    card: { id: id ?? `${setId}-${number}`, number, set: { id: setId, name: '' } },
  }));

describe('set archive model', () => {
  it('files Pokemon sets by era, newest era and newest set first', () => {
    const view = buildArchive({
      game: 'pokemon',
      sets: pokemonSets,
      owned: buildOwnedIndex([], 'pokemon'),
      pinned: new Set(),
      filters: ALL,
    });
    expect(view.sections.map((s) => s.key)).toEqual(['sv', 'swsh', 'base', 'other']);
    expect(view.sections[0].entries.map((e) => e.id)).toEqual(['sv8a', 'sv2a']);
    expect(view.sections[0].years).toBe('2023–2024');
    expect(view.sections[1].label).toBe('Sword & Shield');
    expect(view.totalSets).toBe(8);
    expect(view.firstYear).toBe(1999);
    expect(view.lastYear).toBe(2024);
  });

  it('gives Other sets a provenance and keeps Japanese releases apart', () => {
    const view = buildArchive({
      game: 'pokemon',
      sets: pokemonSets,
      owned: buildOwnedIndex([], 'pokemon'),
      pinned: new Set(),
      filters: ALL,
    });
    const other = view.sections.find((s) => s.key === 'other')!;
    const labels = Object.fromEntries(
      other.groups!.map((g) => [g.label, g.entries.map((e) => e.id)])
    );
    expect(labels).toEqual({
      'McDonald’s collections': ['mcd21'],
      'Japanese releases': ['vsj'],
      'Decks and trainer kits': ['tk1'],
      'Not yet placed in an era': ['zzz'],
    });
    // An unknown release date is unknown, never 1970.
    expect(other.entries.find((e) => e.id === 'zzz')!.year).toBeNull();
    // Sets with a real era carry no provenance line.
    expect(setProvenance(pokemonSets[1])).toBeNull();
  });

  it('counts card numbers once across finishes and matches older set ids by name', () => {
    const owned = buildOwnedIndex(
      [
        ...vault([
          ['swsh7', '94/203'],
          ['swsh7', '94', 'swsh7-94-reverse'],
          ['swsh7', '215'],
        ]),
        { card: { id: 'legacy-1', number: '95', set: { id: 'evolving-skies', name: '' } } },
        { card: { id: 'legacy-2', number: '215', set: { name: 'Evolving  Skies' } } },
      ],
      'pokemon'
    );
    expect(ownedInSet({ id: 'swsh7', name: 'Evolving Skies', total: 237 }, owned)).toBe(3);
    // Never more than the checklist holds.
    expect(ownedInSet({ id: 'swsh7', name: 'Evolving Skies', total: 2 }, owned)).toBe(2);
  });

  it('puts pinned sets first, then started sets by progress, on the shelf', () => {
    const owned = buildOwnedIndex(
      vault([
        ['swsh7', '1'],
        ['swsh7', '2'],
        ['base1', '4'],
        ['base1', '15'],
        ['base1', '16'],
      ]),
      'pokemon'
    );
    const view = buildArchive({
      game: 'pokemon',
      sets: pokemonSets,
      owned,
      pinned: new Set(['sv2a']),
      filters: ALL,
    });
    expect(view.shelf.map((e) => [e.id, e.owned])).toEqual([
      ['sv2a', 0],
      ['base1', 3],
      ['swsh7', 2],
    ]);
    expect(view.startedCount).toBe(2);
    expect(view.pinnedCount).toBe(1);
    const started = buildArchive({
      game: 'pokemon',
      sets: pokemonSets,
      owned,
      pinned: new Set(['sv2a']),
      filters: { ...ALL, show: 'started' },
    });
    expect(started.sections.flatMap((s) => s.entries.map((e) => e.id))).toEqual(['swsh7', 'base1']);
  });

  it('filters by language only when the catalog has both, and searches by language word', () => {
    const args = {
      game: 'pokemon' as const,
      sets: pokemonSets,
      owned: buildOwnedIndex([], 'pokemon'),
      pinned: new Set<string>(),
    };
    const ja = buildArchive({ ...args, filters: { ...ALL, lang: 'ja' } });
    expect(ja.languages).toEqual(['en', 'ja']);
    expect(ja.sections.flatMap((s) => s.entries.map((e) => e.id))).toEqual(['sv8a', 'sv2a', 'vsj']);
    const words = buildArchive({ ...args, filters: { ...ALL, q: 'japanese 151' } });
    expect(words.matchCount).toBe(1);
    expect(words.sections[0].entries[0].id).toBe('sv2a');

    const englishOnly = buildArchive({
      ...args,
      sets: pokemonSets.filter((s) => s.language === 'en'),
      filters: { ...ALL, lang: 'ja' },
    });
    // With one language there is nothing to filter: the filter is ignored, not empty.
    expect(englishOnly.languages).toEqual(['en']);
    expect(englishOnly.matchCount).toBe(5);
  });

  it('accepts the broad era links from Discover', () => {
    const view = buildArchive({
      game: 'pokemon',
      sets: pokemonSets,
      owned: buildOwnedIndex([], 'pokemon'),
      pinned: new Set(),
      filters: { ...ALL, era: 'modern' },
    });
    expect(view.sections.map((s) => s.key)).toEqual(['sv', 'swsh']);
  });

  it('files One Piece sets by product line and counts parallels as prints', () => {
    const opSets: ArchiveSetInput[] = [
      { id: 'OP-01', name: 'Romance Dawn', total: 18 },
      { id: 'OP-05', name: 'Awakening of the New Era', total: 126 },
      { id: 'ST-01', name: 'Straw Hat Crew', total: 17 },
      { id: 'EB-01', name: 'Memorial Collection', total: 80 },
      { id: 'PROMO', name: 'Promo Cards' },
      { id: 'DON', name: 'Don!! Cards' },
    ];
    const owned = buildOwnedIndex(
      [
        {
          card: {
            id: 'OP-05::OP05-119::Monkey.D.Luffy',
            number: 'OP05-119',
            set: { id: 'OP-05', name: 'Awakening of the New Era' },
          },
        },
        {
          card: {
            id: 'OP-05::OP05-119_p1::Monkey.D.Luffy (Parallel)',
            number: 'OP05-119',
            set: { id: 'OP-05', name: 'Awakening of the New Era' },
          },
        },
      ],
      'onepiece'
    );
    const view = buildArchive({
      game: 'onepiece',
      sets: opSets,
      owned,
      pinned: new Set(),
      filters: ALL,
    });
    expect(view.sections.map((s) => [s.label, s.entries.map((e) => e.id)])).toEqual([
      ['Booster packs', ['OP-05', 'OP-01']],
      ['Extra boosters', ['EB-01']],
      ['Starter decks', ['ST-01']],
      ['Promotional cards', ['PROMO']],
      ['DON!! cards', ['DON']],
    ]);
    const op05 = view.sections[0].entries[0];
    expect([op05.owned, op05.total, op05.unit]).toEqual([2, 126, 'prints']);
    // A set the list sends without a size has an unknown total, not zero.
    expect(view.sections[3].entries[0].total).toBeNull();
    expect(onePieceLine('PRB-01').label).toBe('Premium boosters');
  });

  it('reads filters from the URL with safe defaults', () => {
    const params = new URLSearchParams('show=bogus&lang=fr&era=swsh&q=sky');
    expect(parseArchiveFilters((k) => params.get(k))).toEqual({
      q: 'sky',
      show: 'all',
      era: 'swsh',
      lang: 'all',
    });
  });
});
