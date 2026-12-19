import { describe, expect, it } from 'vitest';
import { pickFor, selectedFrameKey } from '../sheetPick';
import type { AnyCard, Sibling } from '../../print-family';

const card = (id: string) =>
  ({
    id,
    name: 'Charizard',
    number: '4',
    set: { id: 'base1', name: 'Base' },
  }) as unknown as AnyCard;
const band = { id: 'base1', name: 'Base', releaseDate: '1999/01/09' };
const sib = (over: Partial<Sibling>): Sibling => ({
  key: 'x',
  kind: 'finish',
  band,
  card: card('base1-4'),
  isOnePiece: false,
  label: '',
  printLine: '',
  price: null,
  priceKind: 'Market estimate',
  ...over,
});

const family: Sibling[] = [
  sib({ key: 'finish:base1-4:1stEditionHolofoil', finishKey: '1stEditionHolofoil' }),
  sib({ key: 'finish:base1-4:unlimitedHolofoil', finishKey: 'unlimitedHolofoil' }),
  sib({
    key: 'grade:base1-4:psa:10',
    kind: 'grade',
    finishKey: '1stEditionHolofoil',
    graded: { grader: 'psa', grade: '10' } as Sibling['graded'],
  }),
  sib({ key: 'print:base2-4', kind: 'print', card: card('base2-4') }),
];

describe('selectedFrameKey', () => {
  it('follows the finish on screen, not the first frame', () => {
    expect(selectedFrameKey(family, 'base1-4', 'unlimitedHolofoil')).toBe(
      'finish:base1-4:unlimitedHolofoil'
    );
  });

  it('never selects a graded holder or another print for the print on screen', () => {
    expect(selectedFrameKey(family, 'base1-4', 'unknownFinish')).toBe(
      'finish:base1-4:1stEditionHolofoil'
    );
  });

  it('selects a One Piece print by its own card id', () => {
    const op = [sib({ key: 'print:OP05-119', kind: 'print', card: card('OP05-119') })];
    expect(selectedFrameKey(op, 'OP05-119', null)).toBe('print:OP05-119');
  });
});

describe('pickFor', () => {
  it('a finish of this print swaps the finish', () => {
    expect(pickFor(family[1], 'base1-4')).toEqual({
      kind: 'finish',
      finishKey: 'unlimitedHolofoil',
    });
  });

  it('a graded holder opens its sales', () => {
    expect(pickFor(family[2], 'base1-4')).toEqual({ kind: 'grade', grader: 'psa', grade: '10' });
  });

  it('another print opens its own research', () => {
    expect(pickFor(family[3], 'base1-4')).toEqual({ kind: 'print', cardId: 'base2-4' });
  });
});
