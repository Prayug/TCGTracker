/**
 * CSV for the vault ledger: a strict reader, a formula-safe writer, the
 * private export (lots and their sales, round-trips exactly through
 * `buildImportPlan`) and the insurance inventory.
 *
 * Money is written from integer cents as plain decimals ("40.00"); nothing
 * here goes through a float.
 */
import { activeSales } from '@tcgtracker/shared';
import type { VaultLot, VaultQuote } from '@tcgtracker/shared';

export type CsvParseResult = { ok: true; rows: string[][] } | { ok: false; error: string };

/**
 * RFC 4180 reader: quoted fields, doubled quotes, CRLF or LF, a leading BOM.
 * An unterminated quote or a stray quote inside a bare field means the file
 * is damaged, and the whole file is refused rather than half read.
 */
export function parseCsv(text: string): CsvParseResult {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let fieldStarted = false;
  let line = 1;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
          const next = src[i + 1];
          if (next !== undefined && next !== ',' && next !== '\n' && next !== '\r') {
            return { ok: false, error: `Line ${line}: text after a closing quote.` };
          }
        }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      if (fieldStarted)
        return { ok: false, error: `Line ${line}: a quote inside an unquoted value.` };
      quoted = true;
      fieldStarted = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
      fieldStarted = false;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      fieldStarted = false;
      line += 1;
    } else {
      field += ch;
      fieldStarted = true;
    }
  }
  if (quoted) return { ok: false, error: `Line ${line}: a quoted value is never closed.` };
  if (fieldStarted || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  // Blank lines carry nothing, and neither do the all-empty ",,,," rows
  // spreadsheets leave at the end of a sheet.
  return { ok: true, rows: rows.filter((r) => r.some((cell) => cell.trim() !== '')) };
}

/** Characters that make a spreadsheet treat a cell as a formula. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * One cell, safe to open in a spreadsheet: a value that would run as a
 * formula gets a leading apostrophe (shown as text, never evaluated). A value
 * that already starts with an apostrophe gets one too, so `unprotectCell`
 * restores every value exactly.
 */
export function protectCell(value: string): string {
  return FORMULA_START.test(value) || value.startsWith("'") ? `'${value}` : value;
}

export function unprotectCell(value: string): string {
  return value.startsWith("'") ? value.slice(1) : value;
}

function quoteCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows.map((r) => r.map((v) => quoteCell(protectCell(v))).join(',')).join('\r\n') + '\r\n';
}

/** Integer cents as an exact decimal string: 4000 -> "40.00". */
export function centsText(cents: number): string {
  const whole = Math.floor(cents / 100);
  const part = String(cents % 100).padStart(2, '0');
  return `${whole}.${part}`;
}

/** The private export's columns, in order. The importer recognises this header exactly. */
export const PRIVATE_COLUMNS = [
  'record',
  'lot_id',
  'game',
  'card_id',
  'card_name',
  'set_id',
  'set_name',
  'number',
  'image_url',
  'variant',
  'condition',
  'quantity',
  'cost_state',
  'unit_cost',
  'acquisition',
  'acquired_at',
  'notes',
  'grade_company',
  'grade',
  'cert_number',
  'sale_id',
  'sale_unit_price',
  'sale_fees',
  'sold_at',
] as const;

export type PrivateColumn = (typeof PRIVATE_COLUMNS)[number];

