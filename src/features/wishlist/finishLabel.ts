import { finishName } from '../vault/lots/lotModel';

/**
 * How a want's finish reads. A One Piece catalog id is already one printing,
 * so a One Piece want without a finish needs no finish words at all (null);
 * a Pokemon want without one applies to any finish of the card.
 */
export function finishLabel(
  game: 'pokemon' | 'onepiece',
  finish: string | null | undefined
): string | null {
  if (finish) return finishName(finish);
  return game === 'onepiece' ? null : 'Any finish';
}
