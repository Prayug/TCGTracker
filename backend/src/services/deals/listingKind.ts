/**
 * Is this eBay listing one real, standard-size trading card?
 *
 * A deal is a price for a single authentic card. Proxies and customs, lots and
 * multi-quantity listings, sealed product and accessories are other things that
 * happen to share a card's name and number, so they are excluded before a
 * price is ever compared. The title decides exclusions; the same words in a
 * description only raise a flag for review, because sellers paste boilerplate
 * such as "no proxies, all cards authentic" under real cards.
 */

export type ListingExclusion = 'proxy_custom' | 'lot' | 'sealed' | 'accessory';

export interface ListingKindResult {
  /** Null when the title reads as one standard card. */
  exclusion: ListingExclusion | null;
  /** The words that decided it, for the review screen and the benchmark. */
  evidence: string | null;
  /** Copies the price covers: one for a single, the stated count for a multiple, null when an excluded title states none. */
  quantity: number | null;
  /** Exclusion words that appear only in the description. */
  descriptionFlags: ListingExclusion[];
}

interface Rule {
  kind: ListingExclusion;
  re: RegExp;
}

const PACKING_ITEM =
  '(?:an?\\s+|the\\s+|new\\s+|free\\s+|penny\\s+|soft\\s+|hard\\s+|semi[\\s-]?rigid\\s+)*(?:sleeves?|top\\s*loaders?|card\\s*savers?|magnetic(?:\\s+(?:case|holder))?|one[\\s-]?touch|holder|case|team\\s*bag)';

/** "in a toploader", "ships in sleeve and top loader": packing notes on a single, not the item. */
const PACKING_NOTE_RE = new RegExp(
  `(?:\\b(?:in|with|inside|includes?|including|comes?\\s+(?:in|with)|ship(?:s|ped|ping)?\\s+(?:in|with)|sent\\s+in|protected\\s+(?:in|by)|plus)\\s+|w\\/\\s*|\\+\\s*)${PACKING_ITEM}(?:\\s*(?:and|&|\\+|,|\\/)\\s*${PACKING_ITEM})*\\b`,
  'gi'
);

const PROXY_RULES: Rule[] = [
  {
    kind: 'proxy_custom',
    re: /\b(?:prox(?:y|ies)|orica|custom(?:[\s-]?made)?|fan[\s-]?(?:made|art)|hand[\s-]?(?:made|painted|drawn)|(?<!authentic\s)altered(?:\s+art)?|counterfeit|fake|replica|reproduction|repro|bootleg|unofficial|novelty|not\s+(?:real|official|authentic|genuine|original)|gold[\s-]?plated|display\s+(?:piece|only)|extended\s+art|ai[\s-]?(?:art|generated)|3d\s+(?:card|shadow\s*box)|shadow\s*box|lenticular)\b/i,
  },
];

const LOT_RULES: Rule[] = [
  {
    kind: 'lot',
    re: /\b(?:lots?|bundle|bulk|playset|play\s+set|job\s+lot|complete\s+(?:set|master)|master\s+set|full\s+set|base\s+set\s+of\s+\d+|set\s+of\s+\d+|pair\s+of|both\s+cards|all\s+\d+\s+cards|(?:[2-9]|[1-9]\d)\s+cards|card\s+collection|binder\s+collection|you\s+(?:pick|choose)|u\s+pick|choose\s+(?:your|a)\b|pick\s+(?:your|a)\s+(?:card|one)|your\s+choice|multi[\s-]?listing|select\s+(?:your|a)\s+card|random|mystery|grab\s+bag|repack|assorted|various)\b/i,
  },
];

/** Product words that always mean sealed product. */
const SEALED_STRONG_RULES: Rule[] = [
  {
    kind: 'sealed',
    re: /\b(?:booster\s*(?:box|pack|packs|bundle|case|display)|sealed\s+(?:box|case|product|booster|pack|packs)|factory\s+sealed|elite\s+trainer(?:\s+box)?|etb|blister(?:\s+pack)?|collection\s+box|premium\s+collection|ultra\s+premium\s+collection|upc|display\s+box|case\s+of\s+\d+|sleeved\s+booster|unopened|box\s+break|pack\s+break|break\s+(?:spot|slot)|rip\s*(?:and|&|n)\s*ship|live\s+rip|poke\s*ball\s+tin|mini\s+tins?|booster\s+art\s+bundle|build\s*(?:and|&)\s*battle)\b/i,
  },
];

/**
 * Words that name sealed product but also name where a single came from
 * ("Starter Deck 01", a tin promo). They only exclude a listing whose title has
 * no collector number.
 */
