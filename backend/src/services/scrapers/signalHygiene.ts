/**
 * Turns raw scraped items into stories.
 *
 * The same wire story published by ten outlets is one story with ten
 * sources. A post copied word for word by other accounts, or repeated by one
 * account, adds sources but not voices. Sentiment is taken from independent
 * voices only, and when they lean opposite ways both counts are kept instead
 * of being averaged into a comfortable middle.
 */
import { createHash } from 'crypto';
import type { ScrapedSignal } from './types';

const TRACKING_PARAMS =
  /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|ref|ref_src|ref_url|source|share|share_id|si|feature|cmpid|ocid|ncid|sr_share|context|rdt|s|t|pp)$/i;
const SECRET_PARAMS =
  /^(token|access_token|auth|key|api_key|apikey|session|sessionid|sid|sig|signature|password)$/i;
const TWO_LEVEL_TLDS = /\.(co|com|org|net|ne|or|ac|gov)\.[a-z]{2}$/;

export interface CanonicalUrl {
  /** Normalized link, safe to store and show. */
  url: string;
  /** Identity of the page: same article, same key. */
  key: string;
  /** Registrable host: the outlet. */
  outlet: string;
}

function hash(text: string, length = 24): string {
  return createHash('sha256').update(text).digest('hex').slice(0, length);
}

function outletOf(host: string): string {
  const labels = host.split('.');
  if (labels.length <= 2) return host;
  return labels.slice(TWO_LEVEL_TLDS.test(host) ? -3 : -2).join('.');
}

/**
 * Normalizes a link so that the same page always has the same key: scheme and
 * host case, `www.`/`m.`/`amp.` prefixes, tracking parameters, fragments,
 * trailing slashes, and the many shapes of YouTube and Reddit links.
 * Returns `null` for anything that is not a plain public web link.
 */
