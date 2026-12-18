/** Only pictures go into an img: a data URL of an image, or an http(s) or same-site address. */
export function isPictureSource(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value.startsWith('data:image/') || /^https?:\/\//.test(value) || value.startsWith('/'))
  );
}
