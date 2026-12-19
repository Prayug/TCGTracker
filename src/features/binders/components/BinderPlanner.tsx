import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { MoneyField } from '../../../components/exchange/Fields';
import { parseMoney } from '../../../components/exchange/rangeMath';
import { useAuth } from '../../../hooks/useAuth';
import { useGame } from '../../../contexts/GameContext';
import { usePlannerSession } from '../planner/session';
import { plannerApi } from '../planner/api';
import { formatCents, formatDay } from '../planner/subtotals';
import type {
  PaletteColour,
  PlanConstraints,
  PlannerOptions,
  PlannerPlan,
  PlanVerification,
  SavedPlan,
  Treatment,
} from '../planner/types';

interface BinderPlannerProps {
  loading: boolean;
  error: string | null;
  plan: PlannerPlan | null;
  constraintOptions: PlannerOptions | null;
  generatePlan: (prompt?: string) => Promise<PlannerPlan | null>;
  fetchConstraints: () => Promise<PlannerOptions | null>;
  clearError: () => void;
}

const PALETTE: PaletteColour[] = [
  'blue',
  'dark',
  'red',
  'green',
  'yellow',
  'purple',
  'pink',
  'grey',
  'brown',
  'white',
  'gold',
];
const COLOUR_LABEL: Record<PaletteColour, string> = {
  blue: 'Blue',
  dark: 'Dark',
  red: 'Red',
  green: 'Green',
  yellow: 'Yellow',
  purple: 'Purple',
  pink: 'Pink',
  grey: 'Grey',
  brown: 'Brown',
  white: 'White',
  gold: 'Gold',
};
const ONE_PIECE_PALETTE: PaletteColour[] = ['red', 'green', 'blue', 'purple', 'dark', 'yellow'];
/** The art treatments each catalog can tell apart (One Piece marks alternate arts as parallels). */
const TREATMENTS_FOR: Record<'pokemon' | 'onepiece', Treatment[]> = {
  pokemon: ['holo', 'full_art', 'alt_art', 'secret', 'rainbow'],
  onepiece: ['parallel', 'secret', 'leader', 'holo'],
};
const TREATMENT_LABEL: Record<Treatment, string> = {
  holo: 'Holo',
  full_art: 'Full art',
  alt_art: 'Alternate art',
  secret: 'Secret rare',
  rainbow: 'Rainbow',
  parallel: 'Parallel art',
  leader: 'Leader',
};
const chipClass = (on: boolean) =>
  `filter-chip h-8 rounded-full border px-3 text-[13px] font-medium ${
    on
      ? 'border-ink-primary bg-ink-primary text-surface-base'
      : 'border-border-strong text-ink-secondary hover:border-ink-muted hover:text-ink-primary'
  }`;

const centsText = (cents: number | null) => (cents == null ? '' : (cents / 100).toFixed(2));

/**
 * Describe a page in words, see exactly how it was read, and edit any part of
 * that reading before planning again. The reading is deterministic: the
 * same words always give the same constraints.
 */
