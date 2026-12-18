/* @refresh reset */
import { useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { PageHeader, PageShell } from '../../../components/layout/PageShell';
import { useCardModal } from '../../../contexts/CardModalContext';
import { sendMatchFeedback } from '../../../services/dealsApi';
import { useAuth } from '../../../hooks/useAuth';
import { cn } from '@/lib/utils';
import { changedFilterNames, useDeals } from '../hooks/useDeals';
import { useSavedDeals } from '../hooks/useSavedDeals';
import type { EmptyAction } from '../feedView';
import { formatWait } from '../feedView';
import type { Deal, DealFeedTab } from '../types';
import { scanProgressView } from '../scanProgress';
import { DealDetail } from './DealDetail';
import type { MatchVerdictHandler } from './DealDetail';
import { DealFeedStatus } from './DealFeedStatus';
import { DealFeed } from './DealFeed';
import { DealFilters } from './DealFilters';
import { DealScanProgress } from './DealScanProgress';
import { MatchPrecision } from './MatchPrecision';
import { SavedDeals } from './SavedDeals';

const TABS: { id: DealFeedTab; label: string }[] = [
  { id: 'best', label: 'Best' },
  { id: 'raw', label: 'Raw' },
  { id: 'graded', label: 'Graded' },
  { id: 'auctions', label: 'Auctions' },
  { id: 'review', label: 'Review' },
  { id: 'saved', label: 'Saved' },
];

export function DealsPage() {
  const {
    cardId,
    clearCardWatch,
    tab,
    setActiveTab,
    filters,
    setFilters,
    result,
    deals,
    loading,
    view,
    emptyView,
    now,
    pausedHidden,
    holdUntil,
    taxRate,
    setTaxRate,
    refresh,
    fullRescan,
    relaxFilters,
    resetFilters,
    game,
  } = useDeals();
  const {
    saved,
    savedIds,
    loading: savedLoading,
    failed: savedFailed,
    actionError: savedActionError,
    toggleSave,
    remove: removeSaved,
    dismiss,
    refresh: reloadSaved,
  } = useSavedDeals();
  const { isAuthenticated, openAuthModal } = useAuth();
  const { openCard } = useCardModal();
  // An open detail belongs to the game it was opened in: switching game closes it,
  // so a verdict is never sent for one game's listing under the other.
  const [picked, setPicked] = useState<{ game: typeof game; deal: Deal } | null>(null);
  if (picked && picked.game !== game) setPicked(null);
  const selected = picked?.game === game ? picked.deal : null;
  const setSelected = (deal: Deal | null) => setPicked(deal ? { game, deal } : null);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [verdictNote, setVerdictNote] = useState<string | null>(null);
  const [precisionOpen, setPrecisionOpen] = useState(false);
  const scanning = view.scanning;
  const quickScan = result?.meta.scanMode === 'quick';
  const scan = scanProgressView(result?.meta);
  const retryAt = result?.meta.stateDetail?.retryAt
    ? Date.parse(result.meta.stateDetail.retryAt)
    : NaN;
  const waitingForEbay =
    view.state === 'upstream_quota' && Number.isFinite(retryAt) && retryAt > now;
  const offline = view.state === 'offline';
  // TCGTracker answered 429 with a Retry-After: a pressed Refresh waits it out too.
  const held = holdUntil != null && holdUntil > now;
  const reviewCount = result?.review.length ?? 0;
  const connected = Boolean(result?.meta.ebayConfigured);
  const changed = changedFilterNames(filters, tab);

  const visibleDeals = useMemo(
    () => deals.filter((deal) => !dismissed.has(deal.listingId)),
    [deals, dismissed]
  );
  // Every listing the page knows, for naming saved rows the feed still carries.
  const known = useMemo(() => {
    const map = new Map<string, Deal>();
    for (const deal of [...(result?.deals ?? []), ...(result?.review ?? [])]) {
      map.set(deal.listingId, deal);
    }
    return map;
  }, [result]);

  const handleDismiss = async (deal: Deal) => {
    setDismissed((prev) => new Set(prev).add(deal.listingId));
    if (selected?.listingId === deal.listingId) setSelected(null);
    try {
      await dismiss(deal.listingId);
    } catch {
      /* guest users keep the local hide */
    }
  };

  const handleVerdict: MatchVerdictHandler = async (deal, verdict, reason) => {
    if (!isAuthenticated) {
      setVerdictNote('Sign in to record a verdict on a match.');
      openAuthModal('login');
      return;
    }
    try {
      await sendMatchFeedback(deal, game, verdict, reason, tab === 'review' ? 'review' : 'deal');
      if (verdict === 'incorrect') {
        setDismissed((prev) => new Set(prev).add(deal.listingId));
        setSelected(null);
        setVerdictNote(null);
      } else {
        setVerdictNote('Recorded. Thank you.');
      }
    } catch {
      setVerdictNote('Could not record that. Your connection may be down; try again.');
    }
  };

  const handleEmptyAction = (action: EmptyAction) => {
    if (action === 'show_smaller_discounts') relaxFilters();
    else if (action === 'reset_filters') resetFilters();
    else if (action === 'refresh') refresh();
    else setActiveTab('review');
  };

  const handleOpenCard = (deal: Deal) => {
    openCard({
      id: deal.cardId,
      name: deal.cardName,
      images: { small: deal.cardImage || '', large: deal.cardImage || '' },
      set: { id: deal.setId, name: deal.setName, releaseDate: '', total: 0 },
      number: deal.cardNumber || '',
      rarity: deal.rarity || undefined,
      language: deal.language === 'ja' ? 'ja' : 'en',
    });
  };

  const onTabKey = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    // Arrow keys move between tabs (roving focus); Home and End jump to the ends.
    const at = TABS.findIndex((item) => item.id === tab);
    const next =
      event.key === 'ArrowRight'
        ? (at + 1) % TABS.length
        : event.key === 'ArrowLeft'
          ? (at - 1 + TABS.length) % TABS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? TABS.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    setActiveTab(TABS[next].id);
    document.getElementById(`deals-tab-${TABS[next].id}`)?.focus();
  };

  const refreshLabel = waitingForEbay
    ? `eBay ${formatWait(retryAt - now)}`
    : held
      ? `Refresh ${formatWait((holdUntil as number) - now)}`
      : scanning
        ? scan.searchIndex && scan.searchTotal
          ? `${quickScan ? 'Checking new' : 'Scanning'} ${scan.searchIndex}/${scan.searchTotal}`
          : quickScan
            ? 'Checking new'
            : 'Scanning'
        : 'Refresh';

  return (
    <PageShell wide>
      <PageHeader
        title="Deals"
        meta={game === 'onepiece' ? 'One Piece on eBay' : 'Pokémon on eBay'}
        description="Listings under the market price of the exact print they match, delivered cost included. Buying and bidding stay with you on eBay."
        actions={
          connected || !result ? (
            <div className="flex items-center gap-2">
              {!scanning && !waitingForEbay && !offline && !held && connected && (
                <button
                  type="button"
                  onClick={fullRescan}
                  title="Walk every eBay search again instead of only listings posted since the last scan"
                  className="btn-ghost h-11 sm:h-9"
                >
                  Full rescan
                </button>
              )}
              <button
                type="button"
                onClick={refresh}
                title="Check listings posted since the last scan"
                disabled={waitingForEbay || offline || held}
                className="btn-secondary h-11 sm:h-9"
              >
                <RefreshCw
                  className={`h-4 w-4${scanning || loading ? ' animate-spin motion-reduce:animate-none' : ''}`}
                  aria-hidden
                />
                {refreshLabel}
              </button>
            </div>
          ) : null
        }
      />

      {cardId && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-l-2 border-accent pl-3 text-[13px]">
          <p className="text-ink-secondary">
            Card watch: live eBay listings for this TCGTracker card.
          </p>
          <button type="button" onClick={clearCardWatch} className="btn-secondary h-11 sm:h-9">
            Back to market scan
          </button>
        </div>
      )}

      <DealFeedStatus
        view={view}
        refresh={result?.meta.refresh}
        pausedHidden={pausedHidden}
        now={now}
      />

      {result && scanning ? (
        // On a phone with deals on screen, the button label carries the progress and the
        // status line says what is running, so the first deal stays in the first screen.
        <div className={visibleDeals.length > 0 ? 'hidden sm:block' : undefined}>
          <DealScanProgress
            meta={result.meta}
            dealsFound={visibleDeals.length}
            compact={visibleDeals.length > 0}
            now={now}
          />
        </div>
      ) : null}

      {/* Tabs, filters and feed form one block, so the first deal reaches a phone's first screen. */}
      <div>
        <div
          role="tablist"
          aria-label="Deal feeds and queues"
          className="grid grid-cols-3 border-b border-rule sm:flex sm:gap-1"
        >
          {TABS.map((item) => {
            const count =
              item.id === 'review' ? reviewCount : item.id === 'saved' ? saved.length : 0;
            return (
              <button
                key={item.id}
                id={`deals-tab-${item.id}`}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                aria-controls="deals-panel"
                tabIndex={tab === item.id ? 0 : -1}
                onKeyDown={onTabKey}
                onClick={() => setActiveTab(item.id)}
                className={cn(
                  '-mb-px h-11 border-b-2 px-3 text-[13.5px] font-medium transition-colors motion-reduce:transition-none sm:h-10',
                  item.id === 'review' && 'sm:ml-auto',
                  tab === item.id
                    ? 'border-ink-primary text-ink-primary'
                    : 'border-transparent text-ink-muted hover:text-ink-primary'
                )}
              >
                {item.label}
                {count > 0 ? (
                  <span className="ml-1 font-mono text-[12px] tabular-nums text-ink-muted">
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {tab !== 'saved' && connected ? (
          <details className="group border-b border-rule pb-3">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 text-[13.5px] text-ink-secondary sm:min-h-9">
              <span>
                <span className="font-medium text-ink-primary">Filters and tax</span>
                <span className="text-ink-muted">
                  {' · '}
                  {changed.length
                    ? `${changed.length} changed: ${changed.join(', ')}`
                    : tab === 'review'
                      ? 'none changed; the deal bar does not apply to Review'
                      : `default bar, ${filters.minDiscount}% or $${filters.minSavings} under market`}
                  {taxRate != null ? ` · tax ${taxRate}%` : ''}
                </span>
              </span>
              <span aria-hidden className="text-ink-muted group-open:rotate-180">
                ▾
              </span>
            </summary>
            <div className="mt-3 space-y-3">
              <DealFilters filters={filters} onChange={setFilters} />
              <label className="flex flex-wrap items-center gap-2 text-[13px] text-ink-secondary">
                Your sales tax, %
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={25}
                  step={0.05}
                  defaultValue={taxRate ?? ''}
                  placeholder="Not included"
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                  onBlur={(event) => {
                    const typed =
                      event.target.value.trim() === '' ? null : Number(event.target.value);
                    // Only a rate the totals can use is kept; the box always shows the rate applied.
                    const applied =
                      typed != null && Number.isFinite(typed) && typed > 0 && typed <= 25
                        ? typed
                        : null;
                    if (applied !== taxRate) setTaxRate(applied);
                    event.target.value = applied == null ? '' : String(applied);
                  }}
                  className="input h-11 w-32 sm:h-9"
                />
                <span className="text-ink-muted">
                  {taxRate != null
                    ? 'Added to every delivered total.'
                    : 'Left out of delivered totals until you add it.'}
                </span>
              </label>
            </div>
          </details>
        ) : null}

        <div id="deals-panel" role="tabpanel" aria-labelledby={`deals-tab-${tab}`}>
          <h2 className="sr-only">{TABS.find((item) => item.id === tab)?.label} listings</h2>
          <p role="status">
            {savedActionError ? (
              <span className="mb-3 block border-l-2 border-warn pl-3 text-[13px] text-ink-primary">
                {savedActionError}
              </span>
            ) : null}
          </p>
          {tab === 'saved' ? (
            <SavedDeals
              saved={saved}
              loading={savedLoading}
              failed={savedFailed}
              signedIn={isAuthenticated}
              known={known}
              onSignIn={() => openAuthModal('login')}
              onRetry={reloadSaved}
              onRemove={(listingId) => void removeSaved(listingId).catch(() => reloadSaved())}
            />
          ) : (
            <DealFeed
              deals={visibleDeals}
              emptyView={result ? emptyView : null}
              tab={tab}
              savedIds={savedIds}
              onOpen={(deal) => {
                setVerdictNote(null);
                setSelected(deal);
              }}
              onSave={(deal) => void toggleSave(deal)}
              onDismiss={(deal) => void handleDismiss(deal)}
              onOpenCard={handleOpenCard}
              onEmptyAction={handleEmptyAction}
            />
          )}
        </div>
      </div>

      <details
        className="border-t border-rule pt-3"
        onToggle={(event) => setPrecisionOpen((event.currentTarget as HTMLDetailsElement).open)}
      >
        <summary className="flex min-h-11 cursor-pointer items-center text-[13.5px] font-medium text-ink-primary sm:min-h-9">
          How often matching is right
        </summary>
        <div className="mt-3">
          {precisionOpen ? <MatchPrecision signedIn={isAuthenticated} /> : null}
        </div>
      </details>

      {selected && (
        <DealDetail
          deal={selected}
          onClose={() => setSelected(null)}
          onOpenCard={() => {
            const deal = selected;
            setSelected(null);
            handleOpenCard(deal);
          }}
          onVerdict={(deal, verdict, reason) => void handleVerdict(deal, verdict, reason)}
          verdictNote={verdictNote}
        />
      )}
    </PageShell>
  );
}
