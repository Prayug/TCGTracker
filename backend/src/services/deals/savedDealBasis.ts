/**
 * What a saved listing was compared with: a raw copy or a named grade, plus
 * the names to show for it once the listing leaves the scan.
 *
 * A slab's saved price is only ever set against today's price for the same
 * grading company and grade, never against the raw price of the same print.
 * Rows saved before the basis was recorded have none, so today's market is not
 * compared for them at all: unknown stays unknown.
 */
import { dbAll, dbRun } from '../../db/promisified';
import { missingBasisColumns } from './savedDealColumns';

export interface SavedDealBasis {
  condition: 'raw' | 'graded';
  grader: string | null;
  grade: string | null;
  variantKey: string | null;
  cardName: string | null;
  listingTitle: string | null;
  /** False when eBay did not state shipping and the saved shipping is an allowance. */
  shippingKnown: boolean | null;
}

export async function ensureSavedDealBasisColumns(): Promise<void> {
  const columns = await dbAll<{ name: string }>('PRAGMA table_info(saved_ebay_deals)');
  if (columns.length === 0) return;
  for (const statement of missingBasisColumns(columns.map((c) => c.name))) {
    try {
      await dbRun(statement);
    } catch (error) {
      // Another request added it first.
      if (!/duplicate column/i.test((error as Error).message)) throw error;
    }
  }
}

export async function recordSavedDealBasis(
  userId: number,
  listingId: string,
  basis: SavedDealBasis
): Promise<void> {
  await ensureSavedDealBasisColumns();
  await dbRun(
    `UPDATE saved_ebay_deals
     SET deal_condition = ?, grader = ?, grade = ?, variant_key = ?, card_name = ?,
         listing_title = ?, shipping_known = ?
     WHERE user_id = ? AND ebay_listing_id = ?`,
    [
      basis.condition,
      basis.condition === 'graded' ? basis.grader : null,
      basis.condition === 'graded' ? basis.grade : null,
      basis.variantKey,
      basis.cardName,
      basis.listingTitle,
      basis.shippingKnown == null ? null : basis.shippingKnown ? 1 : 0,
      userId,
      listingId,
    ]
  );
}

interface BasisRow {
  ebay_listing_id: string;
  deal_condition: string | null;
  grader: string | null;
  grade: string | null;
  variant_key: string | null;
  card_name: string | null;
  listing_title: string | null;
  shipping_known: number | null;
}

export function basisFromRow(row: BasisRow): SavedDealBasis | null {
  if (row.deal_condition !== 'raw' && row.deal_condition !== 'graded') return null;
  return {
    condition: row.deal_condition,
    grader: row.grader,
    grade: row.grade,
    variantKey: row.variant_key,
    cardName: row.card_name,
    listingTitle: row.listing_title,
    shippingKnown: row.shipping_known == null ? null : row.shipping_known === 1,
  };
}

/** Today's price for one grade of one print, or null when none is current. */
export type GradedMarketLookup = (
  cardId: string,
  variantKey: string | null,
  grader: string,
  grade: string
) => Promise<number | null>;

/**
 * Attach each saved row's basis and make "market now" match it: the raw price
 * for a raw copy (as listed), today's price for the same company and grade for
 * a slab, and nothing for a row whose basis was never recorded.
 */
export async function withSavedDealBasis<
  T extends { ebayListingId: string; cardId: string; currentMarketValue: number | null },
>(
  userId: number,
  rows: T[],
  gradedMarket: GradedMarketLookup
): Promise<Array<T & { basis: SavedDealBasis | null }>> {
  if (rows.length === 0) return [];
  await ensureSavedDealBasisColumns();
  const found = await dbAll<BasisRow>(
    `SELECT ebay_listing_id, deal_condition, grader, grade, variant_key, card_name,
            listing_title, shipping_known
     FROM saved_ebay_deals
     WHERE user_id = ? AND ebay_listing_id IN (${rows.map(() => '?').join(', ')})`,
    [userId, ...rows.map((row) => row.ebayListingId)]
  );
  const byListing = new Map(found.map((row) => [row.ebay_listing_id, basisFromRow(row)]));
  const out: Array<T & { basis: SavedDealBasis | null }> = [];
  for (const row of rows) {
    const basis = byListing.get(row.ebayListingId) ?? null;
    let current: number | null = null;
    if (basis?.condition === 'raw') {
      current = row.currentMarketValue;
    } else if (basis?.condition === 'graded' && basis.grader && basis.grade) {
      try {
        current = await gradedMarket(row.cardId, basis.variantKey, basis.grader, basis.grade);
      } catch {
        current = null;
      }
    }
    out.push({ ...row, basis, currentMarketValue: current });
  }
  return out;
}
