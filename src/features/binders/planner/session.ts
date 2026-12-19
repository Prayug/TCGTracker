import { useSyncExternalStore } from 'react';
import { vaultClient } from '../../vault/sync';
import { plannerApi } from './api';
import { summarizePockets } from './subtotals';
import type {
  Interpretation,
  PlanConstraints,
  PlannerGame,
  PlannerOptions,
  PlannerPlan,
  PlanRequest,
  PlanResponse,
  PlanResult,
  PlanVerification,
  SavedPlan,
} from './types';

/**
 * One planner session shared by the prompt panel and the page review, so
 * both act on the same constraints and plan whichever component owns the
 * layout. Kept in memory for the browser session.
 */

export interface PlannerState {
  prompt: string;
  game: PlannerGame;
  interpretation: Interpretation | null;
  constraints: PlanConstraints | null;
  openLocks: number[];
  plan: PlannerPlan | null;
  alternates: PlannerPlan[];
  comparison: PlanResponse['comparison'];
  loading: boolean;
  saving: boolean;
  error: string | null;
  options: PlannerOptions | null;
  lastSaved: { plan: SavedPlan; verification: PlanVerification } | null;
}

const INITIAL: PlannerState = {
  prompt: '',
  game: 'pokemon',
  interpretation: null,
  constraints: null,
  openLocks: [],
  plan: null,
  alternates: [],
  comparison: null,
  loading: false,
  saving: false,
  error: null,
  options: null,
  lastSaved: null,
};

let state: PlannerState = INITIAL;
const listeners = new Set<() => void>();
const set = (patch: Partial<PlannerState>) => {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const withSlots = (plan: PlanResult): PlannerPlan => ({
  ...plan,
  filledSlots: plan.subtotals.filled,
  totalSlots: plan.subtotals.pockets,
});

/** Guest copies from this device's vault; a signed-in owner's lots are read on the server. */
function localLots(game: PlannerGame) {
  try {
    return vaultClient
      .getLots(game)
      .filter((lot) => lot.quantity > 0)
      .slice(0, 2000)
      .map((lot) => ({ lotId: lot.lotId, cardId: lot.cardId, quantity: lot.quantity }));
  } catch {
    return [];
  }
}

let requestSeq = 0;
let optionsRequest: Promise<PlannerOptions | null> | null = null;

async function run(request: PlanRequest): Promise<PlanResponse | null> {
  const seq = ++requestSeq;
  set({ loading: true, error: null });
  try {
    const game = request.constraints?.game ?? request.game ?? state.game;
    const response = await plannerApi.plan({ alternates: 2, owned: localLots(game), ...request });
    if (seq !== requestSeq) return null;
    const constraints = response.plan.constraints;
    set({
      loading: false,
      plan: withSlots(response.plan),
      alternates: response.alternates.map(withSlots),
      comparison: response.comparison,
      constraints,
      game: constraints.game,
      interpretation: response.interpretation ?? state.interpretation,
      openLocks: request.openLocks ?? response.interpretation?.openLocks ?? state.openLocks,
    });
    return response;
  } catch (err) {
    if (seq === requestSeq) {
      set({
        loading: false,
        error: err instanceof Error ? err.message : 'The planner could not finish',
      });
    }
    return null;
  }
}

/** Pins every locked pocket so a re-plan keeps it. */
function pinsFrom(plan: PlannerPlan) {
  return plan.pockets
    .filter((p) => p.locked && p.cardId)
    .map((p) => ({
      pocket: p.pocket,
      cardId: p.cardId as string,
      lotId: p.kind === 'owned' ? p.lotId : null,
    }));
}

export const plannerActions = {
  setPrompt(prompt: string) {
    set({ prompt, error: null });
  },
  setGame(game: PlannerGame) {
    set({ game });
  },
  clearError() {
    set({ error: null });
  },
  fetchOptions(): Promise<PlannerOptions | null> {
    if (state.options) return Promise.resolve(state.options);
    optionsRequest ??= plannerApi
      .options()
      .then((options) => {
        set({ options });
        return options;
      })
      .catch(() => null)
      .finally(() => {
        optionsRequest = null;
      });
    return optionsRequest;
  },
  /** Reads the prompt and plans in one step; the reading is shown for editing. */
  async planFromPrompt(prompt?: string) {
    const text = (prompt ?? state.prompt).trim();
    if (!text) return null;
    set({ prompt: text, interpretation: null });
    const response = await run({ prompt: text, game: state.game });
    return response ? withSlots(response.plan) : null;
  },
  /** Re-plans with edited constraints, keeping locked pockets. */
  async replan(patch: Partial<PlanConstraints> = {}, extra: Partial<PlanRequest> = {}) {
    if (!state.constraints) return null;
    const pins = state.plan ? pinsFrom(state.plan) : state.constraints.pins;
    const pockets = patch.pockets ?? state.constraints.pockets;
    const constraints: PlanConstraints = {
      ...state.constraints,
      pins: pins.filter((pin) => pin.pocket < pockets),
      ...patch,
    };
    const response = await run({ constraints, openLocks: [], ...extra });
    return response ? withSlots(response.plan) : null;
  },
  /** Locks or unlocks a pocket without changing the page. */
  toggleLock(pocket: number) {
    const plan = state.plan;
    if (!plan) return;
    const target = plan.pockets[pocket];
    if (!target || target.kind === 'empty') return;
    const pockets = plan.pockets.map((p) =>
      p.pocket === pocket ? { ...p, locked: !p.locked } : p
    );
    const next: PlannerPlan = withSlots({
      ...plan,
      pockets,
      subtotals: summarizePockets(pockets, plan.constraints.budgetCents),
    });
    const constraints = { ...plan.constraints, pins: pinsFrom(next) };
    set({ plan: { ...next, constraints }, constraints });
  },
  /** New picks for every unlocked pocket, under the same rules. */
  async reroll() {
    const plan = state.plan;
    if (!plan) return null;
    const avoid = plan.pockets
      .filter((p) => p.kind === 'planned' && !p.locked && p.cardId)
      .map((p) => p.cardId as string);
    return plannerActions.replan({}, { avoid });
  },
  async cheaper() {
    return plannerActions.replan({}, { mode: 'cheaper' });
  },
  useAlternate(index: number) {
    const chosen = state.alternates[index];
    if (!chosen || !state.plan) return;
    const rest = state.alternates.filter((_, i) => i !== index);
    set({
      plan: chosen,
      alternates: [state.plan, ...rest],
      constraints: chosen.constraints,
      comparison: null,
    });
  },
  async save(name: string) {
    const plan = state.plan;
    if (!plan) return null;
    set({ saving: true, error: null });
    try {
      const saved = await plannerApi.save(name, state.prompt, plan);
      set({ saving: false, lastSaved: { plan: saved.plan, verification: saved.verification } });
      return saved;
    } catch (err) {
      set({ saving: false, error: err instanceof Error ? err.message : 'The plan was not saved' });
      return null;
    }
  },
  reset() {
    requestSeq += 1;
    set({ ...INITIAL, options: state.options });
  },
};

export function usePlannerSession(): PlannerState & typeof plannerActions {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  return { ...snapshot, ...plannerActions };
}

/** Test hook. */
export function resetPlannerSession(): void {
  requestSeq += 1;
  state = INITIAL;
  listeners.forEach((listener) => listener());
}