const SEALED_WEAK_RULES: Rule[] = [
  {
    kind: 'sealed',
    re: /\b(?:starter\s+deck|theme\s+deck|structure\s+deck|battle\s+deck|ultra\s+deck|tins?|sealed|booster|box\s+set|gift\s+set|trainer\s+kit)\b/i,
  },
];

/** What is left of a product once the card or the cards are gone. Checked before sealed words. */
const HUSK_RULES: Rule[] = [
  {
    kind: 'accessory',
    re: /\b(?:empty(?:\s+\w+){0,2}\s+(?:box|pack|packs|tin|case|wrapper|wrappers|etb)|empty|(?:box|case|slab|label|holder|wrapper|tin)\s+only|no\s+cards?(?:\s+included)?|wrappers?)\b/i,
  },
];

const ACCESSORY_RULES: Rule[] = [
  {
    kind: 'accessory',
    re: /\b(?:sleeves?|play\s*mats?|deck\s*box(?:es)?|binders?|portfolio|top\s*loaders?|card\s*savers?|magnetic\s+(?:case|holder)s?|one[\s-]?touch|display\s+(?:case|stand|frame)|card\s+stand|acrylic|framed|coins?|dice|damage\s+counters?|pin|pins|badge|figure|figurine|plush|stickers?|(?<!wanted\s)poster|key\s*chain|t-?shirt|hoodie|mug|wallet|phone\s+case|dividers?|storage\s+box|code\s+cards?|online\s+code|ptcg[ol]|tcg\s+live|digital(?:\s+card)?|jumbo|oversized?|giant\s+card|uncut\s+sheet|booklet|rule\s*book|guide\s*book|art\s*book|magazine)\b/i,
  },
];

const X_QUANTITY_RES = [
  /(?:^|[\s([,])(\d{1,2})\s?x(?=[\s)\],]|$)/i,
  /(?:^|[\s([,])x\s?(\d{1,2})(?=[\s)\],]|$)/i,
  /\b(?:qty|quantity)[\s:.]*(\d{1,3})\b/i,
  /\b(\d{1,2})\s+cop(?:y|ies)\b/i,
];

/** "Mega Charizard X ex" and "Mewtwo X" are card names, not quantities. */
const NAME_X_RE = /\b(?:mega|m)\s+\w+\s+x\b|\b(?:charizard|mewtwo)\s+x\b/i;

function statedQuantity(title: string): number | null {
  for (const re of X_QUANTITY_RES) {
    const match = title.match(re);
    if (!match) continue;
    const n = Number(match[1]);
    if (!Number.isFinite(n) || n < 2) continue;
    if (/x/i.test(match[0]) && NAME_X_RE.test(title)) continue;
    return n;
  }
  return null;
}

function firstHit(
  text: string,
  rules: Rule[]
): { kind: ListingExclusion; evidence: string } | null {
  for (const rule of rules) {
    const match = text.match(rule.re);
    if (match) return { kind: rule.kind, evidence: match[0].trim().toLowerCase() };
  }
  return null;
}

const COLLECTOR_NUMBER_RE =
  /\b(?:OP|EB|ST|PRB)-?\d{1,2}-\d{3}\b|\b[a-z]{0,4}\d{1,4}\s*\/\s*[a-z]{0,3}\d{2,4}\b|#\s*[a-z]{0,4}\d{1,4}\b/i;

export function classifyListingKind(title: string, description?: string | null): ListingKindResult {
  const cleaned = title.replace(PACKING_NOTE_RE, ' ');
  const hasNumber = COLLECTOR_NUMBER_RE.test(title);
  const quantity = statedQuantity(cleaned);

  const hit =
    firstHit(cleaned, PROXY_RULES) ??
    firstHit(cleaned, HUSK_RULES) ??
    firstHit(cleaned, SEALED_STRONG_RULES) ??
    firstHit(cleaned, ACCESSORY_RULES) ??
    firstHit(cleaned, LOT_RULES) ??
    (hasNumber ? null : firstHit(cleaned, SEALED_WEAK_RULES));

  const descriptionFlags: ListingExclusion[] = [];
  if (description) {
    const body = description.replace(PACKING_NOTE_RE, ' ');
    for (const rules of [PROXY_RULES, SEALED_STRONG_RULES, LOT_RULES]) {
      const found = firstHit(body, rules);
      if (found && !descriptionFlags.includes(found.kind)) descriptionFlags.push(found.kind);
    }
  }

  if (hit) {
    return { exclusion: hit.kind, evidence: hit.evidence, quantity, descriptionFlags };
  }
  if (quantity != null) {
    return { exclusion: 'lot', evidence: `quantity ${quantity}`, quantity, descriptionFlags };
  }
  return { exclusion: null, evidence: null, quantity: 1, descriptionFlags };
}
