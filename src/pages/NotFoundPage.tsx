import { FormEvent, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Search } from 'lucide-react';
import { PageShell } from '../components/layout/PageShell';
import { Section } from '../components/exchange/Section';
import { NAV_AREAS, areaEntry, findArea, findSection } from '../app/navigation';
import { isKnownPath, nearestRoute, searchWordsFrom } from '../components/layout/nearestRoute';
import { browseSearchPath } from '../utils/routes';

function placeName(path: string): string {
  const bare = path.split(/[?#]/)[0];
  if (bare === '/') return 'Home';
  if (bare === '/settings') return 'Settings';
  return findSection(bare)?.label ?? findArea(bare)?.label ?? bare;
}

/**
 * What a bad or outdated link opens instead of a silent redirect: the closest
 * page that exists, a catalog search seeded from the link, and the last place
 * visited in each area.
 */
export function NotFoundPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const nearest = nearestRoute(location.pathname);
  // Seed the search only when no nearby page explains the link: "/charizard-ex"
  // searches for "charizard ex", but "/sets/swsh7/oops" does not search for "oops".
  const [query, setQuery] = useState(() => (nearest ? '' : searchWordsFrom(location.pathname)));

  const onSearch = (e: FormEvent) => {
    e.preventDefault();
    navigate(browseSearchPath(query.trim()));
  };

  return (
    <PageShell>
      <div className="max-w-[760px] space-y-8">
        <header className="space-y-3 border-b border-rule-strong pb-5">
          <h1 className="font-display text-[28px] leading-tight text-ink-primary sm:text-[34px]">
            No page at this address
          </h1>
          <p className="text-[14px] text-ink-secondary">
            <span className="break-all rounded-sm bg-surface-inset px-1.5 py-0.5 font-mono text-[13px] text-ink-primary">
              {location.pathname}
            </span>{' '}
            is not a page here. The link may be mistyped or from an older version of the app.
          </p>
          {nearest ? (
            <Link
              to={nearest}
              className="btn-primary min-h-[44px] max-w-full"
              aria-label={`Go to ${placeName(nearest)}, ${nearest}`}
            >
              <span className="truncate">Go to {placeName(nearest)}</span>
              <span className="truncate font-mono text-[12.5px] opacity-80">{nearest}</span>
              <ArrowRight className="h-4 w-4 shrink-0" aria-hidden />
            </Link>
          ) : null}
        </header>

        <form onSubmit={onSearch} role="search" className="space-y-2">
          <label htmlFor="not-found-search" className="block text-meta text-ink-secondary">
            Search the catalog
          </label>
          <div className="flex gap-2">
            <input
              id="not-found-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Card name, number or set"
              enterKeyHint="search"
              className="h-11 min-w-0 flex-1 rounded-md border border-border-control bg-surface-raised px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]"
            />
            <button type="submit" className="btn-secondary min-h-[44px] shrink-0">
              <Search className="h-4 w-4" aria-hidden />
              Search
            </button>
          </div>
        </form>

        <Section
          id="not-found-places"
          title="Jump to an area"
          note="Each one opens where you last were in it."
        >
          <ul className="divide-y divide-rule">
            {NAV_AREAS.map((area) => {
              // The shell may have remembered this very address; never send them back to it.
              const remembered = areaEntry(area);
              const to = isKnownPath(remembered) ? remembered : area.to;
              const place = placeName(to);
              return (
                <li key={area.id}>
                  <Link
                    to={to}
                    className="flex min-h-[44px] items-baseline justify-between gap-4 py-2.5 text-[14px] text-ink-primary hover:text-accent"
                  >
                    <span className="shrink-0 font-medium">{area.label}</span>
                    <span className="min-w-0 truncate text-right text-[12.5px] text-ink-muted">
                      {place !== area.label ? `${place} ` : ''}
                      <span className="font-mono">{to.split(/[?#]/)[0]}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </Section>
      </div>
    </PageShell>
  );
}
