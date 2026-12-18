/**
 * The two pack simulators, named the same way wherever they are listed: the
 * page strip, the command palette and each page's own header.
 *
 * Play-money packs exist for both games and follow the selected one. The set
 * simulator only opens One Piece sets, so it is offered only while One Piece
 * is the selected game.
 */

export const SET_SIMULATOR_LABEL = 'One Piece set simulator';

export function playMoneyPacksLabel(isOnePiece: boolean): string {
  return `${isOnePiece ? 'One Piece' : 'Pokémon'} play-money packs`;
}

export interface PackNavCommand {
  label: string;
  to: string;
  /** Extra words the command palette matches on. */
  keywords: string;
}

/** The simulators the command palette offers for the selected game. */
export function packNavCommands(isOnePiece: boolean): PackNavCommand[] {
  const commands: PackNavCommand[] = [
    {
      label: playMoneyPacksLabel(isOnePiece),
      to: '/packs',
      keywords: 'packs pack shop play money tiered brackets rip simulator open /packs',
    },
  ];
  if (isOnePiece) {
    commands.push({
      label: SET_SIMULATOR_LABEL,
      to: '/open',
      keywords: 'packs booster box case rip simulator open one piece /open',
    });
  }
  return commands;
}
