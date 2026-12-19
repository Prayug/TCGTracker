import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { show } from '@tcgtracker/shared';
import { cn } from '@/lib/utils';
import { PageShell } from '@/components/layout/PageShell';
import { Artwork } from '@/components/exchange/Artwork';
import { MoneyField } from '@/components/exchange/Fields';
import { Price } from '@/components/exchange/Price';
import { money, parseMoney } from '@/components/exchange/rangeMath';
import { useAuth } from '../../hooks/useAuth';
import { useGame } from '../../contexts/GameContext';
import { VAULT_UPDATED_EVENT, vaultClient } from '../vault/sync';
import { searchShowCatalog, type ShowSearchHit } from './searchAdapter';
import { StackLine } from './StackLine';
import { useShowTable, type ShowTable, type SyncState } from './useShowTable';
import { ShowExample } from './ShowExample';

const MODE_LABEL: Record<show.ShowMode, string> = {
  collecting: 'Collecting',
  resale: 'Resale',
  grading: 'Grading',
};

const pct = (bps: number | null) => (bps == null ? 'n/a' : `${Math.round(bps / 100)}%`);

function useOwnedCounts(): (game: show.ShowGame, cardId: string) => number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(VAULT_UPDATED_EVENT, bump);
    return () => window.removeEventListener(VAULT_UPDATED_EVENT, bump);
  }, []);
  return useCallback(
    (game, cardId) => {
      void version;
      return vaultClient
        .getLots(game)
        .filter((lot) => lot.cardId === cardId && !lot.deletedAt)
        .reduce((sum, lot) => sum + lot.quantity, 0);
    },
    [version]
  );
}

function SyncNote({ state, queued }: { state: SyncState; queued: number }) {
  const copy: Record<SyncState, string> = {
    synced: 'Saved',
    pending: `Sending ${queued} change${queued === 1 ? '' : 's'}`,
    offline: `No signal. ${queued} change${queued === 1 ? '' : 's'} saved on this device, sent once when you reconnect`,
    'sign-in': `Signed out. ${queued} change${queued === 1 ? '' : 's'} saved on this device, sent once you sign in again`,
    attention: 'A change was refused. See below',
  };
  return (
    <p
      role="status"
      aria-live="polite"
      className={cn('text-meta', state === 'synced' ? 'text-ink-muted' : 'text-warn')}
    >
      {state === 'offline' && queued === 0 ? 'No signal. Nothing waiting to send' : copy[state]}
    </p>
  );
}

function ModeSwitch({
  value,
  onChange,
}: {
  value: show.ShowMode;
  onChange: (mode: show.ShowMode) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Value the pile for"
      className="grid grid-cols-3 rounded-md border border-border-control p-0.5"
    >
      {show.SHOW_MODES.map((mode) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={value === mode}
          onClick={() => onChange(mode)}
          className={cn(
            'h-11 rounded-[5px] text-[14px] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring-accent)]',
            value === mode
              ? 'bg-surface-selected font-medium text-ink-primary'
              : 'text-ink-secondary hover:bg-surface-hover'
          )}
        >
          {MODE_LABEL[mode]}
        </button>
      ))}
    </div>
  );
}

