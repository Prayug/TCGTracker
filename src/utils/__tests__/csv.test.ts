import { describe, expect, it } from 'vitest';
import { csvCell, protectCell, toCsv, unprotectCell } from '../csv';

describe('formula-safe CSV writer', () => {
  it.each([
    '=HYPERLINK("http://example.test","x")',
    '+SUM(A1:A2)',
    "-1+cmd|' /C calc'!A0",
    '@SUM(A1)',
    '\t=1+1',
    '\r=1+1',
  ])('turns %j into text a spreadsheet will not evaluate', (value) => {
    expect(protectCell(value)).toBe(`'${value}`);
  });

  it('keeps plain numbers, negatives included, as numbers', () => {
    expect(protectCell('-12.50')).toBe('-12.50');
    expect(protectCell('40')).toBe('40');
    expect(csvCell(-1250)).toBe('-1250');
  });

  it('round-trips every value, including one that already starts with an apostrophe', () => {
    for (const value of ["'quoted", '=1+1', 'Umbreon VMAX', '', "''"]) {
      expect(unprotectCell(protectCell(value))).toBe(value);
    }
  });

  it('quotes cells with commas, quotes and line breaks, and blanks null', () => {
    expect(csvCell('Pikachu, "promo"')).toBe('"Pikachu, ""promo"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell('plain', 'always')).toBe('"plain"');
  });

  it('writes rows with CRLF line ends and protects a formula inside a quoted cell', () => {
    expect(
      toCsv([
        ['Name', 'Notes'],
        ['=cmd', 'a,b'],
      ])
    ).toBe('Name,Notes\r\n\'=cmd,"a,b"\r\n');
    expect(toCsv([['=1']], { quote: 'always' })).toBe('"\'=1"\r\n');
  });
});
