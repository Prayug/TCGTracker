import { useState } from 'react';
import { Star } from 'lucide-react';
import { cn } from '@/lib/utils';
import { LANGUAGE_LABEL, type ArchiveEntry } from '../archive/archiveModel';

/** The set's own mark (logo, then symbol); without one, its code set between rules like a spine. */
function SetMark({ entry }: { entry: ArchiveEntry }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const src = [entry.logo, entry.symbol].find((u): u is string => !!u && !failed.has(u)) ?? null;
  return (
    <span className="grid aspect-[16/7] w-full place-items-center border-b border-border-subtle bg-surface-inset px-4 py-3">
      {src ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          className="max-h-full w-auto max-w-[86%] object-contain"
          onError={() => setFailed((prev) => new Set(prev).add(src))}
        />
      ) : (
        <span className="inline-flex items-center border-y-2 border-rule-strong px-2 py-1 font-mono text-[15px] font-medium leading-none tracking-[0.02em] text-ink-primary">
          {entry.code}
        </span>
      )}
    </span>
  );
}

function plateMeta(entry: ArchiveEntry): string[] {
  return [
    entry.code,
    entry.year != null ? String(entry.year) : null,
    entry.total != null ? `${entry.total} ${entry.unit}` : null,
    entry.language && entry.language !== 'en' ? LANGUAGE_LABEL[entry.language] : null,
  ].filter((p): p is string => !!p);
}

/**
 * One set in the archive: its mark, the name in the catalogue serif, a
 * metadata line, and your progress counted from the vault. The whole plate
 * opens the set; the pin sits on the mark, never over the name.
 */
export function SetPlate({
  entry,
  href,
  onOpen,
  onTogglePin,
  showProvenance = false,
}: {
  entry: ArchiveEntry;
  href: string;
  onOpen: () => void;
  onTogglePin: () => void;
  showProvenance?: boolean;
}) {
  const pct = entry.total ? Math.min(100, (entry.owned / entry.total) * 100) : 0;
  const complete = entry.total != null && entry.owned >= entry.total;
  const progressText =
    entry.total == null
      ? entry.owned > 0
        ? `${entry.owned} ${entry.unit} owned`
        : 'Size not catalogued'
      : entry.owned > 0
        ? `${entry.owned} of ${entry.total}`
        : `None of ${entry.total} yet`;
  const label = [
    entry.name,
    ...plateMeta(entry).slice(1),
    entry.total != null
      ? `${entry.owned} of ${entry.total} ${entry.unit === 'prints' ? 'prints' : 'numbered cards'} owned`
      : null,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <article
      className="group relative flex h-full flex-col overflow-hidden rounded-md border border-border-subtle bg-surface-raised transition-colors duration-150 focus-within:border-border-strong hover:border-border-strong"
      data-set-id={entry.id}
    >
      <a
        href={href}
        aria-label={label}
        onClick={(e) => {
          if (
            e.defaultPrevented ||
            e.button !== 0 ||
            e.metaKey ||
            e.ctrlKey ||
            e.shiftKey ||
            e.altKey
          )
            return;
          e.preventDefault();
          onOpen();
        }}
        className="flex flex-1 flex-col rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <SetMark entry={entry} />
        <span className="flex flex-1 flex-col gap-1 p-3">
          <span className="line-clamp-2 font-display text-[17px] leading-snug text-ink-primary">
            {entry.name}
          </span>
          <span className="text-[12.5px] leading-snug text-ink-muted">
            {plateMeta(entry).join(' · ')}
          </span>
          {showProvenance && entry.provenance ? (
            <span className="text-[12.5px] leading-snug text-ink-secondary">
              {entry.provenance.label}
            </span>
          ) : null}
          <span className="mt-auto pt-2" aria-hidden>
            {entry.total != null ? (
              <span className="block h-1 w-full overflow-hidden rounded-full bg-surface-inset">
                <span
                  className={cn('block h-full rounded-full', complete ? 'bg-gain' : 'bg-gold')}
                  style={{ width: `${pct}%` }}
                />
              </span>
            ) : null}
            <span
              className={cn(
                'mt-1.5 block font-mono text-[12px] tabular-nums',
                entry.owned > 0 ? 'text-ink-secondary' : 'text-ink-muted'
              )}
            >
              {progressText}
              {complete ? ' · complete' : ''}
            </span>
          </span>
        </span>
      </a>
      <button
        type="button"
        onClick={onTogglePin}
        aria-pressed={entry.pinned}
        aria-label={entry.pinned ? `Unpin ${entry.name}` : `Pin ${entry.name}`}
        className={cn(
          'absolute right-0 top-0 grid h-11 w-11 place-items-center rounded-md transition-opacity duration-150 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          entry.pinned
            ? 'text-gold'
            : 'text-ink-muted hover:text-ink-primary [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-focus-within:opacity-100 [@media(hover:hover)]:group-hover:opacity-100'
        )}
      >
        <Star className="h-4 w-4" fill={entry.pinned ? 'currentColor' : 'none'} aria-hidden />
      </button>
    </article>
  );
}
