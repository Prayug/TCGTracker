import { hasCjk, normalizeSearchText, numberKey, searchKey, searchWords } from './normalize';

/**
 * A search box query taken apart: the name words, a printed number ("215",
 * "4/102"), One Piece codes ("OP05-119", "OP05-119_p1", "OP05") and whether the
 * whole query looks like a catalog id. Everything is normalised the same way as
 * the index, so matching compares keys, never raw text.
 */
export interface SearchQuery {
  /** The query as typed, trimmed. */
  raw: string;
  /** Name words left after numbers and codes were taken out. */
  words: string[];
  /** The name words joined: "ho oh" → "hooh". */
  nameKey: string;
  /** Printed number asked for, without leading zeros ("006" → "6"). */
  number: string | null;
  /** Set size printed after the slash in "4/102"; informative only. */
  total: string | null;
  /** True for a bare number ("151"), which may also be part of a set name. */
  looseNumber: boolean;
  /** One Piece card number, upper case with a two-digit set ("OP05-119"). */
  opNumber: string | null;
  /** One Piece image id when a parallel art was named ("OP05-119_P1"). */
  opImageId: string | null;
  /** One Piece set prefix ("OP05") from "Luffy OP05". */
  opSet: string | null;
  /** The whole query is shaped like a catalog id ("swsh7-215", "sv2a-006"). */
  idLike: boolean;
  /** The query contains Japanese script. */
  cjk: boolean;
}

const OP_PREFIX = '(op|st|eb|prb)';
const OP_IMAGE = new RegExp(`^${OP_PREFIX}-?(\\d{1,2})-(\\d{3})_([pr]\\d{1,2})$`);
const OP_NUMBER = new RegExp(`^${OP_PREFIX}-?(\\d{1,2})-(\\d{3})$`);
const OP_PROMO = /^p-(\d{3})$/;
const OP_SET = new RegExp(`^${OP_PREFIX}-?(\\d{1,2})$`);
const FRACTION = /^([a-z]{0,3}\d{1,4}[a-z]?)\/([a-z]{0,3}\d{1,4})$/;
const BARE_NUMBER = /^(\d{1,4}[a-z]?)$/;
const ID_LIKE = /^[a-z0-9][a-z0-9.]*-[a-z0-9_]+$/i;

const opSetCode = (prefix: string, digits: string): string =>
  `${prefix.toUpperCase()}${digits.padStart(2, '0')}`;

export function parseSearchQuery(input: string | null | undefined): SearchQuery {
  const raw = String(input ?? '').trim();
  const query: SearchQuery = {
    raw,
    words: [],
    nameKey: '',
    number: null,
    total: null,
    looseNumber: false,
    opNumber: null,
    opImageId: null,
    opSet: null,
    idLike: ID_LIKE.test(raw) && /\d/.test(raw),
    cjk: hasCjk(raw),
  };

  for (const piece of normalizeSearchText(raw).split(/\s+/)) {
    // "#215", "no.215" and trailing commas are decoration around the number.
    const token = piece.replace(/^(#|no\.)/, '').replace(/[,;]+$/, '');
    if (!token) continue;
    let m: RegExpExecArray | null;
    if ((m = OP_IMAGE.exec(token))) {
      query.opNumber = `${opSetCode(m[1], m[2])}-${m[3]}`;
      query.opImageId = `${query.opNumber}_${m[4].toUpperCase()}`;
    } else if ((m = OP_NUMBER.exec(token))) {
      query.opNumber = `${opSetCode(m[1], m[2])}-${m[3]}`;
    } else if ((m = OP_PROMO.exec(token))) {
      query.opNumber = `P-${m[1]}`;
    } else if ((m = OP_SET.exec(token))) {
      query.opSet = opSetCode(m[1], m[2]);
    } else if ((m = FRACTION.exec(token)) && query.number == null) {
      query.number = numberKey(m[1]);
      query.total = numberKey(m[2]);
    } else if ((m = BARE_NUMBER.exec(token)) && query.number == null) {
      query.number = numberKey(m[1]);
      query.looseNumber = true;
    } else {
      query.words.push(...searchWords(token));
    }
  }
  query.nameKey = searchKey(query.words.join(' '));
  return query;
}

/** True when the query asks for anything at all. */
export const isEmptyQuery = (q: SearchQuery): boolean =>
  !q.nameKey && !q.number && !q.opNumber && !q.opSet && !q.raw;
