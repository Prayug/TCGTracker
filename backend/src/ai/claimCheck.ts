/**
 * Checks one claim against the evidence it cites.
 *
 * The checker reads the sentence the way a sceptical editor would: every
 * amount, percentage, date, count, multiple, id and variant has to be found in
 * a cited fact at no more precision than the fact has; a direction has to
 * agree with the cited numbers; talk about the future needs a forecast;
 * causal wording needs evidence that code marked as a basis or a proved
 * driver. Anything that fails is withheld. It errs towards withholding.
 */
import { factDirection, roundTo } from './facts';
import type {
  Claim,
  Direction,
  EvidenceItem,
  EvidenceTag,
  Fact,
  SubjectRef,
  WithheldCode,
} from './types';
import { hasHiddenCharacters, hasUnsafeOutput, sharesWordRun } from './untrusted';

/** The form of a claim that is checked and, if accepted, displayed. */
export function normalizeClaimText(text: string): string {
  return text.normalize('NFKC').trim();
}

export interface ClaimCheckContext {
  subject: SubjectRef;
  evidence: ReadonlyMap<string, EvidenceItem>;
  /** Evidence tags that permit causal wording. */
  causalTags: readonly EvidenceTag[];
  maxClaimLength: number;
  /** Disagreement groups whose members lean opposite ways. See `contestedGroups`. */
  contested?: ReadonlySet<string>;
}

export interface ClaimCheckResult {
  accepted: boolean;
  /** Why the claim was withheld. Empty when accepted. */
  codes: WithheldCode[];
  /** Citations that survived; irrelevant and suspicious ones are dropped. */
  evidence: string[];
  dropped: Array<{ id: string; code: WithheldCode }>;
}

const MONTH_NAMES = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MONTH_PATTERN =
  '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';

function monthIndex(name: string): number {
  const key = name.toLowerCase().replace('.', '').slice(0, 3);
  return MONTH_NAMES.findIndex((month) => month.startsWith(key)) + 1;
}

const pad = (n: number) => String(n).padStart(2, '0');

type DateToken =
  | { kind: 'full'; iso: string }
  | { kind: 'month_day'; month: number; day: number }
  | { kind: 'month_year'; month: number; year: number };

interface NumberToken {
  kind: 'money' | 'percent' | 'ratio' | 'plain';
  /** Absolute value as written. */
  value: number;
  decimals: number;
  sign: '+' | '-' | null;
  /** Money only: 1, 1_000 or 1_000_000 for "k"/"m" shorthand. */
  scale: number;
}

type Verdict = 'ok' | 'false_precision' | 'wrong_sign' | 'no';

const blank = (text: string, start: number, length: number): string =>
  text.slice(0, start) + ' '.repeat(length) + text.slice(start + length);

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replaces every occurrence of the given phrases with spaces, longest first. */
function maskPhrases(text: string, phrases: string[]): string {
  let out = text;
  const ordered = [...new Set(phrases.map((p) => p.trim()).filter((p) => p.length >= 2))].sort(
    (a, b) => b.length - a.length
  );
  for (const phrase of ordered) {
    const pattern = new RegExp(
      `(?<![\\p{L}\\p{N}])${escapeRegExp(phrase)}(?![\\p{L}\\p{N}])`,
      'giu'
    );
    out = out.replace(pattern, (match) => ' '.repeat(match.length));
  }
  return out;
}

function parseNumber(raw: string): { value: number; decimals: number } {
  const cleaned = raw.replace(/,/g, '');
  const dot = cleaned.indexOf('.');
  return { value: Number(cleaned), decimals: dot === -1 ? 0 : cleaned.length - dot - 1 };
}

const signOf = (raw: string | undefined): '+' | '-' | null =>
  raw === '+' ? '+' : raw && raw.length > 0 ? '-' : null;

