/**
 * Decide what an eBay listing is, against the catalog prints it could be.
 *
 * Pure: the caller looks up candidate prints (by collector number) and this
 * returns one verdict. The crawl, the deal watcher and the precision benchmark
 * all go through here, so a rule fixed for one is fixed for all three.
 *
 * Order matters. A listing is first required to be one standard card, in the
 * catalog's language, in a holder whose grade can be read. Only then are the
 * candidate prints narrowed to the exact print the title describes, and the
 * survivor scored. Anything matched on assumptions goes to review, not the feed.
 */
import {
  detectOpPrintFamily,
  expectedOpPrintFamily,
  opPrintFamiliesMatch,
  stripOpNameDecorators,
} from '../onePiecePriceCharting';
import {
  expectedPcFinishFamily,
  normalizeCardNumber,
  titleIncludesSet,
} from '../priceChartingClient';
import {
  isEnglishCatalogCard,
  pickBestListingMatch,
  scoreListingAgainstCard,
  type CatalogCardRef,
  type ListingMatchResult,
  type MatchEvidenceCode,
} from '../ebayDealMatcher';
import { parseEbayListingTitle, type ParsedEbayListing } from '../ebayListingParser';
import { DEFAULT_MIN_MATCH_CONFIDENCE, matchConfidenceTier } from '../../utils/dealScoring';
import { classifyListingKind, type ListingKindResult } from './listingKind';
import type { RejectReason } from './crawlTally';

export type JudgeGame = 'pokemon' | 'onepiece';

export interface JudgeInput {
  title: string;
  description?: string | null;
  itemCountry?: string | null;
  game: JudgeGame;
}

/** Why a matched listing needs a person to look before it counts as a deal. */
export type ReviewReason =
  | 'low_confidence'
  | 'ambiguous_print'
  | 'set_not_named'
  | 'set_conflict'
  | 'grade_hype'
  | 'altered_or_error'
  | 'description_flag';

export type MatchCheckField =
  | 'single_card'
  | 'language'
  | 'name'
  | 'number'
  | 'set'
  | 'print'
  | 'grade'
  | 'condition';

/** `confirmed` is stated in the listing; `assumed` is the default we fell back to. */
export type MatchCheckStatus = 'confirmed' | 'assumed' | 'not_stated';

export interface MatchCheck {
  field: MatchCheckField;
  status: MatchCheckStatus;
}

export type JudgeVerdict =
  | {
      decision: 'reject';
      reason: RejectReason | 'unmatched';
      evidence: string | null;
      parsed: ParsedEbayListing;
    }
  | {
      decision: 'match';
      card: CatalogCardRef;
      match: ListingMatchResult;
      /** Empty means the match is exact enough for the deal feed. */
      reviewReasons: ReviewReason[];
      checks: MatchCheck[];
      parsed: ParsedEbayListing;
      kind: ListingKindResult;
    };

/**
 * Stamps, events and reprints that make a different card out of the same name
 * and number. A listing and a catalog print must agree on every one of these.
 */
