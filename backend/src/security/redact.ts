/**
 * Log redaction. Every log entry passes through `redactLogEntry` (wired into
 * the winston logger in utils/logger.ts), so no transport ever writes a
 * session token, share or verification link, password, email address, photo
 * bytes or the file path of a user's photo, whatever the calling code put in
 * its message or metadata.
 */

const SPLAT = Symbol.for('splat');

const SECRET_KEY =
  /^(password|newpassword|oldpassword|currentpassword|pass|token|authtoken|accesstoken|refreshtoken|uploadtoken|readtoken|capturetoken|sharetoken|verifyurl|verificationtoken|authorization|cookie|set-cookie|secret|clientsecret|apikey|api_key|jwt|image|imagebase64|photo|front|back)$/i;
const EMAIL_KEY = /^(email|recipient)$/i;

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi;
const DATA_URL = /data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi;
/**
 * Links whose next path segment is the credential: share links, and a guest's
 * grading estimate, which its id alone opens.
 */
const TOKEN_PATH =
  /(\/(?:api\/trades\/public|api\/show\/offer|show\/offer|api\/binders\/shared|binders\/shared|trade|api\/grading\/reports|api\/grading\/operations)\/)[^/?#\s"']+/g;
const QUERY_SECRET =
  /([?&](?:token|code|key|signature|sig|email|password|access_token|auth)=)[^&#\s"']*/gi;
/** An absolute path ending in a photo file (capture uploads, grading photos). */
const IMAGE_PATH =
  /(?:[A-Za-z]:)?(?:[\\/][^\\/\s"':*?<>|]+(?: [^\\/\s"':*?<>|]+)*)+\.(?:jpe?g|png|webp|heic|heif|gif|avif)\b/gi;

export function redactText(text: string): string {
  return text
    .replace(DATA_URL, '[image data]')
    .replace(JWT, '[token]')
    .replace(BEARER, 'Bearer [token]')
    .replace(TOKEN_PATH, '$1[token]')
    .replace(QUERY_SECRET, '$1[redacted]')
    .replace(IMAGE_PATH, '[photo path]')
    .replace(EMAIL, '[email]');
}

export function redactValue(value: unknown, depth = 0, key = ''): unknown {
  if (key && SECRET_KEY.test(key) && value != null && value !== '') return '[redacted]';
  if (key && EMAIL_KEY.test(key) && typeof value === 'string') return '[email]';
  if (typeof value === 'string') return redactText(value);
  if (value == null || typeof value !== 'object') return value;
  if (depth > 6) return '[nested]';
  if (value instanceof Error) {
    return { name: value.name, message: redactText(value.message) };
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = redactValue(v, depth + 1, k);
  return out;
}

/**
 * Redacts a winston info object in place, keeping its symbol keys (level,
 * splat, formatted message) intact.
 */
export function redactLogEntry<T extends Record<string, unknown>>(info: T): T {
  for (const key of Object.keys(info)) {
    if (key === 'level' || key === 'timestamp') continue;
    (info as Record<string, unknown>)[key] = redactValue(
      info[key],
      0,
      key === 'message' ? '' : key
    );
  }
  // winston's splat() later copies the caller's original metadata back onto
  // the entry from this array, so it is redacted too.
  const holder = info as unknown as Record<symbol, unknown>;
  const splat = holder[SPLAT];
  if (Array.isArray(splat)) holder[SPLAT] = splat.map((item) => redactValue(item));
  return info;
}