function StartForm({ onStart, game }: { onStart: ShowTable['startSession']; game: show.ShowGame }) {
  const [budgetText, setBudgetText] = useState('');
  const [ceilingText, setCeilingText] = useState('');
  const [share, setShare] = useState('90');
  const [mode, setMode] = useState<show.ShowMode>('collecting');
  const budgetCents = parseMoney(budgetText);
  const ceilingCents = ceilingText.trim() === '' ? null : parseMoney(ceilingText);
  const shareNum = Number(share);
  const shareOk = Number.isInteger(shareNum) && shareNum >= 1 && shareNum <= 100;
  const ready =
    budgetCents != null &&
    budgetCents > 0 &&
    shareOk &&
    (ceilingText.trim() === '' || ceilingCents != null);
  return (
    <form
      className="mx-auto max-w-xl"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        onStart({
          name: `Card show ${new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`,
          game,
          budgetCents: budgetCents as number,
          settings: {
            mode,
            offerCeilingCents: ceilingCents,
            collectingCeilingPpm: shareNum * 10_000,
          },
        });
      }}
    >
      <h1 className="font-serif text-[30px] leading-tight text-ink-primary">Card show</h1>
      <p className="mt-2 text-[15px] text-ink-secondary">
        Set what you can spend before you walk in. At each table, search the cards into a pile and
        see the most to offer before you agree a price. Nothing is bought until you record it.
      </p>
      <div className="mt-6 grid gap-4">
        <MoneyField
          label="Budget for the day"
          value={budgetText}
          onChange={setBudgetText}
          placeholder="Amount"
          invalid={budgetText !== '' && budgetCents == null}
        />
        <div>
          <p className="text-meta text-ink-secondary">Value piles for</p>
          <div className="mt-1">
            <ModeSwitch value={mode} onChange={setMode} />
          </div>
        </div>
        <label className="block">
          <span className="block text-meta text-ink-secondary">
            When collecting, pay at most this share of market
          </span>
          <span className="relative mt-1 block max-w-[160px]">
            <input
              inputMode="numeric"
              value={share}
              onChange={(e) => setShare(e.target.value)}
              aria-invalid={!shareOk || undefined}
              className="h-11 w-full rounded-md border border-border-control bg-surface-raised pl-3 pr-8 font-mono text-[16px] tabular-nums text-ink-primary focus:border-accent focus:outline-none"
            />
            <span
              aria-hidden
              className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-ink-muted"
            >
              %
            </span>
          </span>
        </label>
        <MoneyField
          label="Never offer more than this for one pile (optional)"
          value={ceilingText}
          onChange={setCeilingText}
          placeholder="No ceiling"
          invalid={ceilingText.trim() !== '' && ceilingCents == null}
        />
      </div>
      <button
        type="submit"
        disabled={!ready}
        className="mt-6 h-12 w-full rounded-md bg-accent text-[16px] font-medium text-accent-foreground disabled:opacity-50"
      >
        Start at the table
      </button>
    </form>
  );
}