const PRINT_TAGS: Array<{ tag: string; re: RegExp }> = [
  { tag: 'reprint', re: /\breprint\b/i },
  { tag: 'prerelease', re: /\bpre[\s-]?release\b/i },
  { tag: 'staff', re: /\bstaff\b/i },
  { tag: 'stamped', re: /\bstamp(?:ed)?\b/i },
  { tag: 'championship', re: /\bchampionships?\b|\bworlds?\s+\d{4}\b/i },
  { tag: 'winner', re: /\bwinner\b|\b1st\s+place\b/i },
  { tag: 'finalist', re: /\bfinalist\b|\btop\s*(?:8|16|32)\b/i },
  { tag: 'judge', re: /\bjudge\b/i },
  { tag: 'serial', re: /\bserial(?:ized|\s+number(?:ed)?)?\b/i },
  { tag: 'box_topper', re: /\bbox\s*topper\b/i },
  { tag: 'jolly_roger', re: /\bjolly\s*roger\b/i },
  { tag: 'textured', re: /\btextured\b/i },
  { tag: 'full_art', re: /\bfull\s*art\b/i },
  { tag: 'shadowless', re: /\bshadowless\b/i },
  { tag: 'cosmos', re: /\bcosmos\b/i },
  { tag: 'cracked_ice', re: /\bcracked\s*ice\b/i },
  { tag: 'league', re: /\bleague\b/i },
  { tag: 'pokemon_center', re: /\bpok[eé]mon\s+cent(?:er|re)\b/i },
  { tag: 'celebrations', re: /\bcelebrations?\b|\bclassic\s+collection\b|\b25th\b/i },
  { tag: 'gold', re: /\bgold\b/i },
  { tag: 'metal', re: /\bmetal\b/i },
  { tag: 'event', re: /\b(?:event|tournament|promotion)\s+pack\b/i },
];

/** Print tags that a seller may leave out of a title without it being a different card. */
const OPTIONAL_IN_TITLE = new Set(['full_art', 'textured', 'gold', 'jolly_roger', 'league']);

/** Signed, misprinted and miscut copies are not priced by the standard card. */
const ALTERED_OR_ERROR_RE =
  /\b(?:signed|autograph(?:ed)?|auto|misprint|miscut|mis[\s-]?cut|error|off[\s-]?cent(?:er|re)(?:ed)?|crimp(?:ed)?|ink(?:ed)?|test\s+print)\b/i;

function printTags(text: string): Set<string> {
  const tags = new Set<string>();
  for (const { tag, re } of PRINT_TAGS) {
    if (re.test(text)) tags.add(tag);
  }
  return tags;
}

/** The catalog's words for a print: its name decorations and its set. */
function cardPrintText(card: CatalogCardRef): string {
  return `${card.cardName} ${card.setName} ${card.variantKey || ''}`;
}

/** Tags that are themselves a stamp, so a title's bare "stamped" is satisfied by them. */
const STAMP_TAGS = ['stamped', 'staff', 'prerelease', 'league', 'pokemon_center', 'championship'];

function printTagsAgree(titleTags: Set<string>, cardTags: Set<string>): boolean {
  for (const tag of titleTags) {
    if (tag === 'stamped' && STAMP_TAGS.some((stamp) => cardTags.has(stamp))) continue;
    if (!cardTags.has(tag)) return false;
  }
  for (const tag of cardTags) {
    if (!titleTags.has(tag) && !OPTIONAL_IN_TITLE.has(tag)) return false;
  }
  return true;
}

/**
 * Words that make a different Pokémon out of the same base name: "Dark
 * Charizard" and "Charizard ex" are not "Charizard".
 */
const NAME_PREFIXES = new Set([
  'dark',
  'light',
  'shining',
  'radiant',
  'shiny',
  'mega',
  'm',
  'primal',
  'alolan',
  'galarian',
  'hisuian',
  'paldean',
  'ancient',
  'future',
  'origin',
  'crystal',
  'rockets',
  'team',
]);
const NAME_SUFFIXES = new Set([
  'v',
  'vmax',
  'vstar',
  'vunion',
  'ex',
  'gx',
  'lvx',
  'lv',
  'prime',
  'break',
  'legend',
  'star',
  'delta',
  'tera',
  'x',
  'y',
]);

const nameTokens = (text: string): string[] =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’.]/g, '')
    .split(/[^a-z0-9&]+/)
    .filter(Boolean);

/**
 * True when the title only carries this name as part of a different card's
 * name: "Lugia VSTAR" for Lugia V, "Dark Charizard" or "Brock's Pikachu" for
 * the plain card, "Charizard & Braixen GX" for Charizard.
 */