function extractDates(text: string): { tokens: DateToken[]; rest: string } {
  const tokens: DateToken[] = [];
  let rest = text;
  const take = (pattern: RegExp, build: (m: RegExpExecArray) => DateToken | null) => {
    let match: RegExpExecArray | null;
    pattern.lastIndex = 0;
    while ((match = pattern.exec(rest)) !== null) {
      const token = build(match);
      if (token) {
        tokens.push(token);
        rest = blank(rest, match.index, match[0].length);
      }
    }
  };

  take(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m) => ({ kind: 'full', iso: `${m[1]}-${m[2]}-${m[3]}` }));
  take(
    new RegExp(`\\b${MONTH_PATTERN}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'),
    (m) => ({
      kind: 'full',
      iso: `${m[3]}-${pad(monthIndex(m[1]))}-${pad(Number(m[2]))}`,
    })
  );
  take(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_PATTERN}\\s+(\\d{4})\\b`, 'gi'),
    (m) => ({
      kind: 'full',
      iso: `${m[3]}-${pad(monthIndex(m[2]))}-${pad(Number(m[1]))}`,
    })
  );
  take(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g, (m) => ({
    kind: 'full',
    iso: `${m[3]}-${pad(Number(m[1]))}-${pad(Number(m[2]))}`,
  }));
  take(new RegExp(`\\b${MONTH_PATTERN}\\s+(\\d{4})\\b`, 'gi'), (m) => ({
    kind: 'month_year',
    month: monthIndex(m[1]),
    year: Number(m[2]),
  }));
  take(new RegExp(`\\b${MONTH_PATTERN}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'gi'), (m) => {
    // "May 5" is a date; the modal "may" followed by a number is not written that way.
    return { kind: 'month_day', month: monthIndex(m[1]), day: Number(m[2]) };
  });
  return { tokens, rest };
}

// A sign counts only at the start of a figure, so the dash in "$10-$12" is not a minus.
const SIGN = '(?:(?<![A-Za-z0-9])([-+\\u2212\\u2013]))?';
const NUM = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)';

const SCALES: Record<string, number> = {
  k: 1_000,
  thousand: 1_000,
  grand: 1_000,
  m: 1_000_000,
  mil: 1_000_000,
  million: 1_000_000,
};

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const COUNTED_UNITS =
  'days?|weeks?|months?|years?|sales?|listings?|sources?|copies|copy|cards?|times|items?|stories|story|posts?|reports?|signals?|sellers?|outlets?';

const RATIO_WORDS: Array<{ pattern: RegExp; value: number }> = [
  { pattern: /\b(doubl\w+|twice|two-?fold)\b/gi, value: 2 },
  { pattern: /\b(tripl\w+|thrice|three-?fold)\b/gi, value: 3 },
  { pattern: /\b(quadrupl\w+|four-?fold)\b/gi, value: 4 },
  { pattern: /\b(halv\w+|half)\b/gi, value: 0.5 },
];

const SPELLED_NUMBER =
  '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|dozen)';
/**
 * An amount, a percentage or an "N in M" written in words. Figures are copied
 * from the evidence in digits, so a spelled-out one never matches a fact.
 */
const SPELLED_FIGURE = new RegExp(
  `\\b${SPELLED_NUMBER}(?:[\\s-]+(?:and[\\s-]+)?${SPELLED_NUMBER})*\\s+(?:dollars?|bucks|cents?|usd|grand|percent(?:age)?|pct|points?)\\b|\\b${SPELLED_NUMBER}\\s+(?:in|out\\s+of)\\s+${SPELLED_NUMBER}\\b`,
  'i'
);
/** Decimal digits outside ASCII (after NFKC) are not read by the number checks. */
const NON_ASCII_DIGIT = /(?![0-9])\p{Nd}/u;

function extractNumbers(text: string): NumberToken[] {
  const tokens: NumberToken[] = [];
  let rest = text;
  const take = (pattern: RegExp, build: (m: RegExpExecArray) => NumberToken) => {
    let match: RegExpExecArray | null;
    pattern.lastIndex = 0;
    while ((match = pattern.exec(rest)) !== null) {
      tokens.push(build(match));
      rest = blank(rest, match.index, match[0].length);
    }
  };

  take(
    new RegExp(
      `${SIGN}\\$\\s?${NUM}\\s?(k|m|mil|thousand|million|grand)?(?![\\p{L}\\p{N}])`,
      'giu'
    ),
    (m) => ({
      kind: 'money',
      ...parseNumber(m[2]),
      sign: signOf(m[1]),
      scale: m[3] ? SCALES[m[3].toLowerCase()] : 1,
    })
  );
  take(
    new RegExp(`${SIGN}${NUM}\\s?(k|thousand|million)?\\s?(?:dollars|bucks|usd)\\b`, 'gi'),
    (m) => ({
      kind: 'money',
      ...parseNumber(m[2]),
      sign: signOf(m[1]),
      scale: m[3] ? SCALES[m[3].toLowerCase()] : 1,
    })
  );
  take(new RegExp(`${SIGN}${NUM}\\s?cents\\b`, 'gi'), (m) => {
    const parsed = parseNumber(m[2]);
    return { kind: 'money', value: parsed.value / 100, decimals: 2, sign: signOf(m[1]), scale: 1 };
  });
  take(
    new RegExp(`${SIGN}${NUM}\\s?(?:%|percent(?:age)?(?:\\s+points?)?\\b|pct\\b|pp\\b)`, 'gi'),
    (m) => ({ kind: 'percent', ...parseNumber(m[2]), sign: signOf(m[1]), scale: 1 })
  );
  take(new RegExp(`${NUM}\\s?[x\\u00d7](?![\\p{L}\\p{N}])`, 'giu'), (m) => ({
    kind: 'ratio',
    ...parseNumber(m[1]),
    sign: null,
    scale: 1,
  }));
  for (const { pattern, value } of RATIO_WORDS) {
    take(pattern, () => ({
      kind: 'ratio',
      value,
      decimals: value === 0.5 ? 1 : 0,
      sign: null,
      scale: 1,
    }));
  }
  take(new RegExp(NUM, 'g'), (m) => ({
    kind: 'plain',
    ...parseNumber(m[1]),
    sign: null,
    scale: 1,
  }));
  take(
    new RegExp(`\\b(${Object.keys(NUMBER_WORDS).join('|')})\\s+(?:${COUNTED_UNITS})\\b`, 'gi'),
    (m) => ({
      kind: 'plain',
      value: NUMBER_WORDS[m[1].toLowerCase()],
      decimals: 0,
      sign: null,
      scale: 1,
    })
  );
  return tokens;
}

function signAgrees(sign: '+' | '-' | null, actual: number): boolean {
  if (sign === '+') return actual > 0;
  if (sign === '-') return actual < 0;
  return true;
}

function matchNumber(token: NumberToken, fact: Fact): Verdict {
  if (token.kind === 'money') {
    if (fact.kind !== 'money') return 'no';
    const absCents = Math.abs(fact.cents);
    let matches: boolean;
    if (token.scale > 1) {
      matches =
        token.value > 0 && roundTo(absCents / 100 / token.scale, token.decimals) === token.value;
    } else if (token.decimals > 2) {
      return Math.round(roundTo(token.value, 2) * 100) === absCents ? 'false_precision' : 'no';
    } else if (token.decimals === 0) {
      // A whole-dollar figure is a rounding of the fact, but never rounds something to nothing.
      matches = roundTo(absCents / 100, 0) === token.value && (token.value > 0 || absCents === 0);
    } else {
      matches = Math.round(token.value * 100) === absCents;
    }
    if (!matches) return 'no';
    return signAgrees(token.sign, fact.cents) ? 'ok' : 'wrong_sign';
  }

  if (token.kind === 'percent') {
    if (fact.kind !== 'percent' && fact.kind !== 'probability') return 'no';
    const abs = Math.abs(fact.value);
    if (token.decimals > fact.decimals) {
      return roundTo(token.value, fact.decimals) === abs ? 'false_precision' : 'no';
    }
    if (roundTo(abs, token.decimals) !== token.value) return 'no';
    if (fact.kind === 'percent' && fact.signed && !signAgrees(token.sign, fact.value)) {
      return 'wrong_sign';
    }
    return 'ok';
  }

  if (token.kind === 'ratio') {
    if (fact.kind !== 'ratio') return 'no';
    if (token.decimals > fact.decimals) {
      return roundTo(token.value, fact.decimals) === fact.value ? 'false_precision' : 'no';
    }
    return roundTo(fact.value, token.decimals) === token.value ? 'ok' : 'no';
  }

  switch (fact.kind) {
    case 'count':
      return fact.value === token.value ? 'ok' : 'no';
    case 'score':
      return fact.value === token.value || fact.outOf === token.value ? 'ok' : 'no';
    case 'probability':
      // "62 in 100" restates a probability without the percent sign.
      return token.decimals <= fact.decimals &&
        (roundTo(fact.value, token.decimals) === token.value || token.value === 100)
        ? 'ok'
        : 'no';
    case 'date':
      return token.decimals === 0 && Number(fact.iso.slice(0, 4)) === token.value ? 'ok' : 'no';
    default:
      return 'no';
  }
}

function matchDate(token: DateToken, fact: Fact): boolean {
  if (fact.kind !== 'date') return false;
  const [year, month, day] = fact.iso.split('-').map(Number);
  if (token.kind === 'full') return token.iso === fact.iso;
  if (token.kind === 'month_day') return token.month === month && token.day === day;
  return token.month === month && token.year === year;
}

const VARIANT_TERMS: Array<{ term: string; pattern: RegExp }> = [
  { term: 'reverse holo', pattern: /\breverse[\s-]?holo(?:foil)?\b/gi },
  { term: 'non-holo', pattern: /\bnon[\s-]?holo(?:foil)?\b/gi },
  { term: 'holo', pattern: /(?<!reverse[\s-]?)(?<!non[\s-]?)\bholo(?:foil|graphic)?\b/gi },
  { term: '1st edition', pattern: /\b(?:1st|first)[\s-]ed(?:ition)?\b/gi },
  { term: 'unlimited', pattern: /\bunlimited\b/gi },
  { term: 'shadowless', pattern: /\bshadowless\b/gi },
  { term: 'graded', pattern: /\b(?:graded|slab(?:s|bed)?)\b/gi },
  { term: 'raw', pattern: /\b(?:raw|ungraded)\b/gi },
  { term: 'sealed', pattern: /\bsealed\b/gi },
  { term: 'japanese', pattern: /\bjapanese\b/gi },
  { term: 'english', pattern: /\benglish\b/gi },
  { term: 'korean', pattern: /\bkorean\b/gi },
  { term: 'chinese', pattern: /\bchinese\b/gi },
  // Modern Pokemon and One Piece prints of the same card that price differently.
  { term: 'special illustration', pattern: /\bspecial[\s-]+illustration(?:\s+rare)?\b/gi },
  { term: 'illustration rare', pattern: /\billustration\s+rare\b/gi },
  { term: 'alternate art', pattern: /\b(?:alternate|alt)[\s.-]*art\b/gi },
  { term: 'full art', pattern: /\bfull[\s-]?art\b/gi },
  { term: 'parallel', pattern: /\bparallel\b/gi },
  { term: 'manga', pattern: /\bmanga\b/gi },
  { term: 'secret', pattern: /\bsecret\b/gi },
  { term: 'gold', pattern: /\bgold\b/gi },
  { term: 'rainbow', pattern: /\brainbow\b/gi },
  { term: 'shiny', pattern: /\bshiny\b/gi },
  { term: 'promo', pattern: /\bpromo(?:s|tional)?\b/gi },
  { term: 'stamped', pattern: /\bstamp(?:ed|s)?\b/gi },
  { term: 'master ball', pattern: /\bmaster[\s-]?ball\b/gi },
  { term: 'poke ball', pattern: /\bpok[eé][\s-]?ball\b/gi },
];
const GRADE_PATTERN = /\b(psa|bgs|cgc|sgc|tag|ace|beckett)\s?(\d{1,2}(?:\.5)?)\b/gi;

/** Variant vocabulary in a text, as canonical terms ("psa 10", "reverse holo"). */
export function variantTerms(text: string): { terms: Set<string>; masked: string } {
  const terms = new Set<string>();
  let masked = text;
  masked = masked.replace(GRADE_PATTERN, (match, grader: string, grade: string) => {
    terms.add(`${grader.toLowerCase() === 'beckett' ? 'bgs' : grader.toLowerCase()} ${grade}`);
    return ' '.repeat(match.length);
  });
  for (const { term, pattern } of VARIANT_TERMS) {
    masked = masked.replace(pattern, (match) => {
      terms.add(term);
      return ' '.repeat(match.length);
    });
  }
  return { terms, masked };
}

/** Card-id shaped tokens: `sv3pt5-199`, `OP01-001`, `swsh7-215`, `199/165`. */
const ID_LIKE = /\b[a-z]{1,8}\d+[a-z0-9.]*-[a-z]{0,4}\d+[a-z]?\b|\b\d{1,3}\/\d{1,3}\b/gi;

const UP_WORDS =
  /\b(rise|rises|rising|rose|risen|climb\w*|gain\w*|increas\w+|jump\w*|surg\w+|spik\w+|rally|rallies|rallied|rallying|appreciat\w+|grow|grows|growing|grew|growth|rebound\w*|recover\w*|uptrend|upward\w*|bullish|soar\w*|up)\b/i;
const DOWN_WORDS =
  /\b(fall|falls|falling|fell|fallen|drop\w*|declin\w+|decreas\w+|slid\w*|slip\w*|dip|dips|dipped|dipping|crash\w*|tumbl\w+|lose|loses|losing|loss|losses|depreciat\w+|cooling|cooled|cools|soften\w*|downtrend|downward\w*|bearish|sell-?off|plung\w+|sink\w*|sank|slump\w*|down)\b/i;
/** Idioms where "up"/"down" say nothing about a price. */
const DIRECTION_IDIOMS =
  /\b(up to|up for|up front|up-to-date|dr(?:y|ies|ied|ying) up|pick(?:s|ed|ing)? up|open(?:s|ed|ing)? up|end(?:s|ed|ing)? up|show(?:s|ed|ing)? up|ma(?:de|kes?|king) up|set(?:s|ting)? up|sum(?:s|med)? up|sign(?:s|ed)? up|line(?:s|d)? up|catch(?:es|ing)? up|caught up|keep(?:s|ing)? up|look(?:s|ed|ing)? up|follow(?:s|ed|ing)?[- ]up|write-?up|down the (?:road|line)|br(?:eak|eaks|oke|eaking) down|settl(?:e|es|ed|ing) down|narrow(?:s|ed|ing)? down|hands down|drop rate|pull rate)\b/gi;

const COMPARISON_WORDS =
  /\b(?:more|less|higher|lower|cheaper|pricier|greater|smaller|bigger|better|worse|faster|slower)\s+than\b|\bcompared\s+(?:to|with)\b|\bversus\b|\bvs\.?(?=\s)|\b(?:out|under)perform\w*|\b(?:above|below|over|under)\s+(?:its|the|their)\s+(?:\w+\s+)?(?:average|median|norm|usual|typical|fair value)\b|\b(?:record|all-time)\s+(?:high|low)\b|\b(?:highest|lowest|cheapest|priciest)\b/i;

const PROBABILITY_WORDS =
  /\b(chances?|odds|probabilit(?:y|ies)|likelihood|likely|unlikely|probably)\b/i;
const PREDICTION_WORDS =
  /\b(will|won't|going to|gonna|(?:is|are|looks?) set to|bound to|poised to|should (?:rise|fall|climb|drop|increase|decrease|grow|gain|recover|rebound|hold|keep|continue)|expect(?:s|ed|ing|ation|ations)?|forecast(?:s|ed|ing)?|predict(?:s|ed|ing|ion|ions)?|project(?:s|ed|ion|ions)?|outlook|estimate(?:s|d)?)\b/i;
const CERTAINTY_WORDS =
  /\b(guarantee\w*|certain(?:ly|ty)?|definite(?:ly)?|sure (?:thing|bet|fire)|can(?:no|')?t (?:lose|miss|go wrong|fail)|risk[- ]free|no[- ]brainer|without (?:a )?doubt|undoubtedly|inevitabl[ey]|always (?:rises|goes up|recovers|wins)|never (?:falls|drops|loses)|safe bet|easy money)\b/i;
/** Pressure to act now is a promise about the future in disguise. */
const URGENCY_WORDS =
  /\b(before it'?s too late|act (?:now|fast|quickly)|buy (?:it )?(?:now|today|immediately)|don'?t miss(?: out)?|last chance|once in a lifetime|while (?:you|it) (?:still )?can|hurry)\b/i;
/** "Analysts say": opinions the evidence never recorded. */
const ATTRIBUTION_WORDS =
  /\b(?:analysts?|experts?|insiders?|traders?|dealers?|investors?|collectors|the community|fans|people|many|most|everyone|sources?)\s+(?:say|says|said|believe|believes|think|thinks|expect|expects|agree|agrees|report|reports|predict|predicts|claim|claims|feel|feels)\b/i;
const CAUSAL_WORDS =
  /\b(because|due to|caused?(?: by)?|causing|drove|driven by|drives|driving|thanks to|owing to|led to|leads to|leading to|as a result|result(?:s|ed|ing)? (?:of|from|in)|explain(?:s|ed)|which is why|that(?:'s| is) why|on the back of|fuel(?:l)?ed by|sparked by|triggered by|prompted by|behind the (?:move|jump|drop|rise|fall|spike|dip)|reason(?:s)? (?:for|behind)|attributable to|attributed to|pushed (?:the )?(?:price )?(?:up|down)|sent (?:the )?(?:price )?(?:up|down)|mov(?:ed|es|ing) the price|lifted|boosted|buoyed|propelled|dragged|weighed on|hurt|spurred|responsible for|credited|blamed|impact(?:s|ed|ing)?|affect(?:s|ed|ing)?|influenc\w+|contribut\w+ to|in response to|react(?:s|ed|ing|ion) to)\b/i;
/**
 * The app's own way of saying something is NOT a cause. These exact phrases
 * are set aside before causal wording is looked for; any other negation is
 * still read as a causal claim.
 */
const NON_CAUSAL_PHRASES =
  /\bnot shown to have moved the price\b|\bnot (?:a )?known causes?\b|\bnot shown to be (?:a )?causes?\b/gi;
const RELATIVE_TIME =
  /\b(yesterday|today|tomorrow|tonight|(?:last|next|this|past|previous|coming) (?:week|month|year|quarter|weekend)|(?:days?|weeks?|months?|years?) ago)\b/i;

function directionsOf(item: EvidenceItem): Set<Direction> {
  const found = new Set<Direction>();
  for (const fact of item.facts) {
    const direction = factDirection(fact);
    if (direction) found.add(direction);
  }
  if (item.stance === 'positive') found.add('up');
  if (item.stance === 'negative') found.add('down');
  if (item.stance === 'mixed') {
    found.add('up');
    found.add('down');
  }
  return found;
}

/** Groups in which trusted-enough items point in opposite directions. */
export function contestedGroups(evidence: Iterable<EvidenceItem>): Set<string> {
  const leans = new Map<string, Set<string>>();
  for (const item of evidence) {
    if (!item.disagreementGroup || item.suspicious) continue;
    if (item.stance !== 'positive' && item.stance !== 'negative') continue;
    const set = leans.get(item.disagreementGroup) ?? new Set<string>();
    set.add(item.stance);
    leans.set(item.disagreementGroup, set);
  }
  return new Set([...leans].filter(([, set]) => set.size > 1).map(([group]) => group));
}

function hasWord(text: string, phrase: string): boolean {
  if (phrase.length < 2) return false;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${escapeRegExp(phrase.toLowerCase())}(?![\\p{L}\\p{N}])`,
    'u'
  ).test(text);
}

