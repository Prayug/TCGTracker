/**
 * One row per thing a reader could actually buy.
 *
 * eBay can return the same item more than once: as several variations of one
 * listing, as two listings a seller made for the same card, and as a relist
 * under a new id after the first one ended unsold. Each of those used to count
 * as a separate "new" deal.
 */

export type DuplicateReason = 'same_listing' | 'same_item' | 'relist';

export interface IdentityFields {
  listingId: string;
  sellerUsername: string | null;
  listingTitle: string;
  listingImage: string | null;
  listingPrice: number;
  cardId: string;
  gradeLabel: string;
  /** When eBay says the listing was created. */
  listingCreatedAt?: string | null;
  /** When the crawl last saw the listing. */
  lastSeenAt?: string | null;
  endDate: string | null;
  dealScore: number;
}

export interface DroppedDuplicate {
  listingId: string;
  keptListingId: string;
  reason: DuplicateReason;
}

export interface RelistEvidence {
  /** Listing ids that carried this same item before the one shown. */
  previousListingIds: string[];
  /** How the earlier listing was tied to this one. */
  basis: 'same_seller_title_image' | 'same_seller_title' | 'seen_before';
}

/** `v1|<item>|<variation>` → `<item>`. Variations of one listing share the item id. */
export function legacyItemId(listingId: string): string {
  const parts = listingId.split('|');
  if (parts.length >= 2 && /^v\d+$/i.test(parts[0]) && parts[1]) return parts[1];
  return listingId;
}

export function normalizeTitleForIdentity(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** eBay image URLs differ only by size suffix for the same photo. */
export function imageIdentity(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = url.match(/\/images\/g\/([^/]+)\//) || url.match(/\/([^/]+)\/s-l\d+\./);
  if (match) return match[1];
  return url.split('?')[0];
}

/**
 * A seller's item, independent of its listing id. Null when there is no seller:
 * two anonymous listings with the same stock title are not known to be one card.
 */
export function itemFingerprint(fields: {
  sellerUsername: string | null;
  listingTitle: string;
  cardId: string;
  gradeLabel: string;
}): string | null {
  const seller = (fields.sellerUsername || '').trim().toLowerCase();
  if (!seller) return null;
  const title = normalizeTitleForIdentity(fields.listingTitle);
  if (!title) return null;
  return `${seller}|${fields.cardId}|${fields.gradeLabel.toLowerCase()}|${title}`;
}

const timeOf = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
};

function isEnded(fields: IdentityFields, now: number): boolean {
  const end = timeOf(fields.endDate);
  return end != null && end < now;
}

/**
 * Pick the row to keep from listings of one item: a live one over an ended one,
 * then the most recently created (the relist), then the better score.
 */
function preferred<T extends IdentityFields>(a: T, b: T, now: number): T {
  const aEnded = isEnded(a, now);
  const bEnded = isEnded(b, now);
  if (aEnded !== bEnded) return aEnded ? b : a;
  const aCreated = timeOf(a.listingCreatedAt) ?? timeOf(a.lastSeenAt) ?? 0;
  const bCreated = timeOf(b.listingCreatedAt) ?? timeOf(b.lastSeenAt) ?? 0;
  if (aCreated !== bCreated) return aCreated > bCreated ? a : b;
  if (a.dealScore !== b.dealScore) return a.dealScore > b.dealScore ? a : b;
  return a.listingId <= b.listingId ? a : b;
}

export interface DedupeResult<T> {
  kept: Array<T & { relist?: RelistEvidence }>;
  dropped: DroppedDuplicate[];
}

export function dedupeListings<T extends IdentityFields>(rows: T[], now: number): DedupeResult<T> {
  const dropped: DroppedDuplicate[] = [];

  // 1. The same listing, returned once per variation or once per search.
  const byItem = new Map<string, T>();
  for (const row of rows) {
    const id = legacyItemId(row.listingId);
    const existing = byItem.get(id);
    if (!existing) {
      byItem.set(id, row);
      continue;
    }
    const keep = preferred(existing, row, now);
    const drop = keep === existing ? row : existing;
    byItem.set(id, keep);
    dropped.push({
      listingId: drop.listingId,
      keptListingId: keep.listingId,
      reason: 'same_listing',
    });
  }

  // 2. The same item under different listing ids: a duplicate or a relist.
  const byFingerprint = new Map<string, T[]>();
  const kept: Array<T & { relist?: RelistEvidence }> = [];
  for (const row of byItem.values()) {
    const fingerprint = itemFingerprint(row);
    if (!fingerprint) {
      kept.push(row);
      continue;
    }
    const group = byFingerprint.get(fingerprint);
    if (group) group.push(row);
    else byFingerprint.set(fingerprint, [row]);
  }

  for (const group of byFingerprint.values()) {
    if (group.length === 1) {
      kept.push(group[0]);
      continue;
    }
    const keep = group.reduce((best, row) => preferred(best, row, now));
    const previous: string[] = [];
    let sharedImage = true;
    const keepImage = imageIdentity(keep.listingImage);
    for (const row of group) {
      if (row === keep) continue;
      // Listed one after the other is a relist; live side by side at the same
      // price is the seller's duplicate of one card.
      const sequential =
        isEnded(row, now) ||
        (timeOf(row.listingCreatedAt) != null &&
          timeOf(keep.listingCreatedAt) != null &&
          timeOf(row.listingCreatedAt)! < timeOf(keep.listingCreatedAt)!);
      const reason: DuplicateReason = sequential ? 'relist' : 'same_item';
      if (reason === 'relist') previous.push(row.listingId);
      if (imageIdentity(row.listingImage) !== keepImage) sharedImage = false;
      dropped.push({ listingId: row.listingId, keptListingId: keep.listingId, reason });
    }
    kept.push(
      previous.length > 0
        ? {
            ...keep,
            relist: {
              previousListingIds: previous.sort(),
              basis: sharedImage && keepImage ? 'same_seller_title_image' : 'same_seller_title',
            },
          }
        : keep
    );
  }

  return { kept, dropped };
}

export interface SightingRecord {
  fingerprint: string;
  listingId: string;
  firstListingId: string;
  firstSeenAt: number;
  lastSeenAt: number;
  relistCount: number;
}

/**
 * Fold a new sighting into what is remembered about an item. A new listing id
 * for a fingerprint already on file is a relist of it.
 */
export function applySighting(
  previous: SightingRecord | null,
  sighting: { fingerprint: string; listingId: string; seenAt: number }
): SightingRecord {
  if (!previous) {
    return {
      fingerprint: sighting.fingerprint,
      listingId: sighting.listingId,
      firstListingId: sighting.listingId,
      firstSeenAt: sighting.seenAt,
      lastSeenAt: sighting.seenAt,
      relistCount: 0,
    };
  }
  const sameListing = legacyItemId(previous.listingId) === legacyItemId(sighting.listingId);
  return {
    ...previous,
    listingId: sighting.listingId,
    lastSeenAt: Math.max(previous.lastSeenAt, sighting.seenAt),
    relistCount: previous.relistCount + (sameListing ? 0 : 1),
  };
}
