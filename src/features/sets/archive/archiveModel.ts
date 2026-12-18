import { ERA_ORDER, parseReleaseDate } from '@tcgtracker/shared';
import { normalizeCardNumber } from '../../../utils/vaultOwnership';
import { ERA_ALIASES } from '../eraTone';

/**
 * The set archive (/sets) as pure data: era and product shelves, provenance
 * for sets that fit no era, language where the catalog records it, and your
 * progress from the vault. No network, no clock: the page stays fast because
 * pinned and started sets need nothing beyond the set list and local holdings.
 */

export type ArchiveGame = 'pokemon' | 'onepiece';
export type ArchiveLanguage = 'en' | 'ja' | 'mixed';

export interface ArchiveSetInput {
  id: string;
  name: string;
  releaseDate?: string | null;
  total?: number | null;
  series?: string | null;
  era?: string | null;
  eraLabel?: string | null;
  images?: { logo?: string | null; symbol?: string | null } | null;
  language?: ArchiveLanguage | null;
}

export interface Provenance {
  key: string;
  label: string;
}

export interface ArchiveEntry {
  id: string;
  name: string;
  /** The catalogue code as printed on the spine: "SWSH7", "OP-05". */
  code: string;
  year: number | null;
  total: number | null;
  /** Pokemon totals count card numbers; One Piece totals count every print, parallels included. */
  unit: 'cards' | 'prints';
  language: ArchiveLanguage | null;
  /** Era id (Pokemon) or product line (One Piece). */
  shelf: string;
  /** Where a set comes from when its era says nothing (promos, kits, Japanese releases). */
  provenance: Provenance | null;
  logo: string | null;
  symbol: string | null;
  /** Distinct numbers (Pokemon) or prints (One Piece) you hold, capped at the total. */
  owned: number;
  pinned: boolean;
}

export interface ArchiveSection {
  key: string;
  label: string;
  years: string | null;
  entries: ArchiveEntry[];
  /** Provenance groups inside Promos and Other; null for ordinary eras. */
  groups: Array<{ key: string; label: string; entries: ArchiveEntry[] }> | null;
  started: number;
}

export interface ArchiveStop {
  key: string;
  label: string;
  years: string | null;
  count: number;
  started: number;
}

export type ArchiveShow = 'all' | 'started' | 'pinned';
export type ArchiveLangFilter = 'all' | 'en' | 'ja';

export interface ArchiveFilters {
  q: string;
  show: ArchiveShow;
  /** An era id, an alias (vintage, modern) or a One Piece product line; 'all' for everything. */
  era: string;
  lang: ArchiveLangFilter;
}

export interface ArchiveView {
  /** Pinned first, then started by progress: shown above the archive when nothing is filtered. */
  shelf: ArchiveEntry[];
  sections: ArchiveSection[];
  stops: ArchiveStop[];
  /** Known languages in this catalog; the language filter only makes sense with two or more. */
  languages: Array<'en' | 'ja'>;
  totalSets: number;
  startedCount: number;
  pinnedCount: number;
  matchCount: number;
  firstYear: number | null;
  lastYear: number | null;
}

// ---------- ownership ----------

export interface VaultLike {
  card?: {
    id?: string | null;
    number?: string | null;
    set?: { id?: string | null; name?: string | null } | null;
  } | null;
}

/** Owned tokens per set key ("id:swsh7", "name:evolving skies"). */
export type OwnedIndex = ReadonlyMap<string, ReadonlySet<string>>;