export const BinderPlanner: React.FC<BinderPlannerProps> = ({
  loading,
  error,
  plan,
  generatePlan,
  fetchConstraints,
  clearError,
}) => {
  const session = usePlannerSession();
  const { user } = useAuth();
  const { game: appGame } = useGame();
  const { setGame: setSessionGame } = session;
  const untouched = useRef(true);
  untouched.current = !session.plan && !session.prompt;
  // Wide screens show the settings at once; on a phone they fold under one line so the
  // page stays close. Held here so the fold stays as the person left it across re-plans.
  const [settingsOpen, setSettingsOpen] = useState(
    () => typeof window !== 'undefined' && !!window.matchMedia?.('(min-width: 1024px)').matches
  );

  useEffect(() => {
    void fetchConstraints();
  }, [fetchConstraints]);

  // A fresh planner starts in the game the app is showing; once a page is
  // described or planned, the person's own choice stands.
  useEffect(() => {
    if (untouched.current) setSessionGame(appGame);
  }, [appGame, setSessionGame]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    void generatePlan(session.prompt);
  };

  return (
    <div className="space-y-6">
      <header>
        <h2 className="font-display text-[26px] leading-tight text-ink-primary">
          Describe the page
        </h2>
        <p className="mt-1 text-[13px] text-ink-muted">
          Real catalog prints at today’s market mark. Your own copies go in first.
        </p>
      </header>

      <form onSubmit={submit} className="space-y-3">
        <div className="segmented" role="group" aria-label="Game">
          {(['pokemon', 'onepiece'] as const).map((game) => (
            <button
              key={game}
              type="button"
              aria-pressed={session.game === game}
              onClick={() => session.setGame(game)}
            >
              {game === 'pokemon' ? 'Pokémon' : 'One Piece'}
            </button>
          ))}
        </div>
        <label className="block" htmlFor="binder-prompt">
          <span className="mb-1 block text-[13px] font-medium text-ink-secondary">
            What should the page look like?
          </span>
          <textarea
            id="binder-prompt"
            value={session.prompt}
            onChange={(e) => {
              session.setPrompt(e.target.value);
              clearError();
            }}
            placeholder="A $75 nine-pocket dark-blue page with a locked centre, no duplicates"
            className="input min-h-[5.5rem] py-2 text-[15px]"
            rows={3}
          />
        </label>
        <button
          type="submit"
          disabled={loading || !session.prompt.trim()}
          className="btn-primary h-11"
        >
          {loading ? 'Planning…' : plan ? 'Plan again from the words' : 'Plan the page'}
        </button>
      </form>

      {error ? (
        <p
          className="border-l-2 border-loss bg-loss-muted px-3 py-2 text-[13px] text-ink-primary"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {session.constraints ? (
        <Reading
          key={JSON.stringify(session.constraints)}
          constraints={session.constraints}
          loading={loading}
          open={settingsOpen}
          onToggle={() => setSettingsOpen((v) => !v)}
        />
      ) : null}

      {user ? <SavedPlans lastSavedId={session.lastSaved?.plan.id ?? null} /> : null}
    </div>
  );
};

/** What the words became, every part editable. */
const Reading: React.FC<{
  constraints: PlanConstraints;
  loading: boolean;
  open: boolean;
  onToggle: () => void;
}> = ({ constraints, loading, open, onToggle }) => {
  const session = usePlannerSession();
  const [draft, setDraft] = useState<PlanConstraints>(constraints);
  const [budgetText, setBudgetText] = useState(centsText(constraints.budgetCents));
  const [capText, setCapText] = useState(centsText(constraints.maxCardCents));
  const [banText, setBanText] = useState('');
  const items = session.interpretation?.items ?? [];
  const ignored = session.interpretation?.ignored ?? [];
  const palette = draft.game === 'onepiece' ? ONE_PIECE_PALETTE : PALETTE;
  const treatments = [
    ...TREATMENTS_FOR[draft.game],
    ...draft.treatments.filter((t) => !TREATMENTS_FOR[draft.game].includes(t)),
  ];
  const gameSets = (session.options?.sets ?? []).filter((set) => set.game === draft.game);
  const setName = (id: string) => gameSets.find((set) => set.id === id)?.name ?? id;
  const crews = draft.game === 'onepiece' ? (session.options?.crews ?? []) : [];
  const draftCrews = draft.crews ?? [];

  const budgetCents = budgetText.trim() === '' ? null : parseMoney(budgetText);
  const capCents = capText.trim() === '' ? null : parseMoney(capText);
  const budgetInvalid = budgetText.trim() !== '' && budgetCents == null;
  const capInvalid = capText.trim() !== '' && capCents == null;

  const changed = useMemo(
    () =>
      JSON.stringify({ ...draft, budgetCents, maxCardCents: capCents }) !==
      JSON.stringify(constraints),
    [draft, budgetCents, capCents, constraints]
  );

  const patch = (p: Partial<PlanConstraints>) => setDraft((d) => ({ ...d, ...p }));
  const toggleColour = (colour: PaletteColour) =>
    patch({
      palette: draft.palette.includes(colour)
        ? draft.palette.filter((c) => c !== colour)
        : [...draft.palette, colour].slice(0, 6),
    });

  /** A ban matches a card id, a character ("Garbodor") or a full card name ("Garbodor VMAX"). */
  const addBan = () => {
    const value = banText.trim();
    setBanText('');
    if (!value || draft.bans.some((b) => b.toLowerCase() === value.toLowerCase())) return;
    patch({ bans: [...draft.bans, value].slice(0, 200) });
  };

  const toggleTreatment = (treatment: Treatment) =>
    patch({
      treatments: draft.treatments.includes(treatment)
        ? draft.treatments.filter((t) => t !== treatment)
        : [...draft.treatments, treatment],
    });

  const apply = () => {
    if (budgetInvalid || capInvalid) return;
    void session.replan({ ...draft, budgetCents, maxCardCents: capCents, pins: draft.pins });
  };

  const removable = (
    field: 'characters' | 'crews' | 'sets' | 'types' | 'bans',
    label: string,
    display: (value: string) => string = (value) => value.replace(/_/g, ' ')
  ) =>
    draft[field]?.length ? (
      <div>
        <span className="text-meta text-ink-secondary">{label}</span>
        <ul className="mt-1 flex flex-wrap gap-1.5">
          {(draft[field] as string[]).map((value) => (
            <li key={value}>
              <button
                type="button"
                onClick={() =>
                  patch({ [field]: (draft[field] as string[]).filter((v) => v !== value) })
                }
                className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-border-strong px-3 text-[13px] text-ink-primary hover:border-ink-muted"
                aria-label={`Remove ${display(value)}`}
              >
                {display(value)}
                <X className="h-3.5 w-3.5 text-ink-muted" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <section aria-labelledby="planner-reading" className="space-y-4 border-t border-rule pt-4">
      <div>
        <h3 id="planner-reading" className="text-[17px] font-semibold text-ink-primary">
          How it was read
        </h3>
        {items.length ? (
          <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-ink-secondary">
            {items.map((item, i) => (
              <li key={`${item.field}-${i}`}>
                <span className="text-ink-primary">{item.label}</span>
                <span className="text-ink-muted"> from “{item.phrase}”</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[13px] text-ink-muted">Planned from the settings below.</p>
        )}
        {ignored.length ? (
          <p className="mt-2 text-[12.5px] text-ink-muted">
            Not used: {ignored.join(', ')}. Rephrase, or set it below.
          </p>
        ) : null}
      </div>

      <p className="text-[13px] text-ink-secondary">{summaryOf(constraints)}</p>
      <button
        type="button"
        className="btn-secondary min-h-[44px] sm:min-h-0"
        aria-expanded={open}
        aria-controls="planner-settings"
        onClick={onToggle}
      >
        {open ? 'Hide the settings' : 'Change budget, palette and rules'}
      </button>

      {open ? (
        <div id="planner-settings" className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <MoneyField
              label="Budget for the page"
              value={budgetText}
              onChange={setBudgetText}
              placeholder="No limit"
              invalid={budgetInvalid}
              hint={budgetInvalid ? 'Enter an amount like 75 or 75.50' : undefined}
            />
            <MoneyField
              label="Most for one card"
              value={capText}
              onChange={setCapText}
              placeholder="No limit"
              invalid={capInvalid}
              hint={capInvalid ? 'Enter an amount like 20' : undefined}
            />
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-3">
            <div>
              <span className="text-meta text-ink-secondary">Pockets</span>
              <div className="segmented mt-1" role="group" aria-label="Pockets per page">
                {([4, 9, 12] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={draft.pockets === n}
                    onClick={() => patch({ pockets: n })}
                  >
                    {n === 4 ? '2×2' : n === 9 ? '3×3' : '3×4'}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <span className="text-meta text-ink-secondary">Repeats</span>
              <div className="segmented mt-1" role="group" aria-label="Repeats">
                <button
                  type="button"
                  aria-pressed={draft.duplicates === 'none'}
                  onClick={() => patch({ duplicates: 'none' })}
                >
                  No repeated print
                </button>
                <button
                  type="button"
                  aria-pressed={draft.duplicates === 'distinct_characters'}
                  onClick={() => patch({ duplicates: 'distinct_characters' })}
                >
                  Each character once
                </button>
              </div>
            </div>
            <div>
              <span className="text-meta text-ink-secondary">Your cards</span>
              <div className="segmented mt-1" role="group" aria-label="Your cards">
                {(
                  [
                    ['owned_first', 'Mine first'],
                    ['ignore', 'Buy all'],
                    ['owned_only', 'Only mine'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={draft.ownership === value}
                    onClick={() => patch({ ownership: value })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <span className="text-meta text-ink-secondary">Palette</span>
            <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Palette">
              {palette.map((colour) => (
                <button
                  key={colour}
                  type="button"
                  aria-pressed={draft.palette.includes(colour)}
                  onClick={() => toggleColour(colour)}
                  className={chipClass(draft.palette.includes(colour))}
                >
                  {COLOUR_LABEL[colour]}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[12px] text-ink-muted">
              {draft.game === 'onepiece'
                ? 'Matched on the card colour the catalog lists.'
                : 'Matched on energy type: water reads blue, darkness reads dark.'}
            </p>
          </div>

          <div>
            <span className="text-meta text-ink-secondary">Art</span>
            <div className="mt-1 flex flex-wrap gap-1.5" role="group" aria-label="Art">
              {treatments.map((treatment) => (
                <button
                  key={treatment}
                  type="button"
                  aria-pressed={draft.treatments.includes(treatment)}
                  onClick={() => toggleTreatment(treatment)}
                  className={chipClass(draft.treatments.includes(treatment))}
                >
                  {TREATMENT_LABEL[treatment]}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[12px] text-ink-muted">
              Preferred, not required: read from the rarity and print the catalog lists.
            </p>
          </div>

          {gameSets.length || (crews.length && draftCrews.length < 6) ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {gameSets.length ? (
                <label className="block text-meta text-ink-secondary">
                  Only these sets
                  <select
                    className="input mt-1 h-11"
                    value=""
                    disabled={draft.sets.length >= 12}
                    onChange={(e) => {
                      if (e.target.value) patch({ sets: [...draft.sets, e.target.value] });
                    }}
                  >
                    <option value="">{draft.sets.length ? 'Add another set' : 'Every set'}</option>
                    {gameSets
                      .filter((set) => !draft.sets.includes(set.id))
                      .map((set) => (
                        <option key={set.id} value={set.id}>
                          {set.name} · {set.id}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
              {crews.length && draftCrews.length < 6 ? (
                <label className="block text-meta text-ink-secondary">
                  Crew
                  <select
                    className="input mt-1 h-11"
                    value=""
                    onChange={(e) => {
                      if (e.target.value) patch({ crews: [...draftCrews, e.target.value] });
                    }}
                  >
                    <option value="">{draftCrews.length ? 'Add another crew' : 'Any crew'}</option>
                    {crews
                      .filter((crew) => !draftCrews.includes(crew))
                      .map((crew) => (
                        <option key={crew} value={crew}>
                          {crew}
                        </option>
                      ))}
                  </select>
                </label>
              ) : null}
            </div>
          ) : null}

          {removable('sets', 'Sets', setName)}
          {removable('crews', 'Crews')}

          <div className="grid gap-3 sm:grid-cols-2">
            {draft.game === 'pokemon' ? (
              <label className="block text-meta text-ink-secondary">
                Language
                <select
                  className="input mt-1 h-11"
                  value={draft.language ?? ''}
                  onChange={(e) =>
                    patch({ language: (e.target.value || null) as PlanConstraints['language'] })
                  }
                >
                  <option value="">English and Japanese</option>
                  <option value="en">English</option>
                  <option value="ja">Japanese</option>
                </select>
              </label>
            ) : null}
            <label className="block text-meta text-ink-secondary">
              Order on the page
              <select
                className="input mt-1 h-11"
                value={draft.order}
                onChange={(e) => patch({ order: e.target.value as PlanConstraints['order'] })}
              >
                <option value="best_fit">Best fit (strongest card in the centre)</option>
                <option value="number">Card number</option>
                <option value="price_low_high">Cheapest first</option>
                <option value="price_high_low">Most expensive first</option>
              </select>
            </label>
          </div>

          <label className="flex min-h-[44px] items-center gap-2 text-[13px] text-ink-primary">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={draft.missingPrice === 'allow_unbudgeted'}
              onChange={(e) =>
                patch({ missingPrice: e.target.checked ? 'allow_unbudgeted' : 'exclude' })
              }
            />
            Allow cards with no price (kept outside the budget, shown as unknown)
          </label>

          {removable('characters', 'Featured characters')}
          {removable('types', 'Types')}

          <div>
            <label htmlFor="planner-ban" className="text-meta text-ink-secondary">
              Leave out a card or character
            </label>
            <div className="mt-1 flex gap-2">
              <input
                id="planner-ban"
                value={banText}
                onChange={(e) => setBanText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addBan();
                  }
                }}
                placeholder="Garbodor, or Garbodor VMAX"
                className="input h-11 min-w-0 flex-1"
              />
              <button
                type="button"
                className="btn-secondary h-11"
                disabled={!banText.trim() || draft.bans.length >= 200}
                onClick={addBan}
              >
                Leave out
              </button>
            </div>
          </div>
          {removable('bans', 'Never use')}

          <button
            type="button"
            className="btn-primary h-11"
            disabled={!changed || loading || budgetInvalid || capInvalid}
            onClick={apply}
          >
            {loading ? 'Planning…' : 'Plan with these settings'}
          </button>
        </div>
      ) : null}
    </section>
  );
};

/** One line: what the planner is working to. */
function summaryOf(c: PlanConstraints): string {
  const parts = [
    c.budgetCents == null ? 'No budget' : `Budget ${formatCents(c.budgetCents)}`,
    c.pockets === 4 ? '2×2' : c.pockets === 12 ? '3×4' : '3×3',
    c.palette.length ? c.palette.map((p) => COLOUR_LABEL[p]).join(' and ') : 'any palette',
    c.duplicates === 'distinct_characters' ? 'each character once' : 'no repeated print',
    c.ownership === 'owned_first'
      ? 'your copies first'
      : c.ownership === 'owned_only'
        ? 'only your copies'
        : 'buy every card',
  ];
  if (c.maxCardCents != null) parts.push(`no card over ${formatCents(c.maxCardCents)}`);
  if (c.treatments.length)
    parts.push(c.treatments.map((t) => TREATMENT_LABEL[t].toLowerCase()).join(' or '));
  if (c.crews?.length) parts.push(c.crews.join(' or '));
  if (c.sets.length)
    parts.push(c.sets.length === 1 ? `${c.sets[0]} only` : `${c.sets.length} sets`);
  if (c.bans.length) parts.push(`${c.bans.length} left out`);
  if (c.pins.length) parts.push(`${c.pins.length} locked`);
  return parts.join(' · ');
}

interface Checked {
  plan: SavedPlan;
  verification: PlanVerification;
}

/** The last saved plans, re-read from the server with every subtotal and price checked again. */
const SavedPlans: React.FC<{ lastSavedId: number | null }> = ({ lastSavedId }) => {
  const [rows, setRows] = useState<Checked[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    plannerApi
      .list()
      .then(async ({ plans }) => {
        const checked = await Promise.all(plans.slice(0, 3).map((p) => plannerApi.load(p.id)));
        if (!cancelled) setRows(checked);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [lastSavedId]);

  if (failed)
    return (
      <p className="text-[12.5px] text-ink-muted">Saved plans could not be loaded just now.</p>
    );
  if (!rows || rows.length === 0) return null;
  return (
    <section aria-labelledby="saved-plans" className="border-t border-rule pt-4">
      <h3 id="saved-plans" className="text-[17px] font-semibold text-ink-primary">
        Saved plans, checked again
      </h3>
      <ul className="mt-2 divide-y divide-border-subtle">
        {rows.map(({ plan, verification }) => (
          <li key={plan.id} className="py-2 text-[13px]">
            <div className="flex items-baseline justify-between gap-3">
              {plan.binderId ? (
                <Link
                  to={`/binders?b=${plan.binderId}`}
                  className="truncate font-display text-[16px] text-ink-primary underline-offset-2 hover:underline"
                >
                  {plan.name}
                </Link>
              ) : (
                <span className="truncate font-display text-[16px] text-ink-primary">
                  {plan.name}
                </span>
              )}
              <span className="shrink-0 font-mono tabular-nums text-ink-primary">
                {formatCents(plan.subtotals.purchaseCents)}
              </span>
            </div>
            <p className="text-[12.5px] text-ink-muted">
              Planned at the market mark on {formatDay(plan.basis.cutoffDay)} ·{' '}
              {verification.subtotalsMatch
                ? 'every subtotal matches its pockets'
                : `${verification.mismatches.length} subtotal${verification.mismatches.length === 1 ? '' : 's'} differ`}{' '}
              ·{' '}
              {verification.pricesHeld
                ? 'prices re-resolve to the cent'
                : `${verification.priceMismatches.length} price${verification.priceMismatches.length === 1 ? '' : 's'} no longer match`}
            </p>
            {verification.today && verification.today.day !== plan.basis.cutoffDay ? (
              <p className="text-[12.5px] text-ink-secondary">
                To buy today ({formatDay(verification.today.day)}):{' '}
                <span className="font-mono tabular-nums">
                  {formatCents(verification.today.purchaseCents)}
                </span>
                {verification.today.unknownCount
                  ? ` plus ${verification.today.unknownCount} unpriced`
                  : ''}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
};
