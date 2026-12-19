import type { ComponentType } from 'react';

/**
 * Sections other features add to card research without editing the page.
 *
 * Add one entry to RESEARCH_EXTENSIONS. The page renders every entry for the
 * current game at its placement, in `order` (then id) order, adds its anchor to
 * the section navigation, loads the module only when the page renders it, and
 * wraps it in an error boundary so a broken extension never takes the page
 * down. The default export of `load()` receives ResearchExtensionProps for the
 * exact print on screen and must render only that print's data.
 */

export type ResearchGame = 'pokemon' | 'onepiece';

/** The exact print a section is rendered for. */
export interface ResearchExtensionProps {
  cardId: string;
  game: ResearchGame;
  /** Variant key of the selected finish (for example `unlimitedHolofoil`); null for One Piece. */
  finish: string | null;
  cardName: string;
  setId: string | null;
}

/** Built-in section a registered section follows. */
export type ResearchPlacement = 'after-seller' | 'after-history' | 'after-evidence' | 'end';

export const RESEARCH_PLACEMENTS: readonly ResearchPlacement[] = [
  'after-seller',
  'after-history',
  'after-evidence',
  'end',
];

export interface ResearchExtension {
  /** Stable, unique id. */
  id: string;
  /** Section heading and navigation label (sentence case). */
  title: string;
  /** Element id the section navigation links to; unique on the page. */
  anchor: string;
  placement: ResearchPlacement;
  /** Lower renders first within a placement; ties are broken by id. Default 100. */
  order?: number;
  /** Games the section applies to. Default: both. */
  games?: readonly ResearchGame[];
  load: () => Promise<{ default: ComponentType<ResearchExtensionProps> }>;
}

/** Built-in anchors an extension may not reuse. */
export const RESERVED_ANCHORS: readonly string[] = [
  'top',
  'seller',
  'prints',
  'history',
  'grading',
  'sales',
  'research',
  'details',
];

export const RESEARCH_EXTENSIONS: ResearchExtension[] = [
  {
    id: 'market-replay',
    title: 'Market replay',
    anchor: 'replay',
    placement: 'after-history',
    load: () => import('../replay/ResearchReplaySection'),
  },
];

const ANCHOR_RE = /^[a-z][a-z0-9-]*$/;

/**
 * The registry as the page uses it: invalid entries (bad or reserved anchor,
 * unknown placement) and later duplicates of an id or anchor are left out, so
 * one bad entry cannot break navigation for the others.
 */
export function validExtensions(
  list: readonly ResearchExtension[] = RESEARCH_EXTENSIONS
): ResearchExtension[] {
  const ids = new Set<string>();
  const anchors = new Set<string>(RESERVED_ANCHORS);
  const out: ResearchExtension[] = [];
  for (const ext of list) {
    if (!ext || typeof ext.load !== 'function') continue;
    if (!RESEARCH_PLACEMENTS.includes(ext.placement)) continue;
    if (!ANCHOR_RE.test(ext.anchor) || anchors.has(ext.anchor) || ids.has(ext.id)) continue;
    ids.add(ext.id);
    anchors.add(ext.anchor);
    out.push(ext);
  }
  return out;
}

function byOrder(a: ResearchExtension, b: ResearchExtension): number {
  return (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id);
}

/** Entries for one placement and game, in render order. */
export function extensionsFor(
  placement: ResearchPlacement,
  game: ResearchGame,
  list: readonly ResearchExtension[] = RESEARCH_EXTENSIONS
): ResearchExtension[] {
  return validExtensions(list)
    .filter((ext) => ext.placement === placement && (!ext.games || ext.games.includes(game)))
    .sort(byOrder);
}

/** Every entry for a game in page order (placement, then order), for the section navigation. */
export function extensionNav(
  game: ResearchGame,
  list: readonly ResearchExtension[] = RESEARCH_EXTENSIONS
): Array<Pick<ResearchExtension, 'id' | 'title' | 'anchor' | 'placement'>> {
  return RESEARCH_PLACEMENTS.flatMap((placement) =>
    extensionsFor(placement, game, list).map(({ id, title, anchor }) => ({
      id,
      title,
      anchor,
      placement,
    }))
  );
}