export function nameOnlyInsideAnotherName(title: string, cardName: string): boolean {
  const name = nameTokens(cardName.replace(/\s*[([][^)\]]*[)\]]/g, ' '));
  // "Lugia V" is the base name Lugia with the suffix V.
  let baseLength = name.length;
  while (baseLength > 1 && NAME_SUFFIXES.has(name[baseLength - 1])) baseLength -= 1;
  const base = name.slice(0, baseLength);
  const suffix = name.slice(baseLength).join(' ');
  const words = nameTokens(title);
  if (base.length === 0) return false;

  const possessive = /['’]s\s/i.test(title);
  let found = false;
  for (let i = 0; i + base.length <= words.length; i += 1) {
    if (!base.every((token, j) => words[i + j] === token)) continue;
    found = true;
    const before = words[i - 1];
    let end = i + base.length;
    const listed: string[] = [];
    while (end < words.length && NAME_SUFFIXES.has(words[end])) {
      listed.push(words[end]);
      end += 1;
    }
    const owned = possessive && before != null && before.length > 2 && before.endsWith('s');
    const prefixed = before != null && NAME_PREFIXES.has(before) && !base.includes(before);
    const tagTeam = before === '&' || words[end] === '&';
    if (!owned && !prefixed && !tagTeam && listed.join(' ') === suffix) return false;
  }
  return found;
}

/** "Eevee (Staff)" is written "Eevee ... Staff" in a title; the name to look for is Eevee. */
function undecoratedName(cardName: string): string {
  return (
    cardName
      .replace(/\s*[([][^)\]]*[)\]]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || cardName
  );
}

/** The total printed on the card in a "58/102" number, when the title gives one. */
function listedSetTotal(parsed: ParsedEbayListing): number | null {
  const total = (parsed.cardNumber || '').split('/')[1];
  if (!total || !/^\d+$/.test(total)) return null;
  return Number(total);
}

/**
 * A printed total cannot exceed the highest number in the set, and secret
 * rares only add a fraction on top of it. "4/130" is not a 102-card set.
 */
function setTotalConflicts(total: number | null, card: CatalogCardRef): boolean {
  const max = card.setMaxNumber;
  if (total == null || max == null || max < 20) return false;
  return total > max || total < max * 0.3;
}

/** "Base Set 2" names a different set than "Base Set". */
function titleNamesNumberedSequel(title: string, setName: string): boolean {
  const escaped = setName
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  if (!escaped || /\d\s*$/.test(setName)) return false;
  return new RegExp(`${escaped}\\s+(?:[2-9]|ii|iii)(?![\\d/])(?=\\s|$)`, 'i').test(title);
}

/** `OP-09::OP09-118_p1::Gol.D.Roger (Alternate Art)` → `OP09-118_p1`. */
function opImageId(card: CatalogCardRef): string | null {
  const parts = card.cardId.split('::');
  return parts.length >= 2 ? parts[1] : null;
}

/** The catalog name says which print it is; the image suffix is only a fallback. */
function opCardFamily(card: CatalogCardRef) {
  const byName = expectedOpPrintFamily({ cardName: card.cardName });
  if (byName !== 'standard') return byName;
  return expectedOpPrintFamily({ cardName: card.cardName, cardImageId: opImageId(card) });
}

/** eBay shorthand the PriceCharting-title detector does not know. */
function opListingFamily(title: string) {
  const detected = detectOpPrintFamily(title, '');
  if (detected !== 'standard') return detected;
  if (/\b(?:aa|alt|sr\s*parallel|p1)\b/i.test(title)) return 'parallel' as const;
  return detected;
}

/** Labels the One Piece print family already compares. */
const OP_FAMILY_LABEL_RE =
  /^(?:alternate art|parallel|manga|super rare alternate art|red super alternate art|red manga|wanted poster|treasure rare|tournament winner|gift collection.*|.*anniversary.*)$/i;

