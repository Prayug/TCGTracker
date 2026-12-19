/**
 * The Vault page header's count line, with singular forms for one card, one
 * copy and one set. Cards whose set was never recorded are not counted as a
 * set: when no set is known the line says so instead of "0 sets" or "1 set".
 */
export function vaultHeaderMeta(uniqueCards: number, copies: number, knownSets: number): string {
  const cards = `${uniqueCards} ${uniqueCards === 1 ? 'card' : 'cards'}`;
  const held = `${copies} ${copies === 1 ? 'copy' : 'copies'}`;
  const sets =
    knownSets === 0 ? 'set not recorded' : `${knownSets} ${knownSets === 1 ? 'set' : 'sets'}`;
  return `${cards} · ${held} · ${sets}`;
}