function SearchBox({
  game,
  onPick,
}: {
  game: show.ShowGame;
  onPick: (hit: ShowSearchHit) => void;
}) {
  const [term, setTerm] = useState('');
  const [hits, setHits] = useState<ShowSearchHit[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'done' | 'failed'>('idle');
  const ask = useRef(0);
  useEffect(() => {
    const trimmed = term.trim();
    if (trimmed.length < 2) {
      setHits([]);
      setState('idle');
      return;
    }
    const id = ++ask.current;
    setState('loading');
    const timer = window.setTimeout(() => {
      searchShowCatalog(game, trimmed)
        .then((found) => {
          if (ask.current !== id) return;
          setHits(found);
          setState('done');
        })
        .catch(() => {
          if (ask.current === id) setState('failed');
        });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [term, game]);

  return (
    <div>
      <label htmlFor="show-search" className="block text-[15px] font-medium text-ink-primary">
        Add a card from the table
      </label>
      <input
        id="show-search"
        type="search"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        placeholder={
          game === 'onepiece'
            ? 'Name or number, e.g. Luffy OP05-119'
            : 'Name or number, e.g. Umbreon 215'
        }
        autoComplete="off"
        enterKeyHint="search"
        className="mt-2 h-14 w-full rounded-md border border-border-control bg-surface-raised px-4 text-[17px] text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]"
      />
      <p role="status" aria-live="polite" className="mt-1 min-h-[18px] text-meta text-ink-muted">
        {state === 'loading'
          ? 'Searching'
          : state === 'failed'
            ? 'Search needs a signal. Try again when you have one.'
            : state === 'done' && hits.length === 0
              ? 'No print matches that.'
              : ''}
      </p>
      {hits.length > 0 ? (
        <ul
          className="mt-1 max-h-[360px] overflow-y-auto rounded-md border border-border-subtle"
          aria-label="Matching prints"
        >
          {hits.map((hit) => (
            <li key={hit.cardId} className="border-b border-border-subtle last:border-b-0">
              <button
                type="button"
                data-card-id={hit.cardId}
                onClick={() => {
                  onPick(hit);
                  setTerm('');
                }}
                className="flex min-h-[64px] w-full items-center gap-3 px-3 py-2 text-left hover:bg-surface-hover focus:outline-none focus-visible:bg-surface-hover"
              >
                <span className="w-10 shrink-0">
                  <Artwork
                    card={{
                      id: hit.cardId,
                      name: hit.name,
                      number: hit.number ?? undefined,
                      set: { id: hit.setId ?? undefined, name: hit.setName ?? undefined },
                      images: hit.images ?? undefined,
                    }}
                    flat
                    alt=""
                  />
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-serif text-[17px] text-ink-primary">
                    {hit.name}
                  </span>
                  <span className="block truncate text-meta text-ink-muted">
                    {[hit.number ? `No. ${hit.number}` : null, hit.setName]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                <span className="ml-auto shrink-0 text-[13px] text-accent">Add</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

type Step =
  | { kind: 'idle' }
  | { kind: 'offer'; offerId: string; preview: show.ShowAcceptancePreview | null };

export function ShowPage() {
  const { user, isLoading, openAuthModal } = useAuth();
  if (isLoading)
    return (
      <PageShell>
        <p className="text-ink-muted">Loading</p>
      </PageShell>
    );
  if (!user) {
    return (
      <PageShell>
        <div className="mx-auto grid max-w-5xl gap-x-12 gap-y-6 py-6 md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] md:py-10">
          <div>
            <h1 className="font-serif text-[30px] leading-tight text-ink-primary">Card show</h1>
            <p className="mt-2 max-w-[52ch] text-[15px] text-ink-secondary">
              Take a budget to a show. Price a pile at the table, see the most to offer and why, and
              record what you buy straight into your vault, even with no signal.
            </p>
            <button
              type="button"
              onClick={() => openAuthModal('login')}
              className="mt-5 h-12 rounded-md bg-accent px-6 text-[16px] font-medium text-accent-foreground"
            >
              Sign in to start a table
            </button>
          </div>
          <ShowExample className="border-t border-rule pt-4 md:border-l md:border-t-0 md:pl-8 md:pt-1" />
        </div>
      </PageShell>
    );
  }
  // A new account is a new table: nothing of the previous collector's carries over.
  return <ShowTableScreen key={user.id} userId={user.id} />;
}

function ShowTableScreen({ userId }: { userId: number }) {
  const { game: appGame } = useGame();
  const table = useShowTable(userId);
  const { mirror } = table;
  const owned = useOwnedCounts();
  const [bundleText, setBundleText] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'idle' });
  const [manual, setManual] = useState<Record<string, string>>({});
  const [even, setEven] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shareLink, setShareLink] = useState<string | null>(null);
  const [summary, setSummary] = useState<show.ShowDaySummary | null>(null);

  const session = mirror.session;
  const game = (session?.game ?? appGame) as show.ShowGame;
  const settings: show.ShowSettings = useMemo(
    () => ({ ...show.DEFAULT_SHOW_SETTINGS, ...(session?.settings ?? {}) }),
    [session?.settings]
  );
  const budget = table.budget;
  // Cards already bought (or waiting to be recorded) have left the table.
  const stack = table.onTable;
  const analysis = useMemo(() => show.analyzeStack(stack), [stack]);
  const pile = useMemo(
    () => show.maxOfferForStack(stack, settings, budget?.leftCents ?? null),
    [stack, settings, budget?.leftCents]
  );
  const bundleCents = bundleText.trim() === '' ? null : parseMoney(bundleText);
  const priceCents =
    bundleCents ??
    (stack.length > 0 && analysis.asks.blankLines === 0 ? analysis.asks.statedCents : null);
  // An empty table has nothing to walk away from.
  const walkAway = useMemo(
    () =>
      stack.length === 0
        ? null
        : show.mainReasonToWalkAway({
            items: stack,
            settings,
            priceCents,
            budgetLeftCents: budget?.leftCents ?? null,
          }),
    [stack, settings, priceCents, budget?.leftCents]
  );

  // A changed pile is a different deal: the saved offer no longer describes it.
  const stackKey = stack
    .map((item) => `${item.itemId}:${item.askCents}:${JSON.stringify(item.unknownTreatment)}`)
    .join('|');
  useEffect(() => {
    setStep({ kind: 'idle' });
    setShareLink(null);
  }, [stackKey]);

  const choices = useMemo(() => {
    const out: Record<string, show.AllocationChoice> = {};
    for (const item of stack) {
      if (item.reference.unitCents != null) continue;
      const cents = parseMoney(manual[item.itemId] ?? '');
      if (cents != null) out[item.itemId] = { kind: 'manual', totalCents: cents };
      else if (even[item.itemId]) out[item.itemId] = { kind: 'equal-share' };
    }
    return out;
  }, [stack, manual, even]);
  const choicesKey = JSON.stringify(choices);

  const offerId = step.kind === 'offer' ? step.offerId : null;
  useEffect(() => {
    if (!offerId) return;
    let live = true;
    table
      .preview(offerId, { choices })
      .then((preview) => live && setStep({ kind: 'offer', offerId, preview }))
      .catch(() => live && setNotice('The split needs a signal to check. Your offer is saved.'));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- choicesKey stands for choices
  }, [offerId, choicesKey]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setNotice(null);
    try {
      await fn();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Something went wrong.');
    } finally {
      setBusy(null);
    }
  };

  const makeOffer = () =>
    run('offer', async () => {
      if (bundleCents == null) throw new Error('Enter the bundle price first.');
      const id = await table.saveOffer(bundleCents);
      setStep({ kind: 'offer', offerId: id, preview: null });
    });

  const record = () =>
    run('accept', async () => {
      if (step.kind !== 'offer') return;
      const result = await table.accept(step.offerId, { choices });
      const failed = result.failed.find((failure) => failure.entry.op.kind === 'accept');
      if (failed) throw new Error(failed.message);
      if (result.blocked) {
        setNotice(
          result.blocked.needsSignIn
            ? 'You were signed out. The purchase is saved on this device and will be recorded once when you sign in again.'
            : 'No signal. The purchase is saved on this device and will be recorded once when you reconnect.'
        );
      }
      // Recorded or queued, these cards are bought: the form is ready for the next pile.
      setStep({ kind: 'idle' });
      setBundleText('');
      setManual({});
      setEven({});
    });

  const openShare = () =>
    run('share', async () => {
      if (step.kind !== 'offer') return;
      const shared = await table.share(step.offerId);
      setShareLink(`${window.location.origin}${shared.path}`);
    });

  const decline = () =>
    run('decline', async () => {
      const id =
        step.kind === 'offer'
          ? step.offerId
          : bundleCents != null
            ? await table.saveOffer(bundleCents)
            : null;
      if (!id) throw new Error('Enter the price you were offered to keep a private note of it.');
      table.decline(id, walkAway?.message ?? null);
      setStep({ kind: 'idle' });
      setNotice('Walked away. The offer is saved privately in this session.');
    });

  if (!session) {
    return (
      <PageShell>
        <StartForm onStart={table.startSession} game={appGame as show.ShowGame} />
      </PageShell>
    );
  }

  const preview = step.kind === 'offer' ? step.preview : null;
  const primary =
    step.kind === 'offer'
      ? {
          label: busy === 'accept' ? 'Recording' : 'Record purchase',
          onClick: record,
          disabled: !preview || preview.status !== 'ok' || busy != null,
        }
      : {
          label: busy === 'offer' ? 'Saving' : 'Make this offer',
          onClick: makeOffer,
          disabled: bundleCents == null || stack.length === 0 || busy != null,
        };

  return (
    <PageShell wide>
      <div className="pb-28 md:pb-0">
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[var(--rule-strong)] pb-4">
          <div>
            <h1 className="font-serif text-[28px] leading-tight text-ink-primary">
              {session.name}
            </h1>
            <SyncNote state={table.syncState} queued={table.queued} />
          </div>
          <div className="text-right">
            <p className="text-meta text-ink-muted">Budget left</p>
            <p data-testid="budget-left">
              <Price value={(budget?.leftCents ?? 0) / 100} size="lg" allowZero />
              <span className="ml-1 font-mono text-[13px] text-ink-muted">
                of {money(session.budgetCents)}
              </span>
            </p>
          </div>
        </header>

        <div className="mt-5 grid gap-8 md:grid-cols-[minmax(0,1fr)_380px] lg:grid-cols-[minmax(0,1fr)_420px]">
          <div className="min-w-0">
            <SearchBox game={game} onPick={(hit) => void table.addHit(hit)} />

            <section aria-labelledby="pile-h" className="mt-6">
              <h2 id="pile-h" className="text-[17px] font-medium text-ink-primary">
                On the table{' '}
                <span className="font-normal text-ink-muted">
                  {analysis.copies === 0
                    ? ''
                    : `· ${analysis.copies} card${analysis.copies === 1 ? '' : 's'}`}
                </span>
              </h2>
              {stack.length === 0 ? (
                <p className="mt-2 text-[14px] text-ink-secondary">
                  Search the first card in the seller's pile. Leave their prices blank if they only
                  quote a bundle.
                </p>
              ) : (
                <ul className="mt-1" data-testid="stack">
                  {stack.map((item) => (
                    <StackLine
                      key={item.itemId}
                      item={item}
                      receipt={mirror.receipts[item.itemId] ?? null}
                      ceiling={pile.items.find((c) => c.itemId === item.itemId) ?? null}
                      owned={owned(item.game, item.cardId)}
                      onChange={table.putItem}
                      onRemove={() => table.removeItem(item.itemId)}
                    />
                  ))}
                </ul>
              )}
            </section>

            {mirror.transactions.length > 0 || table.waiting.length > 0 ? (
              <section aria-labelledby="bought-h" className="mt-8">
                <h2 id="bought-h" className="text-[17px] font-medium text-ink-primary">
                  Bought today
                </h2>
                <ul className="mt-2 divide-y divide-border-subtle">
                  {table.waiting.map((purchase) => (
                    <li key={purchase.offerId} className="py-3" data-testid="waiting-purchase">
                      <p className="text-[14px] text-ink-primary">
                        {purchase.copies} card{purchase.copies === 1 ? '' : 's'} for{' '}
                        <span className="font-mono tabular-nums">{money(purchase.cashCents)}</span>
                        {purchase.tradeCreditCents > 0
                          ? ` plus ${money(purchase.tradeCreditCents)} in trade`
                          : ''}
                      </p>
                      <p className="mt-0.5 text-[13px] text-warn">
                        Saved on this device. It is recorded once, as soon as it can be sent.
                      </p>
                    </li>
                  ))}
                  {mirror.transactions.map((tx) => (
                    <li key={tx.transactionId} className="py-3" data-testid="transaction">
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-[14px] text-ink-primary">
                          {tx.lots.reduce((s, l) => s + l.quantity, 0)} cards for{' '}
                          <span className="font-mono tabular-nums">{money(tx.cashCents)}</span>
                          {tx.tradeCreditCents > 0
                            ? ` plus ${money(tx.tradeCreditCents)} in trade`
                            : ''}
                          {tx.status === 'undone' ? (
                            <span className="text-ink-muted"> · undone</span>
                          ) : null}
                        </p>
                        {tx.status === 'applied' ? (
                          <button
                            type="button"
                            onClick={() => table.undo(tx.transactionId)}
                            className="h-11 shrink-0 rounded-md border border-border-control px-3 text-[14px] text-ink-primary hover:bg-surface-hover"
                          >
                            Undo
                          </button>
                        ) : null}
                      </div>
                      <ul className="mt-1 text-[13px] text-ink-secondary">
                        {tx.lots.map((lot) => (
                          <li key={lot.lotId} className="flex justify-between gap-2">
                            <span className="truncate">
                              {lot.quantity > 1 ? `${lot.quantity} × ` : ''}
                              {lot.cardName}
                            </span>
                            <span className="font-mono tabular-nums">{money(lot.unitCents)}</span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>

          <aside className="min-w-0 md:sticky md:top-4 md:self-start" aria-label="The deal">
            <div className="rounded-md border border-border-subtle bg-surface-raised p-4">
              <ModeSwitch
                value={settings.mode}
                onChange={(mode) => table.updateSettings({ mode })}
              />
              <div className="mt-4" data-testid="max-offer">
                <p className="text-meta text-ink-muted">Most to offer for this pile</p>
                {pile.status === 'ok' ? (
                  <>
                    <Price value={(pile.maxOfferCents as number) / 100} size="xl" allowZero />
                    <p className="mt-1 text-[13px] text-ink-secondary">
                      {pile.boundBy === 'budget'
                        ? 'Capped by what is left of your budget.'
                        : pile.boundBy === 'offer-ceiling'
                          ? 'Capped by your ceiling for one pile.'
                          : `What these cards support for ${settings.mode}.`}
                    </p>
                  </>
                ) : (
                  <p className="mt-1 text-[15px] text-ink-primary">
                    {pile.status === 'needs-decision'
                      ? 'Withheld until you decide how to treat the card with no price.'
                      : stack.length === 0
                        ? 'Add cards to see it.'
                        : 'Nothing here has a value to offer against.'}
                  </p>
                )}
              </div>

              {analysis.drivers.length > 0 ? (
                <div className="mt-4 border-t border-border-subtle pt-3">
                  <p className="text-meta text-ink-muted">Carrying the value</p>
                  <ol className="mt-1 space-y-1 text-[14px]">
                    {analysis.drivers.map((driver) => (
                      <li key={driver.itemId} className="flex justify-between gap-2">
                        <span className="truncate font-serif text-ink-primary">
                          {driver.cardName}
                        </span>
                        <span className="shrink-0 font-mono tabular-nums text-ink-secondary">
                          {money(driver.valueCents as number)} · {pct(driver.shareBps)}
                        </span>
                      </li>
                    ))}
                  </ol>
                  <p className="mt-2 text-[13px] text-ink-secondary">
                    Top card {pct(analysis.topShareBps)} of the value · {analysis.unpricedCopies} of{' '}
                    {analysis.copies} without a market price
                    {analysis.ownValueCents > 0
                      ? ` · ${money(analysis.ownValueCents)} is your own estimate`
                      : ''}
                  </p>
                </div>
              ) : null}

              <div className="mt-4 border-t border-border-subtle pt-3">
                <MoneyField
                  label="Seller's bundle price"
                  value={bundleText}
                  onChange={setBundleText}
                  placeholder="Their price"
                  invalid={bundleText.trim() !== '' && bundleCents == null}
                />
                {walkAway ? (
                  <p
                    role="status"
                    className={cn(
                      'mt-2 text-[14px]',
                      walkAway.severity === 'stop' ? 'text-loss' : 'text-warn'
                    )}
                    data-testid="walk-away"
                  >
                    {walkAway.severity === 'stop' ? 'Walk away: ' : 'Careful: '}
                    {walkAway.message}
                  </p>
                ) : priceCents != null && pile.status === 'ok' ? (
                  <p className="mt-2 text-[14px] text-ink-secondary">
                    {money(priceCents)} fits your limits.
                  </p>
                ) : null}
              </div>

              {step.kind === 'offer' ? (
                <OfferReview
                  preview={preview}
                  stack={stack}
                  manual={manual}
                  even={even}
                  onManual={(id, value) => setManual((m) => ({ ...m, [id]: value }))}
                  onEven={(id) => setEven((m) => ({ ...m, [id]: !m[id] }))}
                />
              ) : null}

              {notice ? (
                <p role="alert" className="mt-3 text-[14px] text-warn">
                  {notice}
                </p>
              ) : null}
              {table.failures.length > 0 ? (
                <p role="alert" className="mt-3 text-[14px] text-loss">
                  Refused: {table.failures[table.failures.length - 1]}
                </p>
              ) : null}
              {shareLink ? (
                <p className="mt-3 break-all text-[13px] text-ink-secondary">
                  Seller's view:{' '}
                  <a
                    className="text-accent underline"
                    href={shareLink}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {shareLink}
                  </a>
                </p>
              ) : null}

              <div className="mt-4 hidden md:block">
                <button
                  type="button"
                  onClick={primary.onClick}
                  disabled={primary.disabled}
                  className="h-12 w-full rounded-md bg-accent text-[16px] font-medium text-accent-foreground disabled:opacity-50"
                >
                  {primary.label}
                </button>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {step.kind === 'offer' ? (
                  <button
                    type="button"
                    onClick={openShare}
                    disabled={busy != null}
                    className="h-11 rounded-md border border-border-control px-3 text-[14px] text-ink-primary hover:bg-surface-hover"
                  >
                    Show the seller
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={decline}
                  disabled={busy != null || (step.kind !== 'offer' && bundleCents == null)}
                  className="h-11 rounded-md border border-border-control px-3 text-[14px] text-ink-primary hover:bg-surface-hover disabled:opacity-50"
                >
                  Walk away, keep a note
                </button>
              </div>
            </div>

            <div className="mt-4 rounded-md border border-border-subtle p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[17px] font-medium text-ink-primary">End of the day</h2>
                <button
                  type="button"
                  onClick={() => void run('summary', async () => setSummary(await table.summary()))}
                  className="h-11 rounded-md border border-border-control px-3 text-[14px] text-ink-primary hover:bg-surface-hover"
                >
                  {summary ? 'Refresh' : 'Add it up'}
                </button>
              </div>
              {summary ? <DaySummaryView summary={summary.summary} /> : null}
              <button
                type="button"
                onClick={() => void table.endSession()}
                className="mt-3 h-11 text-[14px] text-ink-secondary underline"
              >
                Close this show and start another
              </button>
            </div>
          </aside>
        </div>
      </div>

      <div className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 border-t border-border-subtle bg-surface-chrome px-4 py-2 md:hidden">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-[11.5px] text-ink-muted">Most to offer</p>
            <p className="font-mono text-[17px] tabular-nums text-ink-primary">
              {pile.status === 'ok' ? money(pile.maxOfferCents as number) : 'Withheld'}
            </p>
          </div>
          <button
            type="button"
            onClick={primary.onClick}
            disabled={primary.disabled}
            className="h-12 rounded-md bg-accent px-5 text-[16px] font-medium text-accent-foreground disabled:opacity-50"
          >
            {primary.label}
          </button>
        </div>
      </div>
    </PageShell>
  );
}

function OfferReview({
  preview,
  stack,
  manual,
  even,
  onManual,
  onEven,
}: {
  preview: show.ShowAcceptancePreview | null;
  stack: ShowTable['mirror']['stack'];
  manual: Record<string, string>;
  even: Record<string, boolean>;
  onManual: (itemId: string, value: string) => void;
  onEven: (itemId: string) => void;
}) {
  if (!preview)
    return <p className="mt-4 text-[14px] text-ink-muted">Checking what this would record</p>;
  const name = (itemId: string) => stack.find((item) => item.itemId === itemId)?.cardName ?? 'Card';
  const unpriced = stack.filter((item) => item.reference.unitCents == null);
  const allocated = preview.allocation.status === 'ok' ? preview.allocation.lines : [];
  return (
    <div className="mt-4 border-t border-border-subtle pt-3" data-testid="offer-review">
      <p className="text-[15px] font-medium text-ink-primary">If you record it</p>
      {unpriced.length > 0 ? (
        <div className="mt-2 space-y-3">
          {unpriced.map((item) => (
            <div key={item.itemId}>
              <MoneyField
                label={`What ${item.cardName} cost within the bundle`}
                value={manual[item.itemId] ?? ''}
                onChange={(value) => onManual(item.itemId, value)}
                placeholder="Amount"
              />
              <button
                type="button"
                aria-pressed={Boolean(even[item.itemId])}
                onClick={() => onEven(item.itemId)}
                className={cn(
                  'mt-1 h-11 text-[13px] underline',
                  even[item.itemId] ? 'text-accent' : 'text-ink-secondary'
                )}
              >
                {even[item.itemId]
                  ? 'Sharing the bundle evenly'
                  : 'Or share the bundle evenly with it'}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {preview.status !== 'ok' ? (
        <p className="mt-2 text-[14px] text-warn">
          {preview.message ??
            (preview.allocation.status !== 'ok' ? preview.allocation.message : '')}
        </p>
      ) : null}
      {allocated.length > 0 ? (
        <ul className="mt-2 space-y-1 text-[14px]" aria-label="New vault lots">
          {allocated.map((line) => (
            <li key={line.itemId} className="flex justify-between gap-2" data-testid="lot-line">
              <span className="truncate text-ink-primary">{name(line.itemId)}</span>
              <span className="shrink-0 font-mono tabular-nums text-ink-primary">
                {money(line.totalCents)}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="mt-2 text-[13px] text-ink-secondary" data-testid="budget-after">
        Budget {money(preview.budget.leftCents)} → {money(preview.budget.afterCents)}
        {preview.budget.overCents > 0 ? ` (${money(preview.budget.overCents)} over)` : ''}
      </p>
      {preview.wantsResolved.length > 0 ? (
        <p className="mt-1 text-[13px] text-ink-secondary">
          Comes off your wishlist: {preview.wantsResolved.map((want) => want.cardName).join(', ')}
        </p>
      ) : null}
    </div>
  );
}

function DaySummaryView({ summary }: { summary: show.DaySummary }) {
  const rows: Array<[string, string]> = [
    ['Cards bought', String(summary.cardsAcquired)],
    ['Cash spent', money(summary.cashSpentCents)],
    ['Trade credit received', money(summary.tradeCreditCents)],
    ['Budget left', money(summary.budgetLeftCents)],
    [
      'Market value of what you bought',
      summary.market.comparableCopies > 0
        ? `${money(summary.market.comparableReferenceCents)} for ${money(summary.market.comparableCostCents)} paid`
        : 'Nothing comparable',
    ],
  ];
  return (
    <div className="mt-3" data-testid="day-summary">
      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[14px]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-ink-secondary">{label}</dt>
            <dd className="text-right font-mono tabular-nums text-ink-primary">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-[13px] text-ink-secondary">
        Paper gain:{' '}
        <span className="font-mono tabular-nums text-ink-primary">
          {summary.paperGainCents == null
            ? 'none to compare'
            : money(summary.paperGainCents, { signed: true })}
        </span>{' '}
        (market value over cost; not money, nothing was sold)
        {summary.market.unpricedCopies > 0
          ? `. ${summary.market.unpricedCopies} card${summary.market.unpricedCopies === 1 ? '' : 's'} with no market price left out.`
          : '.'}
      </p>
      <p className="mt-1 text-[13px] text-ink-secondary">
        Money earned:{' '}
        <span className="font-mono tabular-nums text-ink-primary">
          {summary.realized.earnedCents == null
            ? 'nothing traded away with a known cost'
            : money(summary.realized.earnedCents, { signed: true })}
        </span>
      </p>
    </div>
  );
}
