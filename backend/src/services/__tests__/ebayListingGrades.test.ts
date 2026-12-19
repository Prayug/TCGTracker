import { parseEbayListingTitle, parseSlab } from '../ebayListingParser';

/**
 * A slab is priced by its exact company, grade and label. Before these rules a
 * grade the parser did not know (CGC 8.5, "CGC Pristine 10") fell through as a
 * raw card and was compared with the raw price, and a raw card advertised as a
 * "PSA 10 candidate" was compared with the PSA 10 price.
 */
describe('slab grade parsing', () => {
  it.each([
    ['PSA 10 Umbreon VMAX 215/203 Evolving Skies', 'psa', '10'],
    ['PSA10 Umbreon VMAX 215/203', 'psa', '10'],
    ['PSA-10 GEM MINT Charizard 4/102', 'psa', '10'],
    ['PSA GEM MT 10 Charizard 4/102', 'psa', '10'],
    ['Charizard 4/102 Base Set PSA 9 MINT', 'psa', '9'],
    ['PSA 8.5 Charizard 4/102 Base Set', 'psa', '8.5'],
    ['CGC 8.5 Charizard 4/102 Base Set', 'cgc', '8.5'],
    ['CGC 10 Pristine Umbreon VMAX 215/203', 'cgc', '10 pristine'],
    ['CGC Pristine 10 Umbreon VMAX 215/203', 'cgc', '10 pristine'],
    ['CGC Perfect 10 Umbreon VMAX 215/203', 'cgc', '10 perfect'],
    ['CGC 10 Gem Mint Umbreon VMAX 215/203', 'cgc', '10'],
    ['BGS 10 Black Label Umbreon VMAX 215/203', 'bgs', '10 black'],
    ['BGS Black Label Umbreon VMAX 215/203', 'bgs', '10 black'],
    ['BGS 10 Pristine Umbreon VMAX 215/203', 'bgs', '10'],
    ['Beckett 9.5 Umbreon VMAX 215/203', 'bgs', '9.5'],
    ['SGC 9 Pikachu 58/102', 'sgc', '9'],
    ['TAG 10 Pikachu 58/102', 'tag', '10'],
    ['PSA 6 Charizard 4/102', 'psa', '6'],
  ])('%s', (title, grader, grade) => {
    const slab = parseSlab(title);
    expect(slab.slabbed).toBe(true);
    expect(slab.grade).toEqual({ grader, grade });
    expect(slab.issue).toBeNull();
  });

  it('never reads an unknown grade as a raw card', () => {
    for (const title of [
      'CGC 8.5 Charizard 4/102 Base Set',
      'PSA Authentic Charizard 4/102 Base Set',
      'CGC graded Umbreon VMAX 215/203 slab',
    ]) {
      expect(parseEbayListingTitle(title).isGraded).toBe(true);
    }
    expect(parseSlab('PSA Authentic Altered Charizard 4/102').issue).toBe('authentic_only');
    expect(parseSlab('CGC graded Umbreon VMAX 215/203').issue).toBe('unknown_grade');
  });

  it('treats a hoped-for grade on a raw card as raw', () => {
    for (const title of [
      'Umbreon VMAX 215/203 NM PSA 10 candidate',
      'Charizard ex 199/165 PSA 10? pack fresh',
      'Umbreon VMAX 215/203 potential PSA 10',
      'Charizard 4/102 raw ungraded PSA ready',
      'Pikachu 58/102 should grade CGC 9.5',
    ]) {
      const parsed = parseEbayListingTitle(title);
      expect(parsed.isGraded).toBe(false);
      expect(parsed.grade).toBeNull();
      expect(parsed.gradeIssue).toBe('hype');
    }
  });

  it('flags titles that name two grades or a PSA qualifier', () => {
    expect(parseSlab('Charizard 4/102 PSA 9 and PSA 10 available').issue).toBe('multiple_grades');
    expect(parseSlab('Charizard 4/102 PSA 9 (OC) Base Set').issue).toBe('qualifier');
    expect(parseSlab('Charizard 4/102 PSA 8 MC Base Set').issue).toBe('qualifier');
  });

  it('does not mistake card words for grading companies', () => {
    for (const title of [
      'Pikachu & Zekrom TAG TEAM GX 33/181 Team Up',
      'Portgas.D.Ace OP02-013 Paramount War',
      'Portgas D Ace 10th Anniversary promo OP02-013',
      'Umbreon VMAX 215/203 Evolving Skies NM',
    ]) {
      const slab = parseSlab(title);
      expect(slab.slabbed).toBe(false);
      expect(slab.grade).toBeNull();
    }
  });

  it('reads the card number, not the subgrades or the set name', () => {
    expect(parseEbayListingTitle('BGS 9.5/10 Umbreon VMAX 215/203').collectorNumber).toBe('215');
    expect(parseEbayListingTitle('Pokemon 151 Charizard ex 199 SIR').collectorNumber).toBe('199');
    expect(parseEbayListingTitle('2023 Pokemon Charizard ex 199 SIR').collectorNumber).toBe('199');
  });
});
