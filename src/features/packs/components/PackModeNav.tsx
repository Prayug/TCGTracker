import React from 'react';
import { NavLink } from 'react-router-dom';
import { useGame } from '../../../contexts/GameContext';
import { cn } from '../../../lib/utils';
import { playMoneyPacksLabel, SET_SIMULATOR_LABEL } from '../packNav';

/**
 * The two simulators, named for what they are. Play-money packs are value
 * brackets priced in play money for the selected game; the set simulator opens
 * One Piece boosters, boxes and cases at community-estimated rates.
 */
export const PackModeNav: React.FC = () => {
  const { isOnePiece } = useGame();
  const item = ({ isActive }: { isActive: boolean }) =>
    cn(
      '-mb-px border-b-2 px-0.5 pb-2 text-[13.5px] transition-colors motion-reduce:transition-none',
      isActive
        ? 'border-accent font-medium text-ink-primary'
        : 'border-transparent text-ink-secondary hover:text-ink-primary'
    );
  return (
    <nav
      aria-label="Pack simulators"
      className="flex flex-wrap gap-x-6 gap-y-1 border-b border-rule"
    >
      <NavLink to="/packs" className={item}>
        {playMoneyPacksLabel(isOnePiece)}
        <span className="ml-1.5 text-[12px] font-normal text-ink-muted">value brackets</span>
      </NavLink>
      <NavLink to="/open" className={item}>
        {SET_SIMULATOR_LABEL}
        <span className="ml-1.5 text-[12px] font-normal text-ink-muted">
          boosters, boxes, cases
        </span>
      </NavLink>
    </nav>
  );
};
