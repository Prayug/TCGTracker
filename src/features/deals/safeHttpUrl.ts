/**
 * A listing link goes in an href only when it is http(s). A `javascript:` or
 * `data:` URL (from an old saved row or a bad feed entry) would run script on
 * click, so it gets no link at all.
 */
export function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const { protocol } = new URL(url);
    return protocol === 'http:' || protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}
