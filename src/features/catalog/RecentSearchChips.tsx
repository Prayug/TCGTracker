import { useEffect, useState } from 'react';
import { clearRecentSearches, readRecentSearches, type CatalogGame } from './recentSearches';

/** This browser's recent catalog searches for one game, as chips that search again. */
export function RecentSearchChips({
  game,
  onSearch,
}: {
  game: CatalogGame;
  onSearch: (q: string) => void;
}) {
  const [recent, setRecent] = useState<string[]>(() => readRecentSearches(game));
  useEffect(() => setRecent(readRecentSearches(game)), [game]);
  if (!recent.length) return null;
  return (
    <div role="group" aria-label="Recent searches" className="flex flex-wrap items-center gap-2">
      <span className="text-[12px] text-ink-muted">Recent</span>
      {recent.map((q) => (
        <button
          key={q}
          type="button"
          onClick={() => onSearch(q)}
          className="h-8 max-w-[16rem] truncate rounded-full border border-border-default px-3 text-[13px] text-ink-secondary transition-colors hover:border-accent hover:text-ink-primary [@media(pointer:coarse)]:h-11"
        >
          {q}
        </button>
      ))}
      <button
        type="button"
        onClick={() => {
          clearRecentSearches(game);
          setRecent([]);
        }}
        aria-label="Clear recent searches"
        className="h-8 px-1 text-[12px] text-ink-muted underline-offset-2 hover:text-ink-primary hover:underline [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:px-3"
      >
        Clear
      </button>
    </div>
  );
}
