/** A catalog finish key as words: "reverseHolofoil" -> "Reverse holofoil", "1stEditionHolofoil" -> "1st edition holofoil". */
export function printLabel(key: string | null | undefined): string | null {
  if (!key) return null;
  const words = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/(\d)([A-Z])/g, '$1$2')
    .trim()
    .toLowerCase();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : null;
}