export function canonicalizeUrl(input: string | null | undefined): CanonicalUrl | null {
  if (!input) return null;
  let parsed: URL;
  try {
    parsed = new URL(input.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;

  let host = parsed.hostname.toLowerCase().replace(/^(www|m|mobile|amp|old|np|new)\./, '');
  if (host === 'localhost' || /^[\d.]+$/.test(host) || host.includes(':') || !host.includes('.')) {
    return null;
  }
  let path = parsed.pathname.replace(/\/{2,}/g, '/');
  const params = new URLSearchParams();

  if (host === 'youtu.be') {
    host = 'youtube.com';
    params.set('v', path.slice(1).split('/')[0]);
    path = '/watch';
  } else if (host === 'youtube.com' || host === 'music.youtube.com') {
    host = 'youtube.com';
    const embedded = /^\/(?:shorts|embed|live|v)\/([\w-]+)/.exec(path);
    const id = embedded?.[1] ?? parsed.searchParams.get('v');
    if (id) {
      params.set('v', id);
      path = '/watch';
    }
  } else if (host === 'reddit.com' || host === 'redd.it') {
    host = 'reddit.com';
    const post = /^\/r\/([^/]+)\/comments\/([a-z0-9]+)/i.exec(path);
    if (post) path = `/r/${post[1].toLowerCase()}/comments/${post[2].toLowerCase()}`;
  } else {
    const kept = [...parsed.searchParams.entries()]
      .filter(([name]) => !TRACKING_PARAMS.test(name))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    // A link carrying a credential is not something to store or republish.
    if (kept.some(([name]) => SECRET_PARAMS.test(name))) return null;
    for (const [name, value] of kept) params.append(name, value);
    path = path.replace(/\/amp\/?$/i, '/').replace(/\/index\.(html?|php)$/i, '/');
  }
  if (path.length > 1) path = path.replace(/\/+$/, '');

  const query = params.toString();
  const url = `https://${host}${path}${query ? `?${query}` : ''}`;
  return { url, key: hash(`${host}${path.toLowerCase()}?${query}`), outlet: outletOf(host) };
}

const STOPWORDS = new Set(
  'a an the and or but of to in on at for from by with as is are was were be been it its this that these those you your we our they their i my new just now via'.split(
    ' '
  )
);

/** Words of a headline, lower-cased, without punctuation, emoji or filler. */
export function contentWords(text: string): string[] {
  return (
    text
      .normalize('NFKC')
      .toLowerCase()
      .replace(/&amp;/g, ' and ')
      .replace(/[\u2018\u2019']/g, '')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter((word) => !STOPWORDS.has(word));
}

/**
 * A headline without the outlet's own name stuck to it:
 * "Reprint confirmed | CardNews" and "Reprint confirmed - CardNews" are one headline.
 */
export function stripOutletSuffix(title: string): string {
  const parts = title.split(/\s+[|\u2013\u2014\u00b7]\s+|\s+-\s+/);
  if (parts.length < 2) return title.trim();
  const last = parts[parts.length - 1];
  const head = parts.slice(0, -1).join(' ');
  // Only a short trailing segment after a long headline is a site name.
  if (contentWords(last).length <= 3 && contentWords(head).length >= 4) return head.trim();
  return title.trim();
}

export function headlineKey(title: string): string {
  return contentWords(stripOutletSuffix(title)).join(' ');
}

/** Jaccard overlap of two word lists, counting each distinct word once. */
export function wordOverlap(a: string[], b: string[]): number {
  const left = new Set(a);
  const right = new Set(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/** Share of the shorter text's words found in the longer one. */
function containment(a: string[], b: string[]): number {
  const [small, large] = a.length <= b.length ? [new Set(a), new Set(b)] : [new Set(b), new Set(a)];
  if (small.size === 0) return 0;
  let shared = 0;
  for (const word of small) if (large.has(word)) shared += 1;
  return shared / small.size;
}

export const SAME_STORY_OVERLAP = 0.8;
const COPY_OVERLAP = 0.9;
const MIN_WORDS_FOR_CONTAINMENT = 5;

/** Two headlines that are the same story, allowing for truncation and small edits. */
export function sameStory(a: string, b: string): boolean {
  const left = contentWords(stripOutletSuffix(a));
  const right = contentWords(stripOutletSuffix(b));
  if (left.length === 0 || right.length === 0) return false;
  if (left.join(' ') === right.join(' ')) return true;
  if (wordOverlap(left, right) >= SAME_STORY_OVERLAP) return true;
  return (
    Math.min(left.length, right.length) >= MIN_WORDS_FOR_CONTAINMENT &&
    containment(left, right) >= 0.9
  );
}

export type EntityType = 'card' | 'character' | 'set' | 'market';

export interface LinkedSignal extends ScrapedSignal {
  entityType: EntityType;
  /** `card:<id>`, `character:<normalized name>`, `set:<normalized name>` or `market`. */
  entityKey: string;
}

export interface StorySource {
  /** Canonical link, or `null` when the link may not be stored. */
  url: string | null;
  urlKey: string;
  sourceType: ScrapedSignal['sourceType'];
  outlet: string;
  /** Hashed account or channel. Raw handles are never kept. */
  authorKey: string | null;
  publishedAt: string | null;
  publishedPrecision: ScrapedSignal['publishedPrecision'] | null;
  /** Sentiment in -100..100. */
  sentiment: number;
  /** Repeats another source's words: counted as a source, not as a voice. */
  isCopy: boolean;
}

export interface SignalStory {
  storyKey: string;
  entityType: EntityType;
  entityKey: string;
  cardId: string | null;
  cardName: string | null;
  setName: string | null;
  sourceType: ScrapedSignal['sourceType'];
  riskType: string | null;
  title: string;
  summary: string;
  /** Mean sentiment of independent voices, -100..100. */
  sentiment: number;
  /** Highest relevance of any source, 0..100. */
  relevance: number;
  /** Earliest date a source gave. `null` when none gave one. */
  publishedAt: string | null;
  publishedPrecision: ScrapedSignal['publishedPrecision'] | null;
  expiresAt: string | null;
  sources: StorySource[];
  independentSources: number;
  positiveSources: number;
  negativeSources: number;
  /** One account repeating itself, or many accounts posting the same words. */
  repetition: boolean;
}

export const LEAN_THRESHOLD = 20;

export function hashAuthor(sourceType: string, author: string | null | undefined): string | null {
  const trimmed = author?.trim().toLowerCase();
  return trimmed ? hash(`${sourceType}:${trimmed}`, 16) : null;
}

function toScore(fraction: number): number {
  return Math.round(Math.max(-1, Math.min(1, fraction)) * 100);
}

function bodyWords(signal: ScrapedSignal): string[] {
  return contentWords(`${stripOutletSuffix(signal.title)} ${signal.summary ?? ''}`);
}

interface Member {
  signal: LinkedSignal;
  canonical: CanonicalUrl | null;
  order: number;
}

function publishedTime(signal: ScrapedSignal): number {
  const at = signal.publishedAt ? Date.parse(signal.publishedAt) : NaN;
  return Number.isFinite(at) ? at : Number.POSITIVE_INFINITY;
}

function buildStory(members: Member[]): SignalStory {
  // The original is the earliest dated source; undated ones keep scrape order.
  const ordered = [...members].sort(
    (a, b) => publishedTime(a.signal) - publishedTime(b.signal) || a.order - b.order
  );
  const primary = ordered[0].signal;

  const sources: StorySource[] = [];
  const seenUrls = new Set<string>();
  const voices: Array<{ voice: string; words: string[]; sentiment: number }> = [];
  const postsPerAuthor = new Map<string, number>();
  let copies = 0;

  for (const { signal, canonical } of ordered) {
    const authorKey = hashAuthor(signal.sourceType, signal.author);
    const outlet = canonical?.outlet ?? 'unknown';
    const urlKey =
      canonical?.key ?? hash(`${signal.sourceType}:${signal.title}:${authorKey ?? ''}`);
    if (authorKey) postsPerAuthor.set(authorKey, (postsPerAuthor.get(authorKey) ?? 0) + 1);
    if (seenUrls.has(urlKey)) continue;
    seenUrls.add(urlKey);

    // On social sites the voice is the account; elsewhere it is the outlet.
    const voice = signal.sourceType === 'social' ? (authorKey ?? urlKey) : (authorKey ?? outlet);
    const words = bodyWords(signal);
    const sameVoice = voices.some((seen) => seen.voice === voice);
    const copied = voices.some((seen) => wordOverlap(seen.words, words) >= COPY_OVERLAP);
    const isCopy = sameVoice || copied;
    if (isCopy) copies += 1;
    else voices.push({ voice, words, sentiment: toScore(signal.sentiment) });

    sources.push({
      url: canonical?.url ?? null,
      urlKey,
      sourceType: signal.sourceType,
      outlet,
      authorKey,
      publishedAt: signal.publishedAt ?? null,
      publishedPrecision: signal.publishedAt ? (signal.publishedPrecision ?? 'exact') : null,
      sentiment: toScore(signal.sentiment),
      isCopy,
    });
  }

  const sentiment =
    voices.length > 0
      ? Math.round(voices.reduce((sum, voice) => sum + voice.sentiment, 0) / voices.length)
      : toScore(primary.sentiment);
  const dated = ordered.find(({ signal }) => signal.publishedAt);
  const expiries = ordered
    .map(({ signal }) => signal.expiresAt)
    .filter((v): v is string => Boolean(v));
  const repeatedAuthor = [...postsPerAuthor.values()].some((count) => count >= 3);
  const copiedSocial = sources.filter(
    (source) => source.isCopy && source.sourceType === 'social'
  ).length;

  return {
    storyKey: hash(`${primary.entityKey}|${headlineKey(primary.title)}`),
    entityType: primary.entityType,
    entityKey: primary.entityKey,
    cardId: primary.cardId ?? null,
    cardName: primary.cardName ?? null,
    setName: primary.setName ?? null,
    sourceType: primary.sourceType,
    riskType: primary.riskType ?? null,
    title: primary.title,
    summary: primary.summary,
    sentiment,
    relevance: Math.max(...ordered.map(({ signal }) => toScore(signal.relevance))),
    publishedAt: dated?.signal.publishedAt ?? null,
    publishedPrecision: dated ? (dated.signal.publishedPrecision ?? 'exact') : null,
    expiresAt: expiries.length > 0 ? expiries.sort()[expiries.length - 1] : null,
    sources,
    independentSources: Math.max(1, voices.length),
    positiveSources: voices.filter((voice) => voice.sentiment >= LEAN_THRESHOLD).length,
    negativeSources: voices.filter((voice) => voice.sentiment <= -LEAN_THRESHOLD).length,
    repetition: repeatedAuthor || copiedSocial >= 2 || (copies >= 3 && voices.length === 1),
  };
}

/**
 * Groups linked signals into stories: same entity and the same headline,
 * allowing for outlet suffixes, truncation and small edits. Set releases are
 * one story per set whatever the headline says.
 */
export function clusterSignals(signals: LinkedSignal[]): SignalStory[] {
  const clusters: Array<{ key: string; title: string; members: Member[] }> = [];
  signals.forEach((signal, order) => {
    const member: Member = { signal, canonical: canonicalizeUrl(signal.sourceUrl), order };
    const isRelease = signal.sourceType === 'set_release' && signal.entityType === 'set';
    const key = isRelease ? `${signal.entityKey}|release` : signal.entityKey;
    const home = clusters.find(
      (cluster) =>
        cluster.key === key &&
        (isRelease ||
          sameStory(cluster.title, signal.title) ||
          (member.canonical !== null &&
            cluster.members.some((m) => m.canonical?.key === member.canonical?.key)))
    );
    if (home) home.members.push(member);
    else clusters.push({ key, title: signal.title, members: [member] });
  });
  return clusters.map((cluster) => buildStory(cluster.members));
}

export interface DisagreementSummary {
  positive: number;
  negative: number;
  neutral: number;
  /** True when at least one story leans each way. */
  contested: boolean;
}

/** How a set of stories about one entity leans. Each story counts once. */
export function summarizeDisagreement(sentiments: number[]): DisagreementSummary {
  let positive = 0;
  let negative = 0;
  let neutral = 0;
  for (const sentiment of sentiments) {
    if (sentiment >= LEAN_THRESHOLD) positive += 1;
    else if (sentiment <= -LEAN_THRESHOLD) negative += 1;
    else neutral += 1;
  }
  return { positive, negative, neutral, contested: positive > 0 && negative > 0 };
}
