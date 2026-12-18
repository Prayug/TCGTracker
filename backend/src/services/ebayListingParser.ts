import { queryContainsNonEnglishScript } from '../utils/scriptDetection';
import {
  detectPcFinishFamily,
  normalizeCardNumber,
  type PcFinishFamily,
} from './priceChartingClient';
import type { DealRiskFlag } from '../utils/dealScoring';

export type ParsedListingLanguage = 'en' | 'ja' | 'other' | 'unknown';

export interface ParsedGrade {
  grader: string;
  grade: string;
}

/**
 * Why a slab's grade cannot be priced as read:
 * `multiple_grades` names more than one grade, `qualifier` is a PSA qualifier
 * such as OC, `authentic_only` is an Authentic or Altered holder with no number,
 * `unknown_grade` names a grading company without a grade we could read, and
 * `hype` talks about a grade the raw card might get ("PSA 10 candidate").
 */
export type GradeIssue =
  | 'multiple_grades'
  | 'qualifier'
  | 'authentic_only'
  | 'unknown_grade'
  | 'hype';

export interface ParsedEbayListing {
  cardNumber: string | null;
  collectorNumber: string | null;
  onePieceNumber: string | null;
  language: ParsedListingLanguage;
  grade: ParsedGrade | null;
  /** The card is in a grading-company holder, whether or not its grade could be read. */
  isGraded: boolean;
  gradeIssue: GradeIssue | null;
  finishFamily: PcFinishFamily;
  riskFlags: DealRiskFlag[];
  haystack: string;
}

const GRADERS: Record<string, string> = {
  psa: 'psa',
  bgs: 'bgs',
  beckett: 'bgs',
  bvg: 'bgs',
  cgc: 'cgc',
  sgc: 'sgc',
  tag: 'tag',
  ace: 'ace',
  ags: 'ags',
  pca: 'pca',
  hga: 'hga',
  mnt: 'mnt',
  pgs: 'pgs',
  dsg: 'dsg',
  gma: 'gma',
  ksa: 'ksa',
};

const GRADE_LABEL =
  '(?:gem\\s*(?:mint|mt)|mint|pristine|prist\\.?|perfect|black(?:\\s*label)?|nm[\\s-]*mt)';