const normName = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * One pass over the vault. Pokemon progress counts distinct card numbers (a
 * reverse holo and a holo of #94 are one number on the checklist); One Piece
 * counts distinct prints, so a parallel is its own slot, as in the set total.
 */
export function buildOwnedIndex(entries: readonly VaultLike[], game: ArchiveGame): OwnedIndex {
  const index = new Map<string, Set<string>>();
  const add = (key: string, token: string) => {
    const s = index.get(key) ?? new Set<string>();
    s.add(token);
    index.set(key, s);
  };
  for (const entry of entries) {
    const card = entry.card;
    if (!card) continue;
    const token =
      game === 'onepiece'
        ? card.id || normalizeCardNumber(card.number)
        : normalizeCardNumber(card.number) || card.id;
    if (!token) continue;
    const setId = card.set?.id?.trim();
    const setName = card.set?.name?.trim();
    if (setId) {
      add(`id:${setId.toLowerCase()}`, token);
      // Older holdings stored the set as "evolving-skies"; match it against the set name.
      add(`name:${normName(setId.replace(/-/g, ' '))}`, token);
    }
    if (setName) add(`name:${normName(setName)}`, token);
  }
  return index;
}

export function ownedInSet(
  set: Pick<ArchiveSetInput, 'id' | 'name' | 'total'>,
  index: OwnedIndex
): number {
  const byId = index.get(`id:${set.id.toLowerCase()}`);
  const byName = index.get(`name:${normName(set.name)}`);
  let count = byId?.size ?? 0;
  if (byName) {
    if (!byId) count = byName.size;
    else for (const t of byName) if (!byId.has(t)) count += 1;
  }
  return set.total && set.total > 0 ? Math.min(count, set.total) : count;
}

// ---------- provenance ----------

const PROVENANCE_RULES: Array<[RegExp, string, string]> = [
  [/mcdonald/, 'mcdonalds', 'McDonald’s collections'],
  [/trick or trade/, 'trick-or-trade', 'Trick or Trade'],
  [/world championship|\bwcd\b/, 'worlds', 'World Championships decks'],
  [
    /trainer kit|starter set|theme deck|battle academy|battle deck|\bdeck\b|\bkit\b/,
    'decks',
    'Decks and trainer kits',
  ],
  [
    /black star|promo|prize pack|\bsvp\b|\bswshp\b|\bsmp\b|\bxyp\b|\bbwp\b/,
    'promos',
    'Promotional cards',
  ],
  [
    /pop series|\bpop\s?\d|futsal|best of game|jumbo|pokemon center|pok[eé]mon center|league|tournament|staff/,
    'events',
    'Events and giveaways',
  ],
  [
    /celebrations|classic collection|anniversary|shiny vault|radiant collection|legendary collection|southern islands|dragon vault|double crisis|generations|kalos starter|rumble|pok[eé]mon go|\bpgo\b|fates|crown zenith|champion.?s path|detective pikachu|shiny star|climax|universe|\b151\b/,
    'special',
    'Special and anniversary sets',
  ],
];

/**
 * Provenance for sets the era classifier could not place (Promos and Other).
 * Language decides first for Japanese releases; then the set's own name.
 */
export function setProvenance(set: ArchiveSetInput): Provenance | null {
  const era = set.era || 'other';
  if (era !== 'other' && era !== 'promo') return null;
  const blob = normName(`${set.id} ${set.name} ${set.series ?? ''}`);
  if (era === 'other' && set.language === 'ja') {
    return { key: 'japanese', label: 'Japanese releases' };
  }
  for (const [re, key, label] of PROVENANCE_RULES) if (re.test(blob)) return { key, label };
  if (set.language === 'ja') return { key: 'japanese', label: 'Japanese releases' };
  const series = (set.series ?? '').trim();
  if (series) return { key: `series:${normName(series)}`, label: series };
  return { key: 'unplaced', label: 'Not yet placed in an era' };
}

const OP_LINES: Array<{ key: string; label: string; test: RegExp }> = [
  { key: 'op-booster', label: 'Booster packs', test: /^OP-?\d/ },
  { key: 'op-extra', label: 'Extra boosters', test: /^EB-?\d/ },
  { key: 'op-premium', label: 'Premium boosters', test: /^PRB-?\d/ },
  { key: 'op-starter', label: 'Starter decks', test: /^ST-?\d/ },
  { key: 'op-promo', label: 'Promotional cards', test: /^P(ROMO)?(-|$)|PROMO/ },
  { key: 'op-don', label: 'DON!! cards', test: /^DON/ },
];

/** One Piece product line from the set code (OP booster, EB extra, ST starter...). */
export function onePieceLine(id: string, name = ''): Provenance & { order: number } {
  const code = id.toUpperCase();
  const i = OP_LINES.findIndex((l) => l.test.test(code));
  if (i >= 0) return { key: OP_LINES[i].key, label: OP_LINES[i].label, order: i };
  if (/promo/i.test(name)) return { key: 'op-promo', label: 'Promotional cards', order: 4 };
  if (/don!!/i.test(name)) return { key: 'op-don', label: 'DON!! cards', order: 5 };
  return { key: 'op-other', label: 'Other releases', order: OP_LINES.length };
}

const codeSeq = (id: string): number => {
  const m = id.match(/(\d+)/);
  return m ? Number(m[1]) : -1;
};

// ---------- entries and view ----------

const yearOf = (releaseDate?: string | null): number | null => {
  const y = Number(String(releaseDate ?? '').slice(0, 4));
  // The set list falls back to 1970-01-01 when it has no date: that is unknown, not 1970.
  return Number.isFinite(y) && y > 1990 ? y : null;
};

const yearSpan = (entries: ArchiveEntry[]): string | null => {
  const years = entries.map((e) => e.year).filter((y): y is number => y != null);
  if (!years.length) return null;
  const from = Math.min(...years);
  const to = Math.max(...years);
  return from === to ? `${from}` : `${from}–${to}`;
};

export function toArchiveEntries(
  sets: readonly ArchiveSetInput[],
  game: ArchiveGame,
  owned: OwnedIndex,
  pinned: ReadonlySet<string>
): ArchiveEntry[] {
  return sets.map((s) => {
    const total = s.total && s.total > 0 ? s.total : null;
    const line = game === 'onepiece' ? onePieceLine(s.id, s.name) : null;
    return {
      id: s.id,
      name: s.name,
      code: s.id.toUpperCase(),
      year: yearOf(s.releaseDate),
      total,
      unit: game === 'onepiece' ? 'prints' : 'cards',
      language: game === 'onepiece' ? null : (s.language ?? null),
      shelf: line ? line.key : s.era || 'other',
      provenance: line ? null : setProvenance(s),
      logo: s.images?.logo || null,
      symbol: s.images?.symbol || null,
      owned: ownedInSet({ id: s.id, name: s.name, total }, owned),
      pinned: pinned.has(s.id),
    };
  });
}

const shelfLabels = (game: ArchiveGame, sets: readonly ArchiveSetInput[]) => {
  const labels = new Map<string, { label: string; order: number }>();
  if (game === 'onepiece') {
    OP_LINES.forEach((l, i) => labels.set(l.key, { label: l.label, order: i }));
    labels.set('op-other', { label: 'Other releases', order: OP_LINES.length });
    return labels;
  }
  ERA_ORDER.forEach((e, i) => labels.set(e.id, { label: e.label, order: i }));
  for (const s of sets) {
    const era = s.era || 'other';
    if (!labels.has(era)) labels.set(era, { label: s.eraLabel || era, order: ERA_ORDER.length });
    else if (s.eraLabel && era !== 'other') {
      labels.set(era, { label: s.eraLabel, order: labels.get(era)!.order });
    }
  }
  return labels;
};

const newestFirst = (sets: Map<string, ArchiveSetInput>) => (a: ArchiveEntry, b: ArchiveEntry) => {
  const d =
    parseReleaseDate(sets.get(b.id)?.releaseDate ?? null) -
    parseReleaseDate(sets.get(a.id)?.releaseDate ?? null);
  if (d !== 0) return d;
  const seq = codeSeq(b.id) - codeSeq(a.id);
  if (seq !== 0) return seq;
  return a.name.localeCompare(b.name);
};

const LANGUAGE_WORDS: Record<ArchiveLanguage, string> = {
  en: 'english',
  ja: 'japanese',
  mixed: 'english japanese',
};

export const LANGUAGE_LABEL: Record<ArchiveLanguage, string> = {
  en: 'English',
  ja: 'Japanese',
  mixed: 'English and Japanese',
};

function matchesQuery(e: ArchiveEntry, shelfLabel: string, q: string): boolean {
  if (!q) return true;
  const hay = normName(
    [
      e.name,
      e.id,
      e.code,
      shelfLabel,
      e.provenance?.label ?? '',
      e.language ? LANGUAGE_WORDS[e.language] : '',
      e.year ?? '',
    ].join(' ')
  );
  return normName(q)
    .split(' ')
    .every((word) => hay.includes(word));
}

function matchesLang(e: ArchiveEntry, lang: ArchiveLangFilter): boolean {
  if (lang === 'all') return true;
  return e.language === lang || e.language === 'mixed';
}

export function buildArchive(input: {
  game: ArchiveGame;
  sets: readonly ArchiveSetInput[];
  owned: OwnedIndex;
  pinned: ReadonlySet<string>;
  filters: ArchiveFilters;
}): ArchiveView {
  const { game, sets, owned, pinned, filters } = input;
  const byId = new Map(sets.map((s) => [s.id, s]));
  const labels = shelfLabels(game, sets);
  const labelOf = (key: string) => labels.get(key)?.label ?? key;
  const all = toArchiveEntries(sets, game, owned, pinned);

  const languages = (['en', 'ja'] as const).filter((l) =>
    all.some((e) => e.language === l || e.language === 'mixed')
  );
  const lang: ArchiveLangFilter = languages.length > 1 ? filters.lang : 'all';
  const q = filters.q.trim();
  const eraKeys =
    filters.era === 'all' ? null : (ERA_ALIASES[filters.era] ?? [filters.era]).map(String);

  const base = all.filter((e) => matchesLang(e, lang) && matchesQuery(e, labelOf(e.shelf), q));
  const visible = base.filter((e) => {
    if (filters.show === 'pinned' && !e.pinned) return false;
    if (filters.show === 'started' && e.owned === 0) return false;
    if (eraKeys && !eraKeys.includes(e.shelf)) return false;
    return true;
  });

  const order = newestFirst(byId);
  const grouped = new Map<string, ArchiveEntry[]>();
  for (const e of visible) {
    const list = grouped.get(e.shelf) ?? [];
    list.push(e);
    grouped.set(e.shelf, list);
  }
  const shelfOrder = (key: string) => labels.get(key)?.order ?? Number.MAX_SAFE_INTEGER;
  const sections: ArchiveSection[] = [...grouped.entries()]
    .sort(([a], [b]) => shelfOrder(a) - shelfOrder(b) || a.localeCompare(b))
    .map(([key, entries]) => {
      entries.sort(order);
      const needsGroups = game === 'pokemon' && (key === 'other' || key === 'promo');
      let groups: ArchiveSection['groups'] = null;
      if (needsGroups) {
        const byProv = new Map<string, { key: string; label: string; entries: ArchiveEntry[] }>();
        for (const e of entries) {
          const p = e.provenance ?? { key: 'unplaced', label: 'Not yet placed in an era' };
          const g = byProv.get(p.key) ?? { key: p.key, label: p.label, entries: [] };
          g.entries.push(e);
          byProv.set(p.key, g);
        }
        groups = [...byProv.values()].sort(
          (a, b) => b.entries.length - a.entries.length || a.label.localeCompare(b.label)
        );
      }
      return {
        key,
        label: labelOf(key),
        years: yearSpan(entries),
        entries,
        groups,
        started: entries.filter((e) => e.owned > 0).length,
      };
    });

  const stopGroups = new Map<string, ArchiveEntry[]>();
  for (const e of all.filter((x) => matchesLang(x, lang))) {
    const list = stopGroups.get(e.shelf) ?? [];
    list.push(e);
    stopGroups.set(e.shelf, list);
  }
  const stops: ArchiveStop[] = [...stopGroups.entries()]
    .sort(([a], [b]) => shelfOrder(a) - shelfOrder(b) || a.localeCompare(b))
    .map(([key, entries]) => ({
      key,
      label: labelOf(key),
      years: yearSpan(entries),
      count: entries.length,
      started: entries.filter((e) => e.owned > 0).length,
    }));

  const fraction = (e: ArchiveEntry) => (e.total ? e.owned / e.total : 0);
  const shelf = base
    .filter((e) => e.pinned || e.owned > 0)
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return fraction(b) - fraction(a) || order(a, b);
    });

  const years = all.map((e) => e.year).filter((y): y is number => y != null);
  return {
    shelf,
    sections,
    stops,
    languages: [...languages],
    totalSets: all.length,
    startedCount: all.filter((e) => e.owned > 0).length,
    pinnedCount: all.filter((e) => e.pinned).length,
    matchCount: visible.length,
    firstYear: years.length ? Math.min(...years) : null,
    lastYear: years.length ? Math.max(...years) : null,
  };
}

/** Read the archive filters from the URL; anything unknown falls back to the default. */
export function parseArchiveFilters(get: (k: string) => string | null): ArchiveFilters {
  const show = get('show');
  const lang = get('lang');
  return {
    q: get('q') ?? '',
    show: show === 'started' || show === 'pinned' ? show : 'all',
    era: get('era') || 'all',
    lang: lang === 'en' || lang === 'ja' ? lang : 'all',
  };
}
