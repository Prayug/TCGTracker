import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { GameProvider } from '../../../contexts/GameContext';
import { PackModeNav } from '../components/PackModeNav';
import { packNavCommands, playMoneyPacksLabel, SET_SIMULATOR_LABEL } from '../packNav';

describe('the simulators the command palette offers', () => {
  it('offers only Pokémon play-money packs while Pokémon is selected', () => {
    const commands = packNavCommands(false);

    expect(commands.map((command) => [command.label, command.to])).toEqual([
      ['Pokémon play-money packs', '/packs'],
    ]);
    // Nothing under Pokémon leads to the One Piece simulator, by route or by name.
    expect(commands.some((command) => command.to === '/open')).toBe(false);
    expect(commands.some((command) => /one piece/i.test(command.label))).toBe(false);
  });

  it('offers both simulators, each under its own name, while One Piece is selected', () => {
    const commands = packNavCommands(true);

    expect(commands.map((command) => [command.label, command.to])).toEqual([
      ['One Piece play-money packs', '/packs'],
      ['One Piece set simulator', '/open'],
    ]);
    expect(commands.some((command) => /pok[eé]mon/i.test(command.label))).toBe(false);
  });

  it('never gives the two simulators the same name or the same route', () => {
    for (const isOnePiece of [false, true]) {
      const commands = packNavCommands(isOnePiece);
      expect(new Set(commands.map((command) => command.label)).size).toBe(commands.length);
      expect(new Set(commands.map((command) => command.to)).size).toBe(commands.length);
    }
  });

  it('can be found by the words people type for either simulator', () => {
    const matches = (isOnePiece: boolean, word: string) =>
      packNavCommands(isOnePiece)
        .filter((command) => `${command.label} ${command.keywords}`.toLowerCase().includes(word))
        .map((command) => command.to);

    expect(matches(false, 'open')).toEqual(['/packs']);
    expect(matches(false, 'booster')).toEqual([]);
    expect(matches(true, 'booster')).toEqual(['/open']);
    expect(matches(true, 'play money')).toEqual(['/packs']);
    expect(matches(true, 'simulator')).toEqual(['/packs', '/open']);
  });
});

describe('the simulator strip on both pages', () => {
  beforeEach(() => localStorage.clear());

  function renderStrip(game: 'pokemon' | 'onepiece', path: string) {
    localStorage.setItem('tcgtracker_game', game);
    render(
      <MemoryRouter initialEntries={[path]}>
        <GameProvider>
          <PackModeNav />
        </GameProvider>
      </MemoryRouter>
    );
    return screen.getByRole('navigation', { name: 'Pack simulators' });
  }

  it('names the play-money packs for the selected game and marks the current page', () => {
    renderStrip('pokemon', '/packs');
    const packs = screen.getByRole('link', { name: /Pokémon play-money packs/ });
    const simulator = screen.getByRole('link', { name: new RegExp(SET_SIMULATOR_LABEL) });

    expect(packs).toHaveAttribute('href', '/packs');
    expect(packs).toHaveAttribute('aria-current', 'page');
    expect(simulator).toHaveAttribute('href', '/open');
    expect(simulator).not.toHaveAttribute('aria-current');
    // What each one is, not just its name.
    expect(packs).toHaveTextContent('value brackets');
    expect(simulator).toHaveTextContent('boosters, boxes, cases');
  });

  it('follows the game: One Piece packs beside the One Piece set simulator', () => {
    const nav = renderStrip('onepiece', '/open');

    expect(screen.getByRole('link', { name: /One Piece play-money packs/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: new RegExp(SET_SIMULATOR_LABEL) })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(nav).not.toHaveTextContent('Pokémon');
  });

  it('uses the same names as the palette', () => {
    expect(playMoneyPacksLabel(false)).toBe(packNavCommands(false)[0].label);
    expect(playMoneyPacksLabel(true)).toBe(packNavCommands(true)[0].label);
    expect(SET_SIMULATOR_LABEL).toBe(packNavCommands(true)[1].label);
  });
});
