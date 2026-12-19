/**
 * Market identity for a price. Each level is kept separate so a quote can only
 * be joined to observations of the same thing:
 *
 *   game -> localized set/release -> catalog card -> exact printing
 *   (edition, art, stamp, signature) -> finish -> raw condition or slab
 *   (company, grade, designation) -> provider product ids.
 *
 * A collector's own copy, lot and certification number are not part of this
 * identity; they live with the vault.
 */

import { normalizeVariantKey } from '../normalizeVariantKey';

export type Game = 'pokemon' | 'onepiece';

export type Edition = 'unlimited' | 'first_edition' | 'shadowless';

export type RawCondition =
  | 'near_mint'
  | 'lightly_played'
  | 'moderately_played'
  | 'heavily_played'
  | 'damaged';

/** `mixed` is an average over conditions; `unspecified` is a feed that does not say. */
export type RawConditionScope = RawCondition | 'mixed' | 'unspecified';

export interface CardNumber {
  /** Exactly what the source printed, untouched. */
  original: string;
  /** Collation key: trimmed, upper-cased, `#` removed. Leading zeros, suffixes and punctuation stay. */
  key: string;
  /** Part before the set total ("215" in "215/203", "TG30" in "TG30/TG30"). */
  collector: string;
  /** Printed set total after the slash, when present. */
  setTotal: string | null;
  /** Letters before the digits ("TG", "SWSH", "OP01-"). */
  prefix: string;
  /** Digits with their leading zeros ("001"). Empty when the number has none. */
  digits: string;
  /** Letters after the digits ("a" in "4a"). */
  suffix: string;
  /** Parallel / alternate printing marker ("p1", "r2") split off a One Piece image id. */
  parallel: string | null;
  /**
   * Zero-stripped, punctuation-free form for finding join candidates only.
   * Two numbers with the same loose key still need positive evidence to join.
   */
  looseKey: string;
}

const PARALLEL_SUFFIX = /_([pr]\d+)$/i;