function labelValues(item: EvidenceItem): string[] {
  return item.facts
    .filter((fact): fact is Extract<Fact, { kind: 'label' }> => fact.kind === 'label')
    .map((fact) => fact.value);
}

function labelsOf(item: EvidenceItem): string[] {
  return [...(item.entity?.labels ?? []), ...labelValues(item)];
}

function sameEntity(a: SubjectRef['entity'], b: EvidenceItem['entity']): boolean {
  if (!b) return true;
  if (a.id && b.id) return a.id === b.id;
  return a.type === b.type && a.labels[0]?.toLowerCase() === b.labels[0]?.toLowerCase();
}

export function checkClaim(claim: Claim, ctx: ClaimCheckContext): ClaimCheckResult {
  const codes = new Set<WithheldCode>();
  const dropped: Array<{ id: string; code: WithheldCode }> = [];
  // Full-width digits and signs become plain ones, so they are checked like any other.
  const text = normalizeClaimText(claim.text);

  if (text.length === 0 || text.length > ctx.maxClaimLength || /[\r\n]/.test(text)) {
    codes.add('too_long');
  }
  // Hidden characters make the sentence on screen differ from the one checked.
  if (hasUnsafeOutput(text) || hasHiddenCharacters(text)) codes.add('unsafe_content');
  if (NON_ASCII_DIGIT.test(text)) codes.add('unsupported_number');
  for (const item of ctx.evidence.values()) {
    if (item.suspicious && item.untrustedText && sharesWordRun(text, item.untrustedText)) {
      codes.add('copied_untrusted_text');
    }
  }

  const cited: EvidenceItem[] = [];
  for (const id of [...new Set(claim.evidence)]) {
    const item = ctx.evidence.get(id);
    if (!item) {
      codes.add('unknown_evidence_id');
    } else if (item.suspicious) {
      dropped.push({ id, code: 'suspicious_source' });
    } else {
      cited.push(item);
    }
  }
  if (claim.evidence.length === 0) codes.add('no_citation');
  else if (cited.length === 0 && !codes.has('unknown_evidence_id')) codes.add('suspicious_source');

  const allowedLabels = [...ctx.subject.entity.labels, ...cited.flatMap(labelsOf)];
  const allowedIds = new Set(
    [ctx.subject.id, ctx.subject.entity.id, ...cited.map((item) => item.entity?.id)]
      .filter((id): id is string => Boolean(id))
      .map((id) => id.toLowerCase())
  );

  // Variants: every finish, edition, language or grade named must belong to
  // the subject or to a cited item. "PSA 10" in a claim about a raw card is a
  // different product.
  const allowedVariants = variantTerms(allowedLabels.join(' | ')).terms;
  for (const term of variantTerms(text).terms) {
    if (!allowedVariants.has(term)) codes.add('variant_mismatch');
  }

  let working = maskPhrases(text, allowedLabels);
  working = variantTerms(working).masked;
  if (SPELLED_FIGURE.test(working)) codes.add('unsupported_number');

  ID_LIKE.lastIndex = 0;
  for (const match of working.matchAll(ID_LIKE)) {
    if (!allowedIds.has(match[0].toLowerCase())) codes.add('unknown_id');
    working = blank(working, match.index ?? 0, match[0].length);
  }

  const supportedBy = new Set<string>();
  const facts = cited.flatMap((item) => item.facts.map((fact) => ({ item, fact })));

  const dates = extractDates(working);
  for (const token of dates.tokens) {
    const hit = facts.find(({ fact }) => matchDate(token, fact));
    if (hit) supportedBy.add(hit.item.id);
    else codes.add('unsupported_date');
  }

  // Directions of the signed facts the sentence's figures are read from. "Up
  // 3.1%" is checked against the fact that says 3.1%, not against whatever
  // else the cited item holds.
  const figureDirections = new Set<Direction>();
  for (const token of extractNumbers(dates.rest)) {
    let best: Verdict = 'no';
    for (const { item, fact } of facts) {
      const verdict = matchNumber(token, fact);
      if (verdict === 'ok') {
        if (best !== 'ok') supportedBy.add(item.id);
        best = 'ok';
        const direction = factDirection(fact);
        if (direction) figureDirections.add(direction);
        continue;
      }
      if (verdict !== 'no' && best === 'no') best = verdict;
    }
    if (best === 'false_precision') codes.add('false_precision');
    else if (best === 'wrong_sign') codes.add('wrong_sign');
    else if (best === 'no') {
      codes.add(token.kind === 'ratio' ? 'unsupported_comparison' : 'unsupported_number');
    }
  }

  if (RELATIVE_TIME.test(working)) {
    const dated = facts.some(
      ({ fact }) =>
        fact.kind === 'date' ||
        (fact.kind === 'count' && /day|week|month|year/.test(fact.unit ?? ''))
    );
    if (!dated) codes.add('unsupported_date');
  }

  // A comparison between two figures is itself a figure: it needs a computed
  // ratio. Holding a change in the evidence does not make "higher than" true.
  if (COMPARISON_WORDS.test(working)) {
    const computed = facts.some(({ fact }) => fact.kind === 'ratio');
    if (!computed) codes.add('unsupported_comparison');
  }

  const directional = working.replace(DIRECTION_IDIOMS, (match) => ' '.repeat(match.length));
  const saysUp = UP_WORDS.test(directional);
  const saysDown = DOWN_WORDS.test(directional);
  if (saysUp || saysDown) {
    const known = new Set<Direction>(figureDirections);
    if (known.size === 0) {
      for (const item of cited) for (const direction of directionsOf(item)) known.add(direction);
    }
    if (known.size === 0) {
      codes.add('direction_unsupported');
    } else if (
      (saysUp && !saysDown && !known.has('up')) ||
      (saysDown && !saysUp && !known.has('down'))
    ) {
      codes.add('direction_contradiction');
    }
  }

  // Urgency is read on the unmasked sentence: a "Buy" rating must not hide "buy now".
  if (CERTAINTY_WORDS.test(working) || URGENCY_WORDS.test(text)) {
    codes.add('certainty_language');
  }
  // Only an outside item records what someone said; a calculator never does.
  if (
    ATTRIBUTION_WORDS.test(working) &&
    !cited.some((item) => item.source === 'external_signal' || item.source === 'listing')
  ) {
    codes.add('unsupported_attribution');
  }
  if (PROBABILITY_WORDS.test(working) && !facts.some(({ fact }) => fact.kind === 'probability')) {
    codes.add('prediction_unsupported');
  }
  if (PREDICTION_WORDS.test(working) && !cited.some((item) => item.tags.includes('forecast'))) {
    codes.add('prediction_unsupported');
  }

  const causal =
    claim.role === 'driver' ||
    CAUSAL_WORDS.test(working.replace(NON_CAUSAL_PHRASES, (match) => ' '.repeat(match.length)));
  if (causal) {
    const allCausal = cited.every((item) => item.tags.some((tag) => ctx.causalTags.includes(tag)));
    // Sources that contradict each other cannot be presented as the cause.
    const contested = cited.some(
      (item) => item.disagreementGroup && ctx.contested?.has(item.disagreementGroup)
    );
    if (!allCausal || contested) codes.add('causal_unsupported');
  }

  // A citation has to earn its place: the sentence uses one of its values or
  // talks about its subject matter. Citing an unrelated item proves nothing.
  const lower = text.toLowerCase();
  const evidence: string[] = [];
  for (const item of cited) {
    // Naming the subject does not make an item relevant: every sentence does that.
    const names = sameEntity(ctx.subject.entity, item.entity) ? labelValues(item) : labelsOf(item);
    const relevant =
      supportedBy.has(item.id) ||
      item.topics.some((topic) => hasWord(lower, topic)) ||
      names.some((label) => hasWord(lower, label));
    if (relevant) evidence.push(item.id);
    else dropped.push({ id: item.id, code: 'irrelevant_citation' });
  }
  if (cited.length > 0 && evidence.length === 0) codes.add('irrelevant_citation');

  return { accepted: codes.size === 0, codes: [...codes], evidence, dropped };
}
