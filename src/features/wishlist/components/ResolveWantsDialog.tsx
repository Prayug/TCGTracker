import { useState } from 'react';
import { Modal } from '../../../components/common/Modal';
import { finishLabel } from '../finishLabel';
import { finishName } from '../../vault/lots/lotModel';
import { formatMinor, type Want } from '../wantModel';

/**
 * Shown after a purchase was saved to the vault: offers to take the wants
 * this exact print satisfies off the list. Nothing is resolved until the
 * collector confirms, and only the wants they leave ticked.
 */
export function ResolveWantsDialog({
  bought,
  matches,
  onResolve,
  onClose,
}: {
  bought: { name: string; finish: string | null } | null;
  matches: Want[];
  onResolve: (ids: string[]) => void;
  onClose: () => void;
}) {
  // The ticks belong to one purchase (its matching wants): a different
  // purchase starts with every match ticked, from its very first render.
  const key = matches.map((m) => m.id).join('|');
  const [ticks, setTicks] = useState<{ key: string; picked: Set<string> }>(() => ({
    key,
    picked: new Set(matches.map((m) => m.id)),
  }));
  const picked = ticks.key === key ? ticks.picked : new Set(matches.map((m) => m.id));

  const open = bought != null && matches.length > 0;
  const toggle = (id: string) =>
    setTicks(() => {
      const next = new Set(picked);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { key, picked: next };
    });

  return (
    <Modal
      isOpen={open}
      onClose={onClose}
      size="small"
      ariaLabel="Take the bought print off your wishlist"
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onClose} className="btn-secondary">
            Keep on the list
          </button>
          <button
            type="button"
            onClick={() => onResolve([...picked])}
            disabled={picked.size === 0}
            className="btn-primary"
          >
            Mark {picked.size === 1 ? 'want' : `${picked.size} wants`} acquired
          </button>
        </div>
      }
    >
      {bought ? (
        <div className="space-y-3">
          <h2 className="font-display text-[20px] leading-tight text-ink-primary">
            Saved to your vault
          </h2>
          <p className="text-[14px] text-ink-secondary">
            One copy of {bought.name}
            {bought.finish ? ` (${finishName(bought.finish)})` : ''} is in your vault. These wants
            match that print. Untick any you still want another copy for.
          </p>
          <ul className="divide-y divide-rule border-y border-rule">
            {matches.map((m) => (
              <li key={m.id}>
                <label className="flex min-h-[44px] cursor-pointer items-center gap-3 py-2">
                  <input
                    type="checkbox"
                    checked={picked.has(m.id)}
                    onChange={() => toggle(m.id)}
                    className="h-4 w-4 accent-[var(--accent)]"
                  />
                  <span className="min-w-0 flex-1 font-display text-[15px] text-ink-primary">
                    {m.name}
                    <span className="block font-sans text-[12.5px] text-ink-secondary">
                      {[
                        finishLabel(m.game, m.finish),
                        m.condition ? `${m.condition} or better` : null,
                        m.target
                          ? `target ${formatMinor(m.target.cents, m.target.currency)}`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ') || m.setName}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </Modal>
  );
}
