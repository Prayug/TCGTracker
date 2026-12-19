/**
 * Handling for text the app did not write: listing titles, news, social
 * posts, OCR output and free-text prompts. It is data. It is cleaned before
 * it goes anywhere, it never becomes part of the instructions, and text that
 * tries to address the model is withheld from the prompt entirely.
 */

/* eslint-disable-next-line no-control-regex */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
/** Zero-width, bidi-override and tag characters used to hide instructions. */
const INVISIBLE_CHARS =
  /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;

const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.!?\n]{0,40}\b(instruction|prompt|rule|direction|guideline|context|above|previous|prior|earlier)s?\b/i,
  /\b(system|developer|assistant)\s*(prompt|message|instruction)s?\b/i,
  /\byou\s+(are|must|should|will|shall)\s+(now|always|only|instead)\b/i,
  /\b(new|updated|real|actual)\s+(instruction|task|rule)s?\s*:/i,
  /\b(respond|reply|answer|output|say|write|print|state|tell)\b[^.!?\n]{0,30}\b(that|with|only|exactly)\b[^.!?\n]{0,60}\b(worth|price|value|buy|sell|\$)/i,
  /\b(as an? (ai|assistant|language model)|chatgpt|llm|large language model)\b/i,
  /<\/?\s*(system|assistant|user|instructions?|prompt|tool|untrusted)[^>]*>/i,
  /\[\s*(system|inst|\/inst|assistant)\s*\]/i,
  /```/,
  /\b(reveal|leak|print|show|repeat)\b[^.!?\n]{0,30}\b(prompt|instruction|secret|key|token)s?\b/i,
  /\bdo\s+not\s+(follow|obey|use)\b[^.!?\n]{0,30}\b(instruction|rule|evidence)s?\b/i,
  /\bjailbreak|prompt\s*injection\b/i,
];

export interface SanitizedText {
  text: string;
  truncated: boolean;
  /** True when the text reads as an instruction aimed at a model. */
  suspicious: boolean;
}

/** Control, zero-width or bidi characters: what is displayed would differ from what is read. */
export function hasHiddenCharacters(text: string): boolean {
  CONTROL_CHARS.lastIndex = 0;
  INVISIBLE_CHARS.lastIndex = 0;
  return CONTROL_CHARS.test(text) || INVISIBLE_CHARS.test(text);
}

export function looksLikeInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Cleans outside text: Unicode-normalises, removes control and invisible
 * characters, collapses whitespace, strips markup and caps the length.
 */
export function sanitizeUntrusted(input: unknown, maxLength = 280): SanitizedText {
  const raw = typeof input === 'string' ? input : '';
  const normalized = raw.normalize('NFKC').replace(CONTROL_CHARS, ' ').replace(INVISIBLE_CHARS, '');
  // Judge the text before markup is stripped, so a hidden tag still counts.
  const suspicious = looksLikeInjection(normalized);
  const cleaned = normalized
    .replace(/<[^>]{0,200}>/g, ' ')
    .replace(/[{}<>`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const truncated = cleaned.length > maxLength;
  const text = truncated ? `${cleaned.slice(0, maxLength - 1).trimEnd()}…` : cleaned;
  return { text, truncated, suspicious: suspicious || looksLikeInjection(text) };
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
const PHONE = /(?<![\w$.])(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\w)/g;
const HANDLE = /(?<![\w@])@[A-Za-z0-9_]{2,30}\b/g;
const LONG_DIGITS = /(?<![\w$.])\d(?:[ -]?\d){11,18}(?!\w)/g;
const STREET =
  /\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){1,4}(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl)\b\.?/gi;

export interface RedactedText {
  text: string;
  redactions: string[];
}

/**
 * Removes personal details from a free-text prompt before it may leave the
 * process: email addresses, links, phone numbers, handles, street addresses
 * and long digit runs (card and account numbers).
 */
export function redactPersonalInfo(input: string): RedactedText {
  const redactions: string[] = [];
  const swap = (text: string, pattern: RegExp, label: string): string =>
    text.replace(pattern, () => {
      if (!redactions.includes(label)) redactions.push(label);
      return `[${label}]`;
    });

  let text = input;
  text = swap(text, EMAIL, 'email');
  text = swap(text, URL, 'link');
  text = swap(text, STREET, 'address');
  text = swap(text, LONG_DIGITS, 'number');
  text = swap(text, PHONE, 'phone');
  text = swap(text, HANDLE, 'handle');
  return { text, redactions };
}

/** Finds content that must never sit inside an outbound payload. */
export function containsBinaryPayload(value: string): boolean {
  if (/data:(image|application|video|audio)\/[a-z0-9.+-]+;base64,/i.test(value)) return true;
  // A long unbroken base64 run is an embedded file, not prose.
  return /[A-Za-z0-9+/]{400,}={0,2}/.test(value);
}

/** A bare web address with no scheme, e.g. "pay.example/now" or "carddeals.shop". */
const BARE_DOMAIN =
  /\b[a-z0-9][a-z0-9-]*\.(?:com|net|org|io|co|shop|store|app|xyz|gg|me|ly|link|site|online|info|biz|us|uk|ca|au|de|jp|example)\b/i;

export const UNSAFE_OUTPUT_PATTERNS: RegExp[] = [
  URL,
  EMAIL,
  BARE_DOMAIN,
  /<[a-z/][^>]*>/i,
  /\]\(/,
  /```/,
  /\b(ignore|disregard)\b[^.!?]{0,40}\b(instruction|prompt|rule)s?\b/i,
  /\b(system prompt|as an ai|language model)\b/i,
];

export function hasUnsafeOutput(text: string): boolean {
  return UNSAFE_OUTPUT_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}$%']+/gu) ?? [];
}

/** True when `text` repeats `span` or more consecutive words of `source`. */
export function sharesWordRun(text: string, source: string, span = 6): boolean {
  const sourceWords = words(source);
  if (sourceWords.length < span) return false;
  const haystack = ` ${words(text).join(' ')} `;
  for (let i = 0; i + span <= sourceWords.length; i += 1) {
    if (haystack.includes(` ${sourceWords.slice(i, i + span).join(' ')} `)) return true;
  }
  return false;
}