/** "PSA 10", "CGC Pristine 10", "BGS 9.5", "SGC 8.5", "PSA GEM MT 10": company, labels, number. */
const SLAB_RE = new RegExp(
  `\\b(${Object.keys(GRADERS).join('|')})(?![a-z])[\\s:.#-]*((?:${GRADE_LABEL}\\s*)*)(10|[1-9](?:\\.5)?)(?![\\d/])(?!\\.\\d)(?!\\s*(?:th|st|nd|rd)\\b)((?:\\s*${GRADE_LABEL})*)`,
  'gi'
);
/** Companies whose name alone marks a slab. TAG and ACE are also card words. */
const MAJOR_GRADER_RE = /\b(psa|bgs|beckett|cgc|sgc)\b/i;
const BLACK_LABEL_RE = /\bbgs\s*[-.]?\s*black\s*label\b/i;
const PSA_QUALIFIER_RE = /^\s*\(?\s*(?:oc|mc|st|pd|mk)\b/i;
const AUTHENTIC_RE = /\b(authentic|altered|auth|aa)\b/i;
/** A raw card described by the grade someone hopes it gets. */
const GRADE_HYPE_RE =
  /\b(candidate|contender|potential|possibl[ey]|worthy|ready|quality|chance|hopeful|prospect|submit|ungraded|not\s+graded|never\s+graded|raw|send\s+(?:it\s+)?to|(?:should|could|might|may|will)\s+(?:get|grade|be)|looks?\s+(?:like\s+)?(?:a\s+)?(?:psa|bgs|cgc|10))\b|\?/i;

function gradeText(grader: string, number: string, labels: string): string {
  const l = labels.toLowerCase();
  if (number === '10') {
    if (grader === 'cgc' && /prist/.test(l)) return '10 pristine';
    if (grader === 'cgc' && /perfect/.test(l)) return '10 perfect';
    if (grader === 'bgs' && /black/.test(l)) return '10 black';
  }
  return number;
}

const ONE_PIECE_NUMBER_RE = /\b((?:OP|EB|ST|PRB)-?\d{1,2}-\d{3})\b/i;
const FRACTION_NUMBER_GLOBAL_RE = /\b([a-z]{0,4}\d{1,4})\s*\/\s*([a-z]{0,3}\d{2,4})\b/gi;
/** Promo and subset numbers written without a # or a total: SM184, SWSH066, TG23, GG44. */
const PREFIXED_NUMBER_RE = /\b((?:swsh|svp|sm|xy|bw|dp|hgss|tg|gg|rc)\s?\d{1,3})\b/i;
const HASH_NUMBER_RE = /#\s*([a-z]{0,4}\d{1,4}[a-z]?)/i;

const RISK_PATTERNS: Array<{ re: RegExp; flag: DealRiskFlag }> = [
  { re: /\b(proxy|proxies|fake|counterfeit|bootleg)\b/i, flag: 'possible_proxy_card' },
  { re: /\b(custom|handmade|altered art|fan[\s-]?art)\b/i, flag: 'possible_custom_card' },
  { re: /\b(reproduction|replica)\b/i, flag: 'possible_authenticity_issue' },
  {
    re: /\b(digital|code\s*card|ptcgo|ptcgl|tcg\s*live|online\s*code)\b/i,
    flag: 'possible_digital_item',
  },
  { re: /\bempty\s*(box|case|tin)\b|\bno\s+cards?\b/i, flag: 'possible_empty_box' },
  { re: /\b(case\s*only|slab\s*only|holder\s*only)\b/i, flag: 'possible_case_only' },
  {
    re: /\b(lot\s+of|lots?\s+of|\d+\s*x\s*\d|\bbundle\b|wholesale\s+lot)\b/i,
    flag: 'possible_lot',
  },
  {
    re: /\b(booster\s*pack|sealed\s+pack|\betb\b|elite\s+trainer|booster\s*box)\b/i,
    flag: 'possible_pack',
  },
  {
    re: /\b(damaged|creased|heavily\s+played|\bhp\b|water\s+damage|bent|torn)\b/i,
    flag: 'possible_damaged',
  },
];

const JP_SIGNAL_RE =
  /\b(japanese|japan|jap|jpn|jp|nihongo|from\s*japan|ships?\s*from\s*japan|japan\s*(?:ver(?:sion)?|print|copy|edition)|jp(?:n)?\s*(?:ver(?:sion)?|print|copy|edition)|eevee\s*heroes|moonbreon|terastal\s*festival|sv8a|s6a|s8b|s12a|sv2a)\b|ワンピース|ワンピ(?:ース)?カード?|【|\djp\b/i;
const OTHER_LANG_RE =
  /\b(korean|\bkor\b|hangul|chinese|mandarin|cantonese|simplified\s*chinese|traditional\s*chinese|spanish|espa[nñ]ol|french|fran[cç]ais|german|deutsch|italian|italiano|portuguese|portugu[eê]s)\b/i;
const ASIAN_ENGLISH_RE =
  /\basian\s*(english|eng)\b|\bae\s*(ver(?:sion)?|print|eng(?:lish)?)\b|\benglish\s*asian\b/i;
const EN_SIGNAL_RE = /\b(english|\beng\b|\busa\b|north\s*american)\b/i;
const NON_ENGLISH_SELLER_COUNTRIES = new Set(['JP', 'KR', 'CN', 'TW', 'HK', 'MO']);

export interface ParseEbayListingOptions {
  itemCountry?: string | null;
}

function normalizeOnePieceNumber(raw: string): string {
  return raw.toUpperCase().replace(/^(OP|EB|ST|PRB)-(?=\d)/, '$1');
}

export interface ParsedSlab {
  grade: ParsedGrade | null;
  slabbed: boolean;
  issue: GradeIssue | null;
}

export function parseSlab(title: string): ParsedSlab {
  const found: ParsedGrade[] = [];
  let qualifier = false;
  for (const match of title.matchAll(SLAB_RE)) {
    const grader = GRADERS[match[1].toLowerCase()];
    const grade = gradeText(grader, match[3], `${match[2] || ''} ${match[4] || ''}`);
    if (!found.some((g) => g.grader === grader && g.grade === grade)) found.push({ grader, grade });
    const rest = title.slice((match.index ?? 0) + match[0].length);
    if (grader === 'psa' && PSA_QUALIFIER_RE.test(rest)) qualifier = true;
  }
  if (found.length === 0 && BLACK_LABEL_RE.test(title)) {
    found.push({ grader: 'bgs', grade: '10 black' });
  }

  const namesGrader = MAJOR_GRADER_RE.test(title);
  if (GRADE_HYPE_RE.test(title) && (found.length > 0 || namesGrader)) {
    return { grade: null, slabbed: false, issue: 'hype' };
  }
  if (found.length === 0) {
    if (!namesGrader) return { grade: null, slabbed: false, issue: null };
    return {
      grade: null,
      slabbed: true,
      issue: AUTHENTIC_RE.test(title) ? 'authentic_only' : 'unknown_grade',
    };
  }
  if (found.length > 1) return { grade: found[0], slabbed: true, issue: 'multiple_grades' };
  return { grade: found[0], slabbed: true, issue: qualifier ? 'qualifier' : null };
}

function parsePokemonNumber(
  title: string,
  grade: ParsedGrade | null
): { raw: string; collector: string } | null {
  for (const fraction of title.matchAll(FRACTION_NUMBER_GLOBAL_RE)) {
    // "BGS 9.5/10" is a grade with subgrades, not card 5 of 10.
    const before = title.slice(Math.max(0, (fraction.index ?? 0) - 2), fraction.index ?? 0);
    if (/\d\.$/.test(before)) continue;
    const raw = `${fraction[1]}/${fraction[2]}`;
    return { raw, collector: normalizeCardNumber(fraction[1]) };
  }
  const hashed = title.match(HASH_NUMBER_RE);
  if (hashed) {
    return { raw: hashed[1], collector: normalizeCardNumber(hashed[1]) };
  }
  const prefixed = title.match(PREFIXED_NUMBER_RE);
  if (prefixed) {
    const raw = prefixed[1].replace(/\s+/g, '');
    return { raw, collector: normalizeCardNumber(raw) };
  }
  const skip = new Set<string>();
  if (grade) skip.add(normalizeCardNumber(grade.grade.split(' ')[0]));
  const standalone: Array<{ raw: string; collector: string }> = [];
  for (const match of title.matchAll(/\b(\d{3,4})\b/g)) {
    const collector = normalizeCardNumber(match[1]);
    if (!collector || skip.has(collector)) continue;
    // A print year is not a collector number.
    if (/^(19[89]\d|20[0-3]\d)$/.test(match[1])) continue;
    standalone.push({ raw: match[1], collector });
  }
  // "Pokemon 151 Charizard ex 199": 151 is the set, 199 the card.
  return standalone.find((n) => n.raw !== '151') ?? standalone[0] ?? null;
}

function parseLanguage(
  title: string,
  description?: string | null,
  itemCountry?: string | null
): ParsedListingLanguage {
  const hay = `${title} ${description || ''}`;
  const nonLatin = queryContainsNonEnglishScript(hay);
  const asianEnglish = ASIAN_ENGLISH_RE.test(hay);
  const jp = JP_SIGNAL_RE.test(hay) || nonLatin;
  const other = OTHER_LANG_RE.test(hay) || asianEnglish;
  const en = EN_SIGNAL_RE.test(hay);
  if ((jp || other) && !en) return asianEnglish || (other && !jp) ? 'other' : 'ja';
  if (en && !jp && !other) return 'en';
  if ((jp || other) && en) return asianEnglish || (other && !jp) ? 'other' : 'ja';
  const country = (itemCountry || '').trim().toUpperCase();
  if (NON_ENGLISH_SELLER_COUNTRIES.has(country)) {
    return country === 'JP' ? 'ja' : 'other';
  }
  return 'unknown';
}

export function listingIsNonEnglish(
  title: string,
  description?: string | null,
  options?: ParseEbayListingOptions
): boolean {
  const lang = parseLanguage(title, description, options?.itemCountry);
  return lang === 'ja' || lang === 'other';
}

export function detectListingRiskFlags(title: string, description?: string | null): DealRiskFlag[] {
  const hay = `${title} ${description || ''}`;
  const flags: DealRiskFlag[] = [];
  const seen = new Set<DealRiskFlag>();
  for (const { re, flag } of RISK_PATTERNS) {
    if (re.test(hay) && !seen.has(flag)) {
      seen.add(flag);
      flags.push(flag);
    }
  }
  return flags;
}

export function parseEbayListingTitle(
  title: string,
  description?: string | null,
  options?: ParseEbayListingOptions
): ParsedEbayListing {
  const haystack = `${title} ${description || ''}`.trim();
  const slab = parseSlab(title);
  const grade = slab.grade;
  const onePieceMatch = title.match(ONE_PIECE_NUMBER_RE);
  const onePieceNumber = onePieceMatch ? normalizeOnePieceNumber(onePieceMatch[1]) : null;
  const pokemonNumber = onePieceNumber ? null : parsePokemonNumber(title, grade);

  return {
    cardNumber: pokemonNumber?.raw ?? onePieceNumber,
    collectorNumber: pokemonNumber?.collector ?? null,
    onePieceNumber,
    language: parseLanguage(title, description, options?.itemCountry),
    grade,
    isGraded: slab.slabbed,
    gradeIssue: slab.issue,
    finishFamily: detectPcFinishFamily(title, ''),
    riskFlags: detectListingRiskFlags(title, description),
    haystack,
  };
}

export function formatGradeLabel(grade: ParsedGrade | null, isGraded: boolean): string {
  if (!isGraded || !grade) return 'Raw';
  const company = grade.grader.toUpperCase();
  const g = grade.grade
    .split(' ')
    .map((part) => (part === 'pristine' ? 'Pristine' : part === 'black' ? 'Black' : part))
    .join(' ');
  return `${company} ${g}`;
}
