import {
  describeScopeSlots,
  scopeDescription,
  scopeLabel,
  type ScopeSummary,
  type SetScope,
  type SlotStatus,
} from './setScope';
import { wishKey, type SetSlotView } from './setView';

/** 802898 → "8028.98". Integer maths, so no float drift in the file. */
export function centsText(cents: number): string {
  const whole = Math.trunc(cents / 100);
  const part = Math.abs(cents % 100);
  return `${whole}.${part < 10 ? '0' : ''}${part}`;
}

/** Characters that make a spreadsheet read a cell as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One CSV cell, always quoted. A value a spreadsheet would run as a formula
 * (a card or set name starting with =, +, -, @, a tab or a return) gets a
 * leading apostrophe, so it is shown as text and never evaluated.
 */
export function csvCell(value: string): string {
  const text = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${text.replace(/"/g, '""')}"`;
}

/** Rows to CSV text (RFC 4180 line ends), every cell through `csvCell`. */
export function scopeCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function scopeExportFilename(
  setName: string,
  scope: SetScope,
  onlyMissing: boolean
): string {
  const slug = (text: string) =>
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  return `${slug(setName)}-${slug(scopeLabel(scope))}-${onlyMissing ? 'missing' : 'checklist'}.csv`;
}

/**
 * CSV rows for a scope: one row per slot, then the scope's own totals, so
 * the file carries the same count, cost and coverage the page shows.
 */
export function scopeExportRows(input: {
  summary: ScopeSummary;
  statuses: SlotStatus[];
  viewBySlot: ReadonlyMap<string, SetSlotView>;
  wished: ReadonlySet<string>;
}): string[][] {
  const { summary, statuses, viewBySlot, wished } = input;
  const rows: string[][] = [
    [
      'Number',
      'Name',
      'Rarity',
      'Slot',
      'Owned',
      'Copies',
      'Wishlist',
      'Market price (blank = no price)',
    ],
  ];
  for (const status of statuses) {
    const view = viewBySlot.get(status.slot.slotId);
    if (!view) continue;
    rows.push([
      view.card.number ?? '',
      view.card.name,
      view.card.rarity ?? '',
      view.tag ?? 'Numbered card',
      status.owned ? 'yes' : 'no',
      String(status.copies),
      wished.has(wishKey(status.slot)) ? 'yes' : 'no',
      status.slot.priceCents != null ? centsText(status.slot.priceCents) : '',
    ]);
  }

  const unpricedNote =
    summary.missingUnpricedCount > 0
      ? `${summary.missingUnpricedCount} missing with no price, not included`
      : 'every missing slot priced';
  rows.push(
    [],
    ['Scope', scopeLabel(summary.scope), scopeDescription(summary.scope)],
    ['Slots', String(summary.required), describeScopeSlots(summary)],
    ['Owned', String(summary.owned)],
    ['Missing', String(summary.missing)],
    [
      'Set value',
      centsText(summary.valueCents),
      `${summary.pricedCount} of ${summary.required} slots priced`,
    ],
    ['Your part', centsText(summary.ownedValueCents)],
    ['Cost to complete', centsText(summary.missingCostCents), unpricedNote]
  );
  return rows;
}
