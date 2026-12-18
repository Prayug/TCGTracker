import type { Sibling } from '../print-family';

/** The frame on the sheet that is the print on screen. */
export function selectedFrameKey(
  siblings: Sibling[],
  cardId: string,
  finishKey: string | null
): string | null {
  const own = siblings.filter((s) => s.card.id === cardId && s.kind !== 'grade');
  const match =
    own.find((s) => s.kind === 'finish' && s.finishKey === finishKey) ??
    own.find((s) => s.kind === 'print') ??
    own[0];
  return match?.key ?? null;
}

export type SheetPick =
  | { kind: 'finish'; finishKey: string }
  | { kind: 'print'; cardId: string }
  | { kind: 'grade'; grader: string; grade: string };

/** What choosing a frame means on the research page. */
export function pickFor(s: Sibling, cardId: string): SheetPick | null {
  if (s.kind === 'grade' && s.graded) {
    return { kind: 'grade', grader: s.graded.grader, grade: String(s.graded.grade) };
  }
  if (s.card.id !== cardId) return { kind: 'print', cardId: s.card.id };
  if (s.kind === 'finish' && s.finishKey) return { kind: 'finish', finishKey: s.finishKey };
  return null;
}
