/** Gating for evidence snippets: a sentence is shown only when every placeholder is supported. */

export type SnippetValues = Record<string, string | number | null | undefined>;

export interface SnippetSegment {
  text: string;
  /** True for a filled placeholder (set as a figure), false for the sentence around it. */
  value: boolean;
}

function supported(value: string | number | null | undefined): value is string | number {
  if (value == null) return false;
  if (typeof value === 'number') return Number.isFinite(value);
  return value.trim() !== '';
}

/**
 * Split a template such as "You need {count} cards. {n} are under your targets."
 * into text and filled values. Returns null, so nothing is rendered, when a
 * placeholder has no supported value (missing, null, empty, NaN), when the
 * template names a placeholder that was not supplied, or when it is empty.
 */
export function snippetSegments(template: string, values: SnippetValues): SnippetSegment[] | null {
  if (!template.trim()) return null;
  const segments: SnippetSegment[] = [];
  const pattern = /\{([A-Za-z][A-Za-z0-9_]*)\}/g;
  let last = 0;
  for (let m = pattern.exec(template); m; m = pattern.exec(template)) {
    const value = Object.prototype.hasOwnProperty.call(values, m[1]) ? values[m[1]] : undefined;
    if (!supported(value)) return null;
    if (m.index > last) segments.push({ text: template.slice(last, m.index), value: false });
    segments.push({ text: String(value), value: true });
    last = m.index + m[0].length;
  }
  if (last < template.length) segments.push({ text: template.slice(last), value: false });
  // A stray brace means the template is malformed; say nothing rather than print it.
  if (segments.some((s) => !s.value && /[{}]/.test(s.text))) return null;
  return segments;
}

/** The filled sentence, or null when it is not supported. */
export function fillSnippet(template: string, values: SnippetValues): string | null {
  const segments = snippetSegments(template, values);
  return segments ? segments.map((s) => s.text).join('') : null;
}
