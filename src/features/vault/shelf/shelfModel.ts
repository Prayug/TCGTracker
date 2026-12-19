/**
 * The visual shelf: the ledger's print groups filed into sections a collector
 * recognises (set, era, language). Same lots, same quotes, display only.
 */
import type { PrintGroup } from '../lots/lotModel';

export type ShelfGrouping = 'set' | 'era' | 'language';

export interface ShelfSection {
  key: string;
  /** Shown in the spine band's code box. */
  code: string;
  name: string;
  era: string | null;
  released: string | null;
  prints: PrintGroup[];
  copies: number;
  quotedCopies: number;
  /** Market value of the quoted copies; `null` when none is quoted. */
  valueCents: number | null;
}

export interface ShelfPrivacy {
  /** Hide every money figure. */
  values: boolean;
  /** Hide copy counts, grades and certificate numbers. */
  details: boolean;
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null;
}

function setOf(card: Record<string, unknown> | null): Record<string, unknown> | null {
  const set = card?.set;
  return set && typeof set === 'object' ? (set as Record<string, unknown>) : null;
}

const LANGUAGE: Record<string, [string, string]> = {
  ja: ['JA', 'Japanese'],
  jp: ['JA', 'Japanese'],
  japanese: ['JA', 'Japanese'],
  en: ['EN', 'English'],
  english: ['EN', 'English'],
};

export function languageOf(card: Record<string, unknown> | null): [string, string] {
  const raw = str(card?.language) ?? str(card?.lang);
  if (!raw) return ['EN', 'English'];
  return LANGUAGE[raw.toLowerCase()] ?? [raw.slice(0, 2).toUpperCase(), raw];
}

function releasedOf(card: Record<string, unknown> | null): string | null {
  return str(setOf(card)?.releaseDate) ?? str(card?.releaseDate);
}

function yearOf(date: string | null): string | null {
  return date ? (/(\d{4})/.exec(date)?.[1] ?? null) : null;
}

export function formatReleased(date: string | null): string | null {
  if (!date) return null;
  const iso = date.replace(/\//g, '-');
  const t = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function sectionOf(
  group: PrintGroup,
  by: ShelfGrouping
): Omit<ShelfSection, 'prints' | 'copies' | 'quotedCopies' | 'valueCents'> {
  const set = setOf(group.card);
  const released = releasedOf(group.card);
  if (by === 'language') {
    const [code, name] = languageOf(group.card);
    return { key: `lang|${code}`, code, name, era: null, released: null };
  }
  if (by === 'era') {
    const series = str(set?.series);
    const year = yearOf(released);
    if (series)
      return { key: `era|${series}`, code: year ?? 'ERA', name: series, era: null, released: null };
    if (year)
      return {
        key: `year|${year}`,
        code: year,
        name: `Released ${year}`,
        era: null,
        released: null,
      };
    return { key: 'era|unknown', code: '—', name: 'Era not recorded', era: null, released: null };
  }
  const name = str(set?.name);
  const id = str(set?.id) ?? name;
  if (!id)
    return { key: 'set|unknown', code: '—', name: 'Set not recorded', era: null, released: null };
  return {
    key: `set|${group.game}|${id}`,
    code: id,
    name: name ?? id,
    era: str(set?.series),
    released: formatReleased(released),
  };
}

const byNumber = (a: PrintGroup, b: PrintGroup) => {
  const na = typeof a.card?.number === 'string' ? a.card.number : '';
  const nb = typeof b.card?.number === 'string' ? b.card.number : '';
  return (
    na.localeCompare(nb, 'en', { numeric: true }) ||
    a.cardName.localeCompare(b.cardName) ||
    a.key.localeCompare(b.key)
  );
};

/** Sections newest release first (unknown last); prints in each by card number. Held copies only. */
export function shelfSections(groups: readonly PrintGroup[], by: ShelfGrouping): ShelfSection[] {
  const sections = new Map<string, ShelfSection & { sortDate: string }>();
  for (const group of groups) {
    if (group.copies <= 0) continue;
    const head = sectionOf(group, by);
    let section = sections.get(head.key);
    if (!section) {
      section = { ...head, prints: [], copies: 0, quotedCopies: 0, valueCents: null, sortDate: '' };
      sections.set(head.key, section);
    }
    section.prints.push(group);
    section.copies += group.copies;
    section.quotedCopies += group.quotedCopies;
    if (group.valueCents !== null)
      section.valueCents = (section.valueCents ?? 0) + group.valueCents;
    const date = releasedOf(group.card) ?? '';
    if (date > section.sortDate) section.sortDate = date;
  }
  return [...sections.values()]
    .sort((a, b) => {
      const unknownA = a.key.endsWith('|unknown') ? 1 : 0;
      const unknownB = b.key.endsWith('|unknown') ? 1 : 0;
      return (
        unknownA - unknownB || b.sortDate.localeCompare(a.sortDate) || a.name.localeCompare(b.name)
      );
    })
    .map(({ sortDate: _sortDate, ...section }) => ({
      ...section,
      prints: section.prints.sort(byNumber),
    }));
}