/** How a catalog label is written on eBay when it is not written the same way. */
const LABEL_ALIASES: Array<{ label: RegExp; title: RegExp }> = [
  {
    label: /^alternate (?:full )?art(?: secret)?$/i,
    title: /\balt(?:ernate)?\.?\s*(?:full\s*)?art\b|\baa\b/i,
  },
  { label: /^secret$/i, title: /\bsecret\b|\bsec\b/i },
  { label: /^full art$/i, title: /\bfull\s*art\b|\bfa\b/i },
  { label: /^prerelease$/i, title: /\bpre[\s-]?release\b/i },
  { label: /^sp$/i, title: /\bsp\b/i },
  { label: /^spr$/i, title: /\bspr\b/i },
];

const GENERIC_LABEL_WORDS = new Set(['pattern', 'version', 'edition']);

const squeeze = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Parenthetical labels on a catalog name that mark a distinct print:
 * "(Prerelease)", "(Master Ball Pattern)", "(Jolly Roger Foil)". Bare numbers
 * and collector numbers only tell same-named cards apart and are skipped.
 */
function printLabels(card: CatalogCardRef, game: JudgeGame): string[] {
  const labels: string[] = [];
  for (const match of card.cardName.matchAll(/[([]([^)\]]+)[)\]]/g)) {
    const label = match[1].trim();
    if (!label || /^\d+$/.test(label)) continue;
    if (/^[a-z]{1,4}-?\d{1,3}(?:-\d{3})?$/i.test(label)) continue;
    if (game === 'onepiece' && OP_FAMILY_LABEL_RE.test(label)) continue;
    labels.push(label.toLowerCase());
  }
  return labels;
}

function titleStatesLabel(label: string, title: string, squeezedTitle: string): boolean {
  const alias = LABEL_ALIASES.find((entry) => entry.label.test(label));
  if (alias) return alias.title.test(title);
  const words = label.split(/[^a-z0-9]+/).filter((word) => word && !GENERIC_LABEL_WORDS.has(word));
  if (words.length === 0) return true;
  return squeezedTitle.includes(words.join(''));
}

