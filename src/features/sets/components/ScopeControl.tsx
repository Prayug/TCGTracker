import { useId } from 'react';
import { cn } from '@/lib/utils';
import {
  MASTER_SCOPE,
  NUMBERED_SCOPE,
  customScope,
  describeScopeSlots,
  roleLabel,
  type ScopeKind,
  type ScopeSummary,
  type SetScope,
  type SlotRole,
} from '../scope/setScope';

const KINDS: { kind: ScopeKind; label: string; short: string }[] = [
  { kind: 'numbered', label: 'Numbered checklist', short: 'Numbered' },
  { kind: 'master', label: 'Master set', short: 'Master' },
  { kind: 'custom', label: 'Custom', short: 'Custom' },
];

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Which slots the page counts. One control; every figure, chart and export
 * below it follows the choice, and the choice lives in the URL.
 */
export function ScopeControl({
  scope,
  summary,
  roleCounts,
  rarities,
  onChange,
  unit = 'finish',
}: {
  scope: SetScope;
  /** Summary under the current scope. */
  summary: ScopeSummary;
  /** Slots the catalog has per role, for the custom picker. */
  roleCounts: Partial<Record<SlotRole, number>>;
  rarities: string[];
  onChange: (next: SetScope) => void;
  /** What tells copies of one card apart: a Pokemon finish, a One Piece print. */
  unit?: 'finish' | 'print';
}) {
  const id = useId();
  const roles = (Object.keys(roleCounts) as SlotRole[]).filter((r) => (roleCounts[r] ?? 0) > 0);

  const pick = (kind: ScopeKind) => {
    if (kind === scope.kind) return;
    if (kind === 'numbered') onChange(NUMBERED_SCOPE);
    else if (kind === 'master') onChange(MASTER_SCOPE);
    // Start a custom scope from what is on screen, so nothing jumps.
    else onChange(customScope(scope.roles, scope.rarities));
  };

  const toggleRole = (role: SlotRole) => {
    const next = scope.roles.includes(role)
      ? scope.roles.filter((r) => r !== role)
      : [...scope.roles, role];
    if (next.length === 0) return;
    onChange(customScope(next, scope.rarities));
  };

  const toggleRarity = (rarity: string) => {
    const current = scope.rarities ?? [];
    const next = current.includes(rarity)
      ? current.filter((r) => r !== rarity)
      : [...current, rarity];
    onChange(customScope(scope.roles, next.length > 0 ? next : null));
  };

  const matching =
    summary.matching === 'any-print'
      ? `Any ${unit} of a card fills its slot.`
      : `Each copy fills only the slot of its own ${unit}.`;

  return (
    <section aria-labelledby={`${id}-h`} className="border-y border-rule py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id={`${id}-h`} className="text-h3 text-ink-primary">
          Scope
        </h2>
        <div className="segmented" role="radiogroup" aria-labelledby={`${id}-h`}>
          {KINDS.map((k) => (
            <button
              key={k.kind}
              type="button"
              role="radio"
              aria-checked={scope.kind === k.kind}
              onClick={() => pick(k.kind)}
            >
              <span className="sm:hidden">{k.short}</span>
              <span className="hidden sm:inline">{k.label}</span>
            </button>
          ))}
        </div>
        <p className="min-w-0 text-meta text-ink-muted" data-testid="scope-line">
          <span className="font-mono tabular-nums text-ink-secondary">{summary.required}</span>{' '}
          {summary.required === 1 ? 'slot' : 'slots'}
          {summary.required > 0 ? `: ${describeScopeSlots(summary)}. ${matching}` : '.'}
        </p>
      </div>

      {scope.kind === 'custom' ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:gap-x-8">
          <fieldset>
            <legend className="text-meta text-ink-muted">Count</legend>
            <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1.5">
              {roles.map((role) => {
                const checked = scope.roles.includes(role);
                const only = checked && scope.roles.length === 1;
                return (
                  <label
                    key={role}
                    className={cn(
                      'inline-flex min-h-11 items-center gap-1.5 text-[13px] sm:min-h-0',
                      only ? 'text-ink-muted' : 'text-ink-primary'
                    )}
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 accent-[color:var(--accent)]"
                      checked={checked}
                      disabled={only}
                      onChange={() => toggleRole(role)}
                    />
                    {sentenceCase(roleLabel(role))}
                    <span className="font-mono text-[12px] tabular-nums text-ink-muted">
                      {roleCounts[role]}
                    </span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          {rarities.length > 1 ? (
            <fieldset className="min-w-0">
              <legend className="text-meta text-ink-muted">
                Rarity{scope.rarities ? '' : ' (all)'}
              </legend>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {rarities.map((rarity) => {
                  const on = scope.rarities?.includes(rarity) ?? false;
                  return (
                    <button
                      key={rarity}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggleRarity(rarity)}
                      className={cn(
                        // filter-chip: 44 px tall on a phone or touch screen.
                        'filter-chip h-7 rounded-full border px-2.5 text-[12.5px]',
                        on
                          ? 'border-ink-primary bg-ink-primary text-surface-base'
                          : 'border-border-strong text-ink-secondary hover:text-ink-primary'
                      )}
                    >
                      {rarity}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
