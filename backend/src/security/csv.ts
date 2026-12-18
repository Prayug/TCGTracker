/**
 * Formula-safe CSV for files the API sends (the server twin of src/utils/csv.ts).
 *
 * A cell starting with =, +, -, @, a tab or a carriage return runs as a
 * formula when the file is opened in a spreadsheet; such a cell gets a leading
 * apostrophe so it is shown as text. Plain numbers (negative ones included)
 * stay numbers. Upstream market data (product and group names) is not trusted
 * any more than user text.
 */

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export function protectCell(value: string): string {
  if (value.startsWith("'")) return `'${value}`;
  if (FORMULA_START.test(value) && !PLAIN_NUMBER.test(value)) return `'${value}`;
  return value;
}

export function csvCell(value: unknown): string {
  const text = protectCell(value == null ? '' : String(value));
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: readonly (readonly unknown[])[], lineEnd = '\r\n'): string {
  return rows.map((row) => row.map(csvCell).join(',')).join(lineEnd);
}