/** A set id `OP-09` and the prefix of `OP09-118` both normalize to `op09`. */
function opSetCode(setId: string | null | undefined): string {
  return (setId || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function opNumberSetCode(number: string | null | undefined): string {
  const match = (number || '').toLowerCase().match(/^([a-z]+)-?(\d{1,2})-\d{3}$/);
  return match ? `${match[1]}${match[2]}` : '';
}

/**
 * One Piece names are written "Monkey.D.Luffy" in the catalog and "Luffy" on
 * eBay. The last name-part of four letters or more is what titles carry.
 */
function opMatchName(cardName: string): string {
  const base = stripOpNameDecorators(cardName).replace(/\s+-\s+\S+$/, '');
  const parts = base.split(/[.\s]+/).filter((part) => part.length >= 4);
  return parts.length > 0 ? parts[parts.length - 1] : base;
}

/**
 * Keep only the catalog prints the title can be describing.
 *
 * A print survives when the title states every label that sets it apart from
 * another print of the same number, and states no label or stamp that the
 * print does not carry. A title that says nothing leaves only the plain print.
 */
function narrowToExactPrint(
  input: JudgeInput,
  candidates: CatalogCardRef[]
): { prints: CatalogCardRef[]; printStated: boolean } {
  const titleTags = printTags(input.title);
  const squeezedTitle = squeeze(input.title);
  const number = (card: CatalogCardRef) => normalizeCardNumber(card.cardNumber || '');

  const labelled = candidates.map((card) => ({ card, labels: printLabels(card, input.game) }));
  const stated = new Set<string>();
  for (const { labels } of labelled) {
    for (const label of labels) {
      if (titleStatesLabel(label, input.title, squeezedTitle)) stated.add(label);
    }
  }

  let printStated = titleTags.size > 0 || stated.size > 0;
  const listedFamily = input.game === 'onepiece' ? opListingFamily(input.title) : null;
  if (listedFamily && listedFamily !== 'standard') printStated = true;

  const prints = labelled
    .filter(({ card, labels }) => {
      if (!printTagsAgree(titleTags, printTags(cardPrintText(card)))) return false;
      if (listedFamily && !opPrintFamiliesMatch(opCardFamily(card), listedFamily)) return false;
      const siblings = labelled.filter((other) => number(other.card) === number(card));
      for (const label of labels) {
        const setsApart = siblings.some((other) => !other.labels.includes(label));
        if (setsApart && !stated.has(label)) return false;
      }
      // A label the title states, carried by another print of this number but not this one.
      for (const label of stated) {
        if (labels.includes(label)) continue;
        if (siblings.some((other) => other.labels.includes(label))) return false;
      }
      return true;
    })
    .map(({ card }) => card);
  return { prints, printStated };
}

function buildChecks(
  parsed: ParsedEbayListing,
  evidence: MatchEvidenceCode[],
  printStated: boolean
): MatchCheck[] {
  const has = (code: MatchEvidenceCode) => evidence.includes(code);
  const finishStated = parsed.finishFamily !== 'standard';
  return [
    { field: 'single_card', status: 'confirmed' },
    { field: 'language', status: has('language_match') ? 'confirmed' : 'assumed' },
    { field: 'name', status: has('name_match') ? 'confirmed' : 'not_stated' },
    { field: 'number', status: has('exact_card_number') ? 'confirmed' : 'not_stated' },
    { field: 'set', status: has('set_match') ? 'confirmed' : 'not_stated' },
    { field: 'print', status: printStated || finishStated ? 'confirmed' : 'assumed' },
    ...(parsed.isGraded ? [{ field: 'grade' as const, status: 'confirmed' as const }] : []),
  ];
}

export function judgeListing(input: JudgeInput, candidates: CatalogCardRef[]): JudgeVerdict {
  const description = input.description ?? null;
  const parsed = parseEbayListingTitle(input.title, description, {
    itemCountry: input.itemCountry,
  });
  const reject = (reason: RejectReason | 'unmatched', evidence: string | null): JudgeVerdict => ({
    decision: 'reject',
    reason,
    evidence,
    parsed,
  });

  const kind = classifyListingKind(input.title, description);
  if (kind.exclusion) return reject(kind.exclusion, kind.evidence);
  if (parsed.language === 'ja' || parsed.language === 'other') {
    return reject('wrong_language', parsed.language);
  }
  if (parsed.isGraded && (!parsed.grade || parsed.gradeIssue)) {
    return reject('grade_unclear', parsed.gradeIssue);
  }

  const english = candidates.filter(isEnglishCatalogCard);
  if (english.length === 0) return reject('unmatched', null);

  const sameCard =
    input.game === 'onepiece'
      ? english.map((card) => ({
          ...card,
          matchName: card.matchName ?? opMatchName(card.cardName),
        }))
      : english
          .filter(
            (card) => !nameOnlyInsideAnotherName(input.title, card.matchName || card.cardName)
          )
          .map((card) => ({
            ...card,
            matchName: card.matchName ?? undecoratedName(card.cardName),
          }));
  if (sameCard.length === 0) return reject('unmatched', null);

  // The printed total rules out sets of a different size before anything is scored.
  const total = listedSetTotal(parsed);
  // Is this a card we track, whatever its finish? Used to name the reason for a miss.
  const tracked = (cards: CatalogCardRef[]): boolean =>
    cards.some(
      (card) =>
        scoreListingAgainstCard(
          input.title,
          { ...parsed, finishFamily: expectedPcFinishFamily(card.variantKey) },
          card
        ) != null
    );
  const sizeFits = sameCard.filter((card) => !setTotalConflicts(total, card));
  const named = sizeFits.filter((card) => !titleNamesNumberedSequel(input.title, card.setName));
  // A set of another size, or "Base Set 2" for Base Set: the same number in a different set.
  const otherSet =
    named.length < sameCard.length && tracked(sameCard.filter((card) => !named.includes(card)));
  const miss = (): JudgeVerdict =>
    reject(
      otherSet ? 'wrong_set' : tracked(named) ? 'wrong_print' : 'unmatched',
      otherSet && total != null ? `/${total}` : null
    );
  if (named.length === 0) return miss();

  const { prints, printStated } = narrowToExactPrint(input, named);
  if (prints.length === 0) return miss();

  let match = pickBestListingMatch(input.title, parsed, prints);
  if (!match) return miss();

  const sameNumber = (a: CatalogCardRef, b: CatalogCardRef) =>
    normalizeCardNumber(a.cardNumber || '') === normalizeCardNumber(b.cardNumber || '');
  const titleTags = printTags(input.title);
  // A cheaper reprint shares this name and number, and sellers often leave the
  // word out. The title alone cannot say which of the two this is.
  const chosen = match.card;
  const isChosen = (other: CatalogCardRef) => other.uniqueIdentifier === chosen.uniqueIdentifier;
  const titleNamesChosenSet =
    Boolean(chosen.setName) && titleIncludesSet(input.title, chosen.setName);
  const silentReprintRival = named.some((other) => {
    if (titleNamesChosenSet || isChosen(other) || !sameNumber(other, chosen)) return false;
    const tags = printTags(cardPrintText(other));
    return (
      (tags.has('reprint') && !titleTags.has('reprint')) ||
      (tags.has('celebrations') && !titleTags.has('celebrations'))
    );
  });

  // A One Piece number carries its set (OP09-118 is from OP-09). When the one
  // surviving print is that set's own, the number is the set evidence.
  if (input.game === 'onepiece' && match.confidenceTier !== 'unresolved' && !silentReprintRival) {
    const fromOwnSet =
      opNumberSetCode(chosen.cardNumber) !== '' &&
      opNumberSetCode(chosen.cardNumber) === opSetCode(chosen.setId);
    const rivals = prints.filter((other) => !isChosen(other) && sameNumber(other, chosen));
    if (fromOwnSet && rivals.length === 0 && !match.evidence.includes('set_match')) {
      const confidence = Math.min(1, Math.round((match.confidence + 0.18) * 100) / 100);
      match = {
        ...match,
        confidence,
        confidenceTier: matchConfidenceTier(confidence),
        evidence: [...match.evidence, 'set_match'],
        reprintRisk: false,
      };
    }
  }

  const reviewReasons: ReviewReason[] = [];
  if (match.confidenceTier === 'unresolved' || silentReprintRival) {
    reviewReasons.push('ambiguous_print');
  } else if (match.confidence < DEFAULT_MIN_MATCH_CONFIDENCE) reviewReasons.push('low_confidence');
  if (match.reprintRisk || !match.evidence.includes('set_match'))
    reviewReasons.push('set_not_named');

  // Another tracked print of this number whose set the title also names.
  const namesAnotherSet = named.some(
    (other) =>
      !isChosen(other) &&
      other.setName !== chosen.setName &&
      titleIncludesSet(input.title, other.setName) &&
      !titleIncludesSet(chosen.setName, other.setName)
  );
  if (namesAnotherSet && !reviewReasons.includes('ambiguous_print')) {
    reviewReasons.push('set_conflict');
  }
  if (parsed.gradeIssue === 'hype') reviewReasons.push('grade_hype');
  if (ALTERED_OR_ERROR_RE.test(input.title)) reviewReasons.push('altered_or_error');
  if (kind.descriptionFlags.length > 0) reviewReasons.push('description_flag');

  return {
    decision: 'match',
    card: match.card,
    match,
    reviewReasons,
    checks: buildChecks(parsed, match.evidence, printStated),
    parsed,
    kind,
  };
}

/** The collector number the catalog is searched by for this listing. */
export function lookupNumberFor(parsed: ParsedEbayListing, game: JudgeGame): string | null {
  if (game === 'onepiece') return parsed.onePieceNumber;
  return parsed.collectorNumber || parsed.cardNumber;
}
