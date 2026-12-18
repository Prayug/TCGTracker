/**
 * Text normalisation for catalog search, shared by the index and the query.
 *
 * Users type "ho oh", "flabebe", "ＯＰ０５", "ぶらっきー"; the catalog stores "Ho-Oh",
 * "Flabébé", "OP05", "ブラッキー". Both sides are reduced to the same key: compatibility
 * forms folded (full-width to ASCII, half-width kana to full), accents removed,
 * hiragana folded to katakana, lowercase, and every character that is not a Latin
 * letter, a digit or Japanese script dropped.
 */

const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff66-\uff9f]/;

/** True when the text contains Japanese or Chinese script. */
export const hasCjk = (value: string): boolean => CJK.test(value);

/** Hiragana to katakana, so either spelling finds a Japanese card name. */
function foldKana(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    out += code >= 0x3041 && code <= 0x3096 ? String.fromCharCode(code + 0x60) : ch;
  }
  return out;
}

/** Lowercase, accent-free, width-folded text with its spacing and punctuation intact. */
export function normalizeSearchText(value: string | null | undefined): string {
  return foldKana(
    String(value ?? '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .normalize('NFC')
      .toLowerCase()
  );
}

const KEEP = /[a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/;

/** "Ho-Oh" → "hooh", "Flabébé" → "flabebe", "リザードン ex" → "リザードンex". */
export function searchKey(value: string | null | undefined): string {
  let out = '';
  for (const ch of normalizeSearchText(value)) if (KEEP.test(ch)) out += ch;
  return out;
}

/** Words of the text: runs of Latin letters and digits, and runs of Japanese script. */
export function searchWords(value: string | null | undefined): string[] {
  return normalizeSearchText(value)
    .split(/[^a-z0-9\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]+/)
    .filter(Boolean);
}

/** A printed number without leading zeros: "006" → "6", "TG05" → "tg5", "SV001" → "sv1". */
export function numberKey(value: string | null | undefined): string {
  const key = searchKey(value);
  const match = /^([a-z]*)0*(\d+)([a-z]*)$/.exec(key);
  return match ? `${match[1]}${match[2]}${match[3]}` : key;
}
