/**
 * The one formula-safe CSV writer for exports opened in a spreadsheet.
 *
 * A cell that starts with =, +, -, @, a tab or a carriage return is read by
 * Excel, Numbers and Sheets as a formula, so a card name, note or set name
 * like `=HYPERLINK(...)` or `-1+cmd|...` would run when the file is opened.
 * Such a cell gets a leading apostrophe: shown as text, never evaluated. A
 * plain number (`-12.50`) stays a number. A value that already starts with
 * an apostrophe gets one more, so `unprotectCell` gives back every value
 * exactly (the vault's import relies on this round trip).
 */

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export type CsvValue = string | number | null | undefined;

export function protectCell(value: string): string {
  if (value.startsWith("'")) return `'${value}`;
  if (FORMULA_START.test(value) && !PLAIN_NUMBER.test(value)) return `'${value}`;
  return value;
}

export function unprotectCell(value: string): string {
  return value.startsWith("'") ? value.slice(1) : value;
}

/** One cell: protected, then quoted when it holds a quote, comma or line break (or always). */
export function csvCell(value: CsvValue, quote: 'when-needed' | 'always' = 'when-needed'): string {
  const text = protectCell(value == null ? '' : String(value));
  return quote === 'always' || /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Rows to CSV text with RFC 4180 line ends; every cell goes through `csvCell`. */
export function toCsv(
  rows: readonly (readonly CsvValue[])[],
  options: { quote?: 'when-needed' | 'always' } = {}
): string {
  const quote = options.quote ?? 'when-needed';
  return rows.map((row) => row.map((cell) => csvCell(cell, quote)).join(',')).join('\r\n') + '\r\n';
}