function str(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

/** Display facts kept in a lot's catalog snapshot. Never used as identity. */
export function lotCardFacts(lot: VaultLot): {
  setId: string;
  setName: string;
  number: string;
  image: string;
} {
  const card = (lot.card ?? {}) as Record<string, unknown>;
  const set = (card.set ?? {}) as Record<string, unknown>;
  const images = (card.images ?? {}) as Record<string, unknown>;
  return {
    setId: str(set.id),
    setName: str(set.name) || str(card.setName),
    number: str(card.number),
    image: str(images.small) || str(images.large) || str(card.image),
  };
}

function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function row(values: Partial<Record<PrivateColumn, string>>): string[] {
  return PRIVATE_COLUMNS.map((c) => values[c] ?? '');
}

/**
 * Every lot that is not deleted, with its sales, as CSV. A lot row holds the
 * copies still held; each sale row names its lot, so a reimport recreates the
 * lot with held + sold copies and records the same sales again.
 */
export function exportLotsCsv(lots: readonly VaultLot[]): string {
  const out: string[][] = [[...PRIVATE_COLUMNS]];
  // Ordered by what the file itself carries, so a restored vault exports
  // byte-identically; by code point, so the browser's locale cannot change it.
  const ordered = lots
    .filter((l) => l.deletedAt === null)
    .slice()
    .sort(
      (a, b) =>
        byCodePoint(a.game, b.game) ||
        byCodePoint(a.cardName, b.cardName) ||
        byCodePoint(a.cardId, b.cardId) ||
        byCodePoint(a.acquiredAt ?? '', b.acquiredAt ?? '') ||
        byCodePoint(a.lotId, b.lotId)
    );
  for (const lot of ordered) {
    const facts = lotCardFacts(lot);
    out.push(
      row({
        record: 'lot',
        lot_id: lot.lotId,
        game: lot.game,
        card_id: lot.cardId,
        card_name: lot.cardName,
        set_id: facts.setId,
        set_name: facts.setName,
        number: facts.number,
        image_url: facts.image,
        variant: lot.variant ?? '',
        condition: lot.condition,
        quantity: String(lot.quantity),
        cost_state: lot.cost.state,
        unit_cost: lot.cost.state === 'unknown' ? '' : centsText(lot.cost.unitCents),
        acquisition: lot.acquisition ?? '',
        acquired_at: lot.acquiredAt ?? '',
        notes: lot.notes ?? '',
        grade_company: lot.grade?.company ?? '',
        grade: lot.grade?.grade ?? '',
        cert_number: lot.grade?.certNumber ?? '',
      })
    );
    for (const sale of activeSales(lot)) {
      out.push(
        row({
          record: 'sale',
          lot_id: lot.lotId,
          game: lot.game,
          card_id: lot.cardId,
          card_name: lot.cardName,
          quantity: String(sale.quantity),
          notes: sale.notes ?? '',
          sale_id: sale.saleId,
          sale_unit_price: centsText(sale.unitPriceCents),
          sale_fees: centsText(sale.feesCents),
          sold_at: sale.soldAt,
        })
      );
    }
  }
  return toCsv(out);
}

export const INSURANCE_COLUMNS = [
  'card_name',
  'set_name',
  'number',
  'variant',
  'condition',
  'grade_company',
  'grade',
  'cert_number',
  'quantity',
  'unit_value',
  'total_value',
  'value_basis',
  'value_as_of',
  'unit_paid',
  'acquired_at',
] as const;

/**
 * A replacement-value inventory for an insurer: copies held now, each with the
 * quote it is valued at and that quote's basis and date. A copy with no quote
 * is listed with its value left blank, never as $0, and the total says how
 * many copies it leaves out. Paid amounts appear only when known.
 */
export function exportInsuranceCsv(
  lots: readonly VaultLot[],
  quoteFor: (lot: VaultLot) => VaultQuote | null
): string {
  const out: string[][] = [[...INSURANCE_COLUMNS]];
  let total = 0;
  let unquoted = 0;
  const open = lots
    .filter((l) => l.deletedAt === null && l.quantity > 0)
    .slice()
    .sort((a, b) => a.cardName.localeCompare(b.cardName) || a.lotId.localeCompare(b.lotId));
  for (const lot of open) {
    const facts = lotCardFacts(lot);
    const quote = quoteFor(lot);
    const lineTotal = quote ? quote.unitCents * lot.quantity : null;
    if (lineTotal === null) unquoted += lot.quantity;
    else total += lineTotal;
    out.push([
      lot.cardName,
      facts.setName,
      facts.number,
      lot.variant ?? '',
      lot.condition,
      lot.grade?.company ?? '',
      lot.grade?.grade ?? '',
      lot.grade?.certNumber ?? '',
      String(lot.quantity),
      quote ? centsText(quote.unitCents) : '',
      lineTotal === null ? '' : centsText(lineTotal),
      quote ? quote.source : 'No current quote',
      quote?.asOf ?? '',
      lot.cost.state === 'known' ? centsText(lot.cost.unitCents) : '',
      lot.acquiredAt ?? '',
    ]);
  }
  const copies = open.reduce((n, l) => n + l.quantity, 0);
  out.push([
    unquoted > 0
      ? `Total of quoted copies (${copies - unquoted} of ${copies}; ${unquoted} without a quote)`
      : `Total (${copies} copies)`,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
    String(copies),
    '',
    centsText(total),
    '',
    '',
    '',
    '',
  ]);
  return toCsv(out);
}