export function normalizeCardNumber(input: string | number | null | undefined): CardNumber | null {
  if (input == null) return null;
  const original = String(input);
  let key = original.trim().replace(/^#\s*/, '').toUpperCase().replace(/\s+/g, ' ');
  if (key === '') return null;

  let parallel: string | null = null;
  const parallelMatch = PARALLEL_SUFFIX.exec(key);
  if (parallelMatch) {
    parallel = parallelMatch[1].toLowerCase();
    key = key.slice(0, parallelMatch.index);
  }

  const slash = key.indexOf('/');
  const collector = slash >= 0 ? key.slice(0, slash).trim() : key;
  const setTotal = slash >= 0 ? key.slice(slash + 1).trim() || null : null;

  // Last digit run is the collector number; everything before it is prefix.
  const parts = /^(.*?)(\d+)([^\d]*)$/.exec(collector);
  const prefix = parts ? parts[1] : collector;
  const digits = parts ? parts[2] : '';
  const suffix = parts ? parts[3] : '';

  const looseDigits = digits.replace(/^0+(?=\d)/, '');
  const looseKey = `${prefix}${looseDigits}${suffix}`.replace(/[^A-Z0-9]/g, '');

  return {
    original,
    key: parallel ? `${key}_${parallel.toUpperCase()}` : key,
    collector,
    setTotal,
    prefix,
    digits,
    suffix,
    parallel,
    looseKey: parallel ? `${looseKey}_${parallel.toUpperCase()}` : looseKey,
  };
}

export interface PrintingDetail {
  edition: Edition;
  /** Alternate art / parallel marker that makes this a different printing ("p1", "manga"). */
  art: string | null;
  /** Stamp or overprint ("staff", "prerelease", "championship 2023"). */
  stamp: string | null;
  /** Signed by the artist or a player. A signed copy is never priced as unsigned. */
  signed: boolean;
}

export interface RawAsset {
  kind: 'raw';
  condition: RawConditionScope;
}

export interface SlabAsset {
  kind: 'slab';
  /** Lower-case company key: psa, bgs, cgc, sgc, tag, ace. */
  company: string;
  /** Numeric grade as printed on the label ("10", "9.5"). */
  grade: string;
  /** Label that changes value at the same number ("black_label", "pristine", "perfect"). */
  designation: string | null;
}

export type AssetScope = RawAsset | SlabAsset;

export interface ProviderRef {
  provider: string;
  productId: string | null;
  variantId: string | null;
  /** How the join was made. Only `provider_id` and `exact_mapping` are positive evidence. */
  evidence: 'provider_id' | 'exact_mapping' | 'name_number_set' | 'inferred';
}

export interface QuoteIdentity {
  game: Game;
  /** Language of the release ("en", "ja"). A Japanese print is a different market. */
  language: string;
  set: { id: string; name: string | null };
  card: { catalogId: string; name: string | null; number: CardNumber | null };
  printing: PrintingDetail;
  /** Normalized finish key with the edition removed ("holofoil", "reverseholofoil", "normal"). */
  finish: string;
  asset: AssetScope;
  providers?: ProviderRef[];
}

/**
 * Splits a legacy variant key ("1stEditionHolofoil", "unlimitedHolofoil",
 * "Reverse Holofoil") into edition and finish. Cardmarket channel labels are
 * not finishes; they map to the finish they describe.
 */
export function parseVariantKey(value: string | null | undefined): {
  edition: Edition;
  finish: string;
} {
  let key = normalizeVariantKey(value ?? undefined);
  let edition: Edition = 'unlimited';
  if (key.startsWith('1stedition')) {
    edition = 'first_edition';
    key = key.slice('1stedition'.length);
  } else if (key.startsWith('shadowless')) {
    edition = 'shadowless';
    key = key.slice('shadowless'.length);
  } else if (key.startsWith('unlimited')) {
    key = key.slice('unlimited'.length);
  }
  if (key.startsWith('cardmarket')) key = key.includes('holo') ? 'holofoil' : 'normal';
  if (key === 'holo') key = 'holofoil';
  if (key === 'reverse' || key === 'reverseholo') key = 'reverseholofoil';
  return { edition, finish: key === '' ? 'normal' : key };
}

const DESIGNATION_ALIASES: Array<[RegExp, string]> = [
  [/black(\s*label)?/, 'black_label'],
  [/pristine/, 'pristine'],
  [/perfect/, 'perfect'],
  [/gold(\s*label)?/, 'gold_label'],
  [/authentic/, 'authentic'],
];

/**
 * Splits a grade label into number and designation, so "BGS 10 Black Label"
 * and "BGS 10" never share a price.
 */
export function parseSlabGrade(
  company: string,
  gradeLabel: string
): { company: string; grade: string; designation: string | null } {
  const normalizedCompany =
    company.trim().toLowerCase() === 'beckett' ? 'bgs' : company.trim().toLowerCase();
  const label = gradeLabel.trim().toLowerCase();
  const numeric = /\d+(?:\.\d+)?/.exec(label);
  const rest = numeric ? label.replace(numeric[0], ' ').trim() : label;
  let designation: string | null = null;
  for (const [pattern, name] of DESIGNATION_ALIASES) {
    if (pattern.test(rest)) {
      designation = name;
      break;
    }
  }
  if (designation == null && rest !== '') designation = rest.replace(/\s+/g, '_');
  return { company: normalizedCompany, grade: numeric ? numeric[0] : label, designation };
}

export function assetKey(asset: AssetScope): string {
  if (asset.kind === 'raw') return `raw:${asset.condition}`;
  return `slab:${asset.company}:${asset.grade}:${asset.designation ?? '-'}`;
}

/** Stable string for an identity. Two identities with the same key price the same thing. */
export function identityKey(identity: QuoteIdentity): string {
  return [
    identity.game,
    identity.language.toLowerCase(),
    identity.set.id,
    identity.card.catalogId,
    identity.card.number ? identity.card.number.key : '-',
    identity.printing.edition,
    identity.printing.art ?? '-',
    identity.printing.stamp ?? '-',
    identity.printing.signed ? 'signed' : 'unsigned',
    identity.finish,
    assetKey(identity.asset),
  ].join('|');
}

export type ScopeMismatch =
  | 'different_game'
  | 'different_language'
  | 'different_set'
  | 'different_card'
  | 'different_number'
  | 'different_edition'
  | 'different_art'
  | 'different_stamp'
  | 'different_signature'
  | 'different_finish'
  | 'different_asset_kind'
  | 'different_condition'
  | 'mixed_condition'
  | 'unspecified_condition'
  | 'different_grading_company'
  | 'different_grade'
  | 'different_grade_designation';

const lower = (value: string | null): string | null => (value == null ? null : value.toLowerCase());

/**
 * Every way `observed` differs from `requested`. An empty list means the
 * observation prices exactly the requested thing. Name is never compared: a
 * shared name (or number) is not evidence of the same card.
 */
export function scopeMismatches(
  requested: QuoteIdentity,
  observed: QuoteIdentity
): ScopeMismatch[] {
  const out: ScopeMismatch[] = [];
  if (requested.game !== observed.game) out.push('different_game');
  if (requested.language.toLowerCase() !== observed.language.toLowerCase()) {
    out.push('different_language');
  }
  if (requested.set.id !== observed.set.id) out.push('different_set');
  if (requested.card.catalogId !== observed.card.catalogId) out.push('different_card');
  const requestedNumber = requested.card.number ? requested.card.number.key : null;
  const observedNumber = observed.card.number ? observed.card.number.key : null;
  if (requestedNumber != null && observedNumber != null && requestedNumber !== observedNumber) {
    out.push('different_number');
  }
  if (requested.printing.edition !== observed.printing.edition) out.push('different_edition');
  if (lower(requested.printing.art) !== lower(observed.printing.art)) out.push('different_art');
  if (lower(requested.printing.stamp) !== lower(observed.printing.stamp)) {
    out.push('different_stamp');
  }
  if (requested.printing.signed !== observed.printing.signed) out.push('different_signature');
  if (requested.finish !== observed.finish) out.push('different_finish');

  const want = requested.asset;
  const have = observed.asset;
  if (want.kind !== have.kind) {
    out.push('different_asset_kind');
  } else if (want.kind === 'raw' && have.kind === 'raw') {
    if (want.condition !== have.condition) {
      if (have.condition === 'mixed') out.push('mixed_condition');
      else if (have.condition === 'unspecified') out.push('unspecified_condition');
      else out.push('different_condition');
    }
  } else if (want.kind === 'slab' && have.kind === 'slab') {
    if (want.company !== have.company) out.push('different_grading_company');
    if (want.grade !== have.grade) out.push('different_grade');
    if ((want.designation ?? null) !== (have.designation ?? null)) {
      out.push('different_grade_designation');
    }
  }
  return out;
}

const FINISH_LABELS: Record<string, string> = {
  normal: 'Normal',
  holofoil: 'Holofoil',
  reverseholofoil: 'Reverse Holofoil',
};

export function finishLabel(finish: string): string {
  if (FINISH_LABELS[finish]) return FINISH_LABELS[finish];
  return finish.charAt(0).toUpperCase() + finish.slice(1);
}

const EDITION_LABELS: Record<Edition, string> = {
  unlimited: 'Unlimited',
  first_edition: '1st Edition',
  shadowless: 'Shadowless',
};

export function editionLabel(edition: Edition): string {
  return EDITION_LABELS[edition];
}

const CONDITION_LABELS: Record<RawConditionScope, string> = {
  near_mint: 'Near Mint',
  lightly_played: 'Lightly Played',
  moderately_played: 'Moderately Played',
  heavily_played: 'Heavily Played',
  damaged: 'Damaged',
  mixed: 'Mixed conditions',
  unspecified: 'Condition not stated',
};

const DESIGNATION_LABELS: Record<string, string> = {
  black_label: 'Black Label',
  pristine: 'Pristine',
  perfect: 'Perfect',
  gold_label: 'Gold Label',
  authentic: 'Authentic',
};

const COMPANY_LABELS: Record<string, string> = {
  psa: 'PSA',
  bgs: 'BGS',
  cgc: 'CGC',
  sgc: 'SGC',
  tag: 'TAG',
  ace: 'ACE',
};

export function assetLabel(asset: AssetScope): string {
  if (asset.kind === 'raw') return CONDITION_LABELS[asset.condition];
  const company = COMPANY_LABELS[asset.company] ?? asset.company.toUpperCase();
  const designation = asset.designation
    ? ` ${DESIGNATION_LABELS[asset.designation] ?? asset.designation.replace(/_/g, ' ')}`
    : '';
  return `${company} ${asset.grade}${designation}`;
}
