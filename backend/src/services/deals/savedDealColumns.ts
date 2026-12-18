/**
 * The columns that record what a saved listing was compared with. Pure (no
 * database import) so the migration module can share it without a cycle.
 */
const BASIS_COLUMNS: ReadonlyArray<readonly [string, string]> = [
  ['deal_condition', 'TEXT'],
  ['grader', 'TEXT'],
  ['grade', 'TEXT'],
  ['variant_key', 'TEXT'],
  ['card_name', 'TEXT'],
  ['listing_title', 'TEXT'],
  ['shipping_known', 'INTEGER'],
];

/** ALTER statements for the basis columns a saved_ebay_deals table lacks. */
export function missingBasisColumns(existing: Iterable<string>): string[] {
  const have = new Set(existing);
  return BASIS_COLUMNS.filter(([name]) => !have.has(name)).map(
    ([name, type]) => `ALTER TABLE saved_ebay_deals ADD COLUMN ${name} ${type}`
  );
}
