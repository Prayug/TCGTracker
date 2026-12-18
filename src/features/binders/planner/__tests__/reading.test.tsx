import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlanConstraints, PlannerOptions, PlanRequest, PlanResponse } from '../types';

const options: PlannerOptions = {
  pockets: [4, 9, 12],
  palette: ['red', 'blue'],
  treatments: ['holo', 'full_art', 'alt_art', 'secret', 'rainbow', 'parallel', 'leader'],
  pokemonTypes: ['Water'],
  onePieceColours: ['Red'],
  sets: [
    { id: 'swsh7', name: 'Evolving Skies', game: 'pokemon' },
    { id: 'OP-05', name: 'Awakening of the New Era', game: 'onepiece' },
    { id: 'OP-01', name: 'Romance Dawn', game: 'onepiece' },
  ],
  crews: ['Straw Hat Crew', 'Navy'],
};

const constraints: PlanConstraints = {
  version: 1,
  game: 'onepiece',
  language: null,
  pockets: 9,
  budgetCents: 6000,
  maxCardCents: null,
  palette: ['red'],
  types: [],
  characters: [],
  crews: [],
  sets: [],
  excludeSets: [],
  treatments: [],
  bans: [],
  pins: [],
  duplicates: 'none',
  ownership: 'owned_first',
  missingPrice: 'exclude',
  order: 'best_fit',
};

const responseFor = (c: PlanConstraints): PlanResponse =>
  ({
    interpretation: {
      constraints: c,
      items: [{ field: 'game', phrase: 'one piece', value: 'onepiece', label: 'One Piece' }],
      ignored: [],
      openLocks: [],
    },
    plan: {
      version: 1,
      constraints: c,
      pockets: [],
      subtotals: { pockets: 9, filled: 0, empty: 9 },
      basis: { cutoffDay: '2026-12-18', label: 'Market mark' },
      explanation: {
        feasible: true,
        binding: null,
        message: '',
        emptyPockets: [],
        relaxations: [],
      },
      score: { algorithm: 'greedy' },
      excluded: [],
      candidatesConsidered: 0,
    },
    alternates: [],
    comparison: null,
  }) as unknown as PlanResponse;

const plan = vi.fn(async (request: PlanRequest) =>
  responseFor((request.constraints as PlanConstraints | undefined) ?? constraints)
);

vi.mock('../api', () => ({
  plannerApi: {
    options: vi.fn(async () => options),
    plan: (request: PlanRequest) => plan(request),
    list: vi.fn(async () => ({ plans: [] })),
  },
}));
vi.mock('../../../vault/sync', () => ({ vaultClient: { getLots: () => [] } }));
vi.mock('../../../../hooks/useAuth', () => ({ useAuth: () => ({ user: null }) }));

const { BinderPlanner } = await import('../../components/BinderPlanner');
const { plannerActions, resetPlannerSession } = await import('../session');

describe('the planner reading', () => {
  beforeEach(async () => {
    resetPlannerSession();
    plan.mockClear();
    await plannerActions.fetchOptions();
    await plannerActions.planFromPrompt('A one piece page in red, under $60');
  });
  afterEach(() => {
    cleanup();
    resetPlannerSession();
  });

  it('offers the art, sets and crews the catalog carries, and plans with what was picked', async () => {
    render(
      <BinderPlanner
        loading={false}
        error={null}
        plan={null}
        constraintOptions={options}
        generatePlan={async () => null}
        fetchConstraints={async () => options}
        clearError={() => undefined}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change budget, palette and rules' }));

    // One Piece art: parallels, not the Pokémon-only treatments.
    const art = screen.getByRole('group', { name: 'Art' });
    expect(Array.from(art.querySelectorAll('button')).map((b) => b.textContent)).toEqual([
      'Parallel art',
      'Secret rare',
      'Leader',
      'Holo',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Parallel art' }));

    // Only this game's sets are offered; a picked set shows by name and can be removed.
    const sets = screen.getByRole('combobox', { name: 'Only these sets' }) as HTMLSelectElement;
    expect(Array.from(sets.options).map((o) => o.value)).toEqual(['', 'OP-05', 'OP-01']);
    fireEvent.change(sets, { target: { value: 'OP-05' } });
    expect(screen.getByRole('button', { name: 'Remove Awakening of the New Era' })).toBeTruthy();

    fireEvent.change(screen.getByRole('combobox', { name: 'Crew' }), {
      target: { value: 'Straw Hat Crew' },
    });
    expect(screen.getByRole('button', { name: 'Remove Straw Hat Crew' })).toBeTruthy();

    // Leaving a card out becomes a ban; the same name twice is kept once.
    const leaveOut = screen.getByLabelText('Leave out a card or character');
    fireEvent.change(leaveOut, { target: { value: 'Rob Lucci' } });
    fireEvent.keyDown(leaveOut, { key: 'Enter' });
    fireEvent.change(leaveOut, { target: { value: 'rob lucci ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Leave out' }));
    expect(screen.getByRole('button', { name: 'Remove Rob Lucci' })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Plan with these settings' }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(plan).toHaveBeenCalledTimes(2);
    // The new reading keeps the settings open, as the person left them.
    expect(screen.getByRole('button', { name: 'Hide the settings' })).toBeTruthy();
    expect(plan.mock.calls[1][0].constraints).toMatchObject({
      game: 'onepiece',
      treatments: ['parallel'],
      sets: ['OP-05'],
      crews: ['Straw Hat Crew'],
      bans: ['Rob Lucci'],
      budgetCents: 6000,
    });
  });
});

const { GameProvider } = await import('../../../../contexts/GameContext');

describe('the planner game', () => {
  const renderIn = (game: 'pokemon' | 'onepiece') => {
    localStorage.setItem('tcgtracker_game', game);
    return render(
      <GameProvider>
        <BinderPlanner
          loading={false}
          error={null}
          plan={null}
          constraintOptions={options}
          generatePlan={async () => null}
          fetchConstraints={async () => options}
          clearError={() => undefined}
        />
      </GameProvider>
    );
  };
  const pressedGame = () =>
    screen.getByRole('group', { name: 'Game' }).querySelector('[aria-pressed="true"]')?.textContent;

  afterEach(() => {
    cleanup();
    resetPlannerSession();
    localStorage.removeItem('tcgtracker_game');
  });

  it('starts a fresh planner in the game the app is showing', () => {
    resetPlannerSession();
    renderIn('onepiece');
    expect(pressedGame()).toBe('One Piece');
  });

  it('keeps the game of a page already being described', () => {
    resetPlannerSession();
    plannerActions.setGame('pokemon');
    plannerActions.setPrompt('Umbreon page');
    renderIn('onepiece');
    expect(pressedGame()).toBe('Pokémon');
  });
});
