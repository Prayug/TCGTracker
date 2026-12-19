import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronDown, Download, Pencil, Trash2, Upload } from 'lucide-react';
import { activeSales } from '@tcgtracker/shared';
import type { VaultGame, VaultLot } from '@tcgtracker/shared';
import { Artwork, type ArtworkSource } from '../../../components/exchange/Artwork';
import { VaultLocalError, vaultClient } from '../sync';
import { exportInsuranceCsv, exportLotsCsv } from './csv';
import { BulkEditDialog, LotEditor, SellDialog, type LedgerChange } from './LotDialogs';
import { ImportDialog } from './ImportDialog';
import {
  conditionName,
  costLabel,
  filterGroups,
  finishName,
  groupLotsByPrint,
  ledgerStats,
  money,
  numberOf,
  setNameOf,
  signedMoney,
  sortGroups,
  type LedgerSort,
  type PrintGroup,
} from './lotModel';
import { useVaultLots } from './useVaultLots';
import { useLotQuotes, waitingCopies } from './useLotQuotes';
import { cn } from '@/lib/utils';

/** Groups mounted per step; more mount as the list scrolls (each row also skips offscreen paint). */
const PAGE = 60;

function download(name: string, text: string) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function shortDate(iso: string | null): string {
  if (!iso) return 'date not recorded';
  const day = iso.slice(0, 10);
  const d = new Date(`${day}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function artOf(group: PrintGroup): ArtworkSource {
  const card = (group.card ?? {}) as Record<string, unknown>;
  return {
    id: group.cardId,
    name: group.cardName,
    images: (card.images as ArtworkSource['images']) ?? null,
    number: numberOf(group.card) || null,
    set: (card.set as ArtworkSource['set']) ?? null,
  };
}

type Dialog =
  | { kind: 'edit'; lot: VaultLot }
  | { kind: 'sell'; lot: VaultLot }
  | { kind: 'bulk' }
  | { kind: 'import' }
  | null;

/**
 * The serious ledger: one row per print, its separate lots one tap below,
 * each lot's sales and realized results under it. Every change is one vault
 * transaction with an Undo.
 */
export function LotLedger({ game }: { game: VaultGame }) {
  const lots = useVaultLots(game);
  const [params, setParams] = useSearchParams();
  // A print opened from the shelf: show just its lots, open.
  const focus = params.get('print');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<LedgerSort>('value');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const [change, setChange] = useState<LedgerChange | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const listRef = useRef<HTMLUListElement>(null);
  const sentinel = useRef<HTMLLIElement>(null);

  // One set of marks for the rows, the totals and the insurance inventory.
  const quotes = useLotQuotes(lots);
  const { quoteFor } = quotes;
  const groups = useMemo(() => {
    const all = groupLotsByPrint(lots, quoteFor);
    const focused = focus ? all.filter((g) => g.key === focus) : [];
    return sortGroups(focused.length > 0 ? focused : filterGroups(all, query), sort);
  }, [lots, quoteFor, query, sort, focus]);
  const focused = Boolean(focus && groups.length === 1 && groups[0].key === focus);

  useEffect(() => {
    if (focus) setOpen((prev) => (prev.has(focus) ? prev : new Set(prev).add(focus)));
  }, [focus]);

  const clearFocus = () =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('print');
        return next;
      },
      { replace: true }
    );
  const stats = useMemo(() => ledgerStats(lots, quoteFor), [lots, quoteFor]);
  const waiting = waitingCopies(lots, quotes);
  const loadingQuotes = quotes.status === 'loading' && waiting > 0;
  const failedQuotes = quotes.status === 'failed' && waiting > 0;
  const byId = useMemo(() => new Map(lots.map((l) => [l.lotId, l])), [lots]);
  const selectedLots = [...selected]
    .map((id) => byId.get(id))
    .filter((l): l is VaultLot => Boolean(l && l.quantity > 0));

  useEffect(() => {
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => byId.get(id)?.quantity));
      return next.size === prev.size ? prev : next;
    });
  }, [byId]);

  useEffect(() => setShown(PAGE), [query, sort]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setShown((n) => n + PAGE);
    });
    io.observe(el);
    return () => io.disconnect();
  }, [groups.length, shown]);

  const done = (c: LedgerChange) => {
    setDialog(null);
    setNotice(null);
    setChange(c);
  };

  const run = (label: string, fn: () => { mutationId: string }) => {
    try {
      const { mutationId } = fn();
      done({ mutationId, label });
    } catch (err) {
      setNotice(err instanceof VaultLocalError ? err.message : 'That change could not be made.');
    }
  };

  const undo = () => {
    if (!change) return;
    try {
      vaultClient.undo(change.mutationId);
      setNotice(`Undone: ${change.label}`);
    } catch (err) {
      setNotice(
        err instanceof VaultLocalError ? err.message : 'That change can no longer be undone.'
      );
    }
    setChange(null);
  };

  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const toggleLot = (lotId: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(lotId)) next.delete(lotId);
      else next.add(lotId);
      return next;
    });

  const onHeaderKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const heads = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[data-print-head]') ?? []
    );
    const at = heads.indexOf(e.currentTarget);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? heads.length - 1
          : at + (e.key === 'ArrowDown' ? 1 : -1);
    if (heads[next]) {
      e.preventDefault();
      heads[next].focus();
    }
  };

  const stamp = new Date().toISOString().slice(0, 10);
  const gameName = game === 'onepiece' ? 'One Piece' : 'Pokémon';

  return (
    <section aria-label="Ledger" className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2 border-b border-border-subtle pb-3">
        <p className="text-[14px] text-ink-secondary">
          <span className="font-mono tabular-nums text-ink-primary">{stats.copies}</span>{' '}
          {stats.copies === 1 ? 'copy' : 'copies'} in{' '}
          <span className="font-mono tabular-nums text-ink-primary">{stats.lots}</span>{' '}
          {stats.lots === 1 ? 'lot' : 'lots'}
        </p>
        <p className="text-[14px] text-ink-secondary">
          Market{' '}
          {stats.marketValueCents === null ? (
            <span className="text-ink-muted">
              {loadingQuotes
                ? `looking up today’s price for ${waiting} ${waiting === 1 ? 'copy' : 'copies'}`
                : 'unknown'}
            </span>
          ) : (
            <span className="font-mono tabular-nums text-ink-primary">
              {money(stats.marketValueCents)}
            </span>
          )}
          {loadingQuotes && stats.marketValueCents !== null ? (
            <span className="text-ink-muted">
              {' '}
              · looking up today’s price for {waiting} more {waiting === 1 ? 'copy' : 'copies'}
            </span>
          ) : null}
          {stats.unquotedCopies - (loadingQuotes ? waiting : 0) > 0 ? (
            <span className="text-ink-muted">
              {' '}
              · {stats.unquotedCopies - (loadingQuotes ? waiting : 0)} without a quote
            </span>
          ) : null}
        </p>
        <p className="text-[14px] text-ink-secondary">
          {stats.costKnownCopies === 0 ? (
            <>
              Cost <span className="text-ink-muted">not recorded</span>
              {stats.copies > 0 ? (
                <span className="text-ink-muted">
                  {' '}
                  for {stats.copies === 1 ? 'this copy' : `any of ${stats.copies} copies`}
                </span>
              ) : null}
            </>
          ) : (
            <>
              Known cost{' '}
              <span className="font-mono tabular-nums text-ink-primary">
                {money(stats.knownBasisCents)}
              </span>
              <span className="text-ink-muted">
                {' '}
                · {stats.costKnownCopies} of {stats.copies} {stats.copies === 1 ? 'copy' : 'copies'}
              </span>
            </>
          )}
        </p>
        <p className="text-[14px] text-ink-secondary">
          Unrealized{' '}
          {stats.unrealizedCents === null ? (
            <span className="text-ink-muted">
              {loadingQuotes
                ? 'waiting for today’s prices'
                : 'not stated (no copy has both a cost and a quote)'}
            </span>
          ) : (
            <>
              <span
                className={cn(
                  'font-mono tabular-nums',
                  stats.unrealizedCents > 0
                    ? 'text-gain'
                    : stats.unrealizedCents < 0
                      ? 'text-loss'
                      : 'text-ink-primary'
                )}
              >
                {signedMoney(stats.unrealizedCents)}
              </span>
              <span className="text-ink-muted"> on {stats.comparableCopies} comparable copies</span>
            </>
          )}
        </p>
        {stats.saleCount > 0 ? (
          <p className="text-[14px] text-ink-secondary">
            Realized{' '}
            {stats.realizedCents === null ? (
              <span className="text-ink-muted">unknown</span>
            ) : (
              <span
                className={cn(
                  'font-mono tabular-nums',
                  stats.realizedCents > 0
                    ? 'text-gain'
                    : stats.realizedCents < 0
                      ? 'text-loss'
                      : 'text-ink-primary'
                )}
              >
                {signedMoney(stats.realizedCents)}
              </span>
            )}
            {stats.unknownResultSaleCount > 0 ? (
              <span className="text-ink-muted">
                {' '}
                · {stats.unknownResultSaleCount} sale{stats.unknownResultSaleCount === 1 ? '' : 's'}{' '}
                with no cost
              </span>
            ) : null}
          </p>
        ) : null}
        {failedQuotes ? (
          <p role="status" className="basis-full text-[14px] text-ink-secondary">
            Today’s prices could not be loaded, so {waiting}{' '}
            {waiting === 1 ? 'copy is' : 'copies are'} shown without a quote.{' '}
            <button
              type="button"
              className="min-h-[44px] text-accent hover:underline"
              onClick={quotes.retry}
            >
              Try again
            </button>
          </p>
        ) : null}
      </div>

      {focused ? (
        <p
          className="flex flex-wrap items-center gap-x-3 text-[14px] text-ink-secondary"
          role="status"
        >
          Showing the lots of {groups[0].cardName} from the shelf.
          <button
            type="button"
            className="min-h-[44px] text-accent hover:underline"
            onClick={clearFocus}
          >
            Show every print
          </button>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <label className="min-w-[12rem] flex-1">
          <span className="sr-only">Search the ledger</span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search card, set or note"
            className="block min-h-[44px] w-full rounded-md border border-border-control bg-surface-base px-3 text-[14px] text-ink-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </label>
        <label className="text-meta text-ink-secondary">
          <span className="sr-only">Sort</span>
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as LedgerSort)}
            className="min-h-[44px] rounded-md border border-border-control bg-surface-base px-2 text-[14px] text-ink-primary"
          >
            <option value="value">Highest value</option>
            <option value="recent">Recently acquired</option>
            <option value="name">Name</option>
          </select>
        </label>
        <button
          type="button"
          className="btn-secondary min-h-[44px]"
          onClick={() => setDialog({ kind: 'import' })}
        >
          <Upload className="h-4 w-4" aria-hidden />
          Import CSV
        </button>
        <button
          type="button"
          className="btn-ghost min-h-[44px]"
          disabled={lots.length === 0}
          onClick={() => download(`tcg-vault-${game}-${stamp}.csv`, exportLotsCsv(lots))}
        >
          <Download className="h-4 w-4" aria-hidden />
          Private export
        </button>
        <button
          type="button"
          className="btn-ghost min-h-[44px]"
          // Not while prices are being looked up: a copy would be listed as unvalued only for that.
          disabled={stats.copies === 0 || loadingQuotes}
          onClick={() =>
            download(
              `tcg-insurance-inventory-${game}-${stamp}.csv`,
              exportInsuranceCsv(lots, quoteFor)
            )
          }
        >
          <Download className="h-4 w-4" aria-hidden />
          Insurance inventory
        </button>
      </div>

      {selectedLots.length > 0 ? (
        <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-md border border-border bg-surface-raised px-3 py-2">
          <span className="text-[14px] text-ink-primary">
            {selectedLots.length} lot{selectedLots.length === 1 ? '' : 's'} selected
          </span>
          <button
            type="button"
            className="btn-secondary min-h-[44px]"
            onClick={() => setDialog({ kind: 'bulk' })}
          >
            <Pencil className="h-4 w-4" aria-hidden />
            Edit
          </button>
          <button
            type="button"
            className="btn-ghost min-h-[44px]"
            onClick={() =>
              run(
                `Deleted ${selectedLots.length} lot${selectedLots.length === 1 ? '' : 's'}.`,
                () => {
                  const result = vaultClient.applyTransaction({
                    ops: selectedLots.map((l) => ({
                      type: 'lot.delete' as const,
                      lotId: l.lotId,
                      game: l.game,
                    })),
                    kind: 'delete',
                    label: `Deleted ${selectedLots.length} lots`,
                  });
                  setSelected(new Set());
                  return result;
                }
              )
            }
          >
            <Trash2 className="h-4 w-4" aria-hidden />
            Delete
          </button>
          <button
            type="button"
            className="btn-ghost min-h-[44px]"
            onClick={() => setSelected(new Set())}
          >
            Clear
          </button>
        </div>
      ) : null}

      <div aria-live="polite" className="min-h-0">
        {change ? (
          <div className="flex flex-wrap items-center gap-3 rounded-md bg-surface-inset px-3 py-2 text-[14px] text-ink-primary">
            <span>{change.label}</span>
            <button type="button" className="btn-ghost min-h-[44px]" onClick={undo}>
              Undo
            </button>
          </div>
        ) : notice ? (
          <p className="rounded-md bg-surface-inset px-3 py-2 text-[14px] text-ink-secondary">
            {notice}
          </p>
        ) : null}
      </div>

      {groups.length === 0 ? (
        <p className="py-8 text-[14px] text-ink-secondary">
          {lots.length === 0
            ? `No ${gameName} lots yet. Import a spreadsheet, or add cards from search or the scanner.`
            : `No lot matches "${query}".`}
        </p>
      ) : (
        <ul ref={listRef} className="divide-y divide-border-subtle border-y border-border-subtle">
          {groups.slice(0, shown).map((group) => {
            const expanded = open.has(group.key) || groups.length === 1;
            const set = setNameOf(group.card);
            const number = numberOf(group.card);
            const meta = [
              set,
              number && `#${number}`,
              finishName(group.variant),
              `${group.lots.length} lot${group.lots.length === 1 ? '' : 's'}`,
            ].filter(Boolean);
            const value = group.valueCents;
            const partly = value !== null && group.quotedCopies < group.copies;
            return (
              <li
                key={group.key}
                style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 88px' }}
              >
                <button
                  type="button"
                  data-print-head
                  aria-expanded={expanded}
                  onClick={() => toggle(group.key)}
                  onKeyDown={onHeaderKey}
                  className="flex min-h-[72px] w-full items-center gap-3 px-1 py-2 text-left hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  <span className="w-11 shrink-0">
                    <Artwork
                      card={artOf(group)}
                      printName={finishName(group.variant) || undefined}
                      size="small"
                      flat
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-serif text-[17px] leading-snug text-ink-primary">
                      {group.cardName}
                    </span>
                    <span className="block truncate text-meta text-ink-muted">
                      {meta.join(' · ')}
                    </span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block font-mono text-[14px] tabular-nums text-ink-primary">
                      {value === null ? (
                        <span className="text-ink-muted">
                          {group.copies === 0
                            ? 'Sold out'
                            : quotes.status === 'loading' && quotes.isWaiting(group.key)
                              ? 'Looking up'
                              : 'No quote'}
                        </span>
                      ) : (
                        money(value)
                      )}
                    </span>
                    <span className="block text-meta text-ink-muted">
                      {partly
                        ? `${group.quotedCopies} of ${group.copies} quoted`
                        : `${group.copies} held`}
                      {group.soldCopies > 0 ? ` · ${group.soldCopies} sold` : ''}
                    </span>
                  </span>
                  <ChevronDown
                    className={cn(
                      'h-4 w-4 shrink-0 text-ink-muted transition-transform duration-150 motion-reduce:transition-none',
                      expanded && 'rotate-180'
                    )}
                    aria-hidden
                  />
                </button>
                {expanded ? (
                  <ol
                    className="mb-3 ml-1 space-y-2 border-l border-border-subtle pl-3 sm:ml-14"
                    aria-label={`Lots of ${group.cardName}`}
                  >
                    {group.lots.map((lot) => (
                      <LotRow
                        key={lot.lotId}
                        lot={lot}
                        selected={selected.has(lot.lotId)}
                        onSelect={() => toggleLot(lot.lotId)}
                        onEdit={() => setDialog({ kind: 'edit', lot })}
                        onSell={() => setDialog({ kind: 'sell', lot })}
                        onDelete={() =>
                          run(`Deleted a lot of ${lot.cardName}.`, () =>
                            vaultClient.removeLot(lot.lotId)
                          )
                        }
                        onVoid={(saleId) =>
                          run(`Reversed a sale of ${lot.cardName}.`, () =>
                            vaultClient.applyTransaction({
                              ops: [{ type: 'sale.void', lotId: lot.lotId, saleId }],
                              kind: 'sale',
                              label: `Reversed a sale of ${lot.cardName}`,
                            })
                          )
                        }
                      />
                    ))}
                  </ol>
                ) : null}
              </li>
            );
          })}
          {shown < groups.length ? (
            <li ref={sentinel} className="py-3 text-center">
              <button
                type="button"
                className="btn-ghost min-h-[44px]"
                onClick={() => setShown((n) => n + PAGE)}
              >
                Show {Math.min(PAGE, groups.length - shown)} more of {groups.length - shown}
              </button>
            </li>
          ) : null}
        </ul>
      )}

      {dialog?.kind === 'edit' ? (
        <LotEditor lot={dialog.lot} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === 'sell' ? (
        <SellDialog lot={dialog.lot} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === 'bulk' ? (
        <BulkEditDialog lots={selectedLots} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
      {dialog?.kind === 'import' ? (
        <ImportDialog game={game} onClose={() => setDialog(null)} onDone={done} />
      ) : null}
    </section>
  );
}

function LotRow({
  lot,
  selected,
  onSelect,
  onEdit,
  onSell,
  onDelete,
  onVoid,
}: {
  lot: VaultLot;
  selected: boolean;
  onSelect: () => void;
  onEdit: () => void;
  onSell: () => void;
  onDelete: () => void;
  onVoid: (saleId: string) => void;
}) {
  const sales = activeSales(lot);
  const facts = [
    conditionName(lot.condition),
    lot.grade
      ? `${lot.grade.company} ${lot.grade.grade}${lot.grade.certNumber ? ` · cert ${lot.grade.certNumber}` : ''}`
      : null,
    `acquired ${shortDate(lot.acquiredAt)}`,
  ].filter(Boolean);
  return (
    <li className="rounded-md bg-surface-raised px-3 py-2">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-1">
        {lot.quantity === 0 ? <span className="-ml-1 w-11 shrink-0" aria-hidden /> : null}
        {lot.quantity > 0 ? (
          <label className="-ml-1 flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              checked={selected}
              onChange={onSelect}
              aria-label={`Select lot of ${lot.quantity} ${lot.cardName}, ${costLabel(lot.cost, lot.acquisition)}`}
            />
          </label>
        ) : null}
        <div className="min-w-0 flex-1 py-1">
          <p className="text-[14px] text-ink-primary">
            <span className="font-mono tabular-nums">{lot.quantity}</span> held ·{' '}
            <span
              className={cn(
                lot.cost.state === 'known' ? 'text-gold' : 'text-ink-secondary',
                lot.cost.state !== 'unknown' && 'font-mono tabular-nums'
              )}
            >
              {costLabel(lot.cost, lot.acquisition)}
            </span>
          </p>
          <p className="text-meta text-ink-muted">{facts.join(' · ')}</p>
          {lot.notes ? (
            <p className="mt-1 whitespace-pre-line break-words text-[13px] text-ink-secondary">
              {lot.notes}
            </p>
          ) : null}
        </div>
        <div className="flex basis-full justify-end gap-1 sm:basis-auto sm:shrink-0">
          <button
            type="button"
            className="btn-ghost min-h-[44px]"
            onClick={onEdit}
            aria-label={`Edit lot of ${lot.cardName}`}
          >
            Edit
          </button>
          {lot.quantity > 0 ? (
            <button
              type="button"
              className="btn-ghost min-h-[44px]"
              onClick={onSell}
              aria-label={`Record a sale from this lot of ${lot.cardName}`}
            >
              Sell
            </button>
          ) : null}
          <button
            type="button"
            className="btn-ghost min-h-[44px]"
            onClick={onDelete}
            aria-label={`Delete lot of ${lot.cardName}`}
          >
            <Trash2 className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
      {sales.length > 0 ? (
        <ul
          className="mt-2 space-y-1 border-t border-border-subtle pt-2"
          aria-label="Sales from this lot"
        >
          {sales.map((sale) => (
            <li
              key={sale.saleId}
              className="flex flex-wrap items-center gap-x-3 text-[13px] text-ink-secondary"
            >
              <span>
                Sold <span className="font-mono tabular-nums">{sale.quantity}</span> on{' '}
                {shortDate(sale.soldAt)} at{' '}
                <span className="font-mono tabular-nums">{money(sale.unitPriceCents)}</span>
                {sale.feesCents > 0 ? (
                  <>
                    , fees <span className="font-mono tabular-nums">{money(sale.feesCents)}</span>
                  </>
                ) : null}
                {sale.notes ? ` · ${sale.notes}` : ''}
              </span>
              <span
                className={cn(
                  'font-mono tabular-nums',
                  sale.realizedCents === null
                    ? 'text-ink-muted'
                    : sale.realizedCents > 0
                      ? 'text-gain'
                      : sale.realizedCents < 0
                        ? 'text-loss'
                        : 'text-ink-primary'
                )}
              >
                {sale.realizedCents !== null
                  ? signedMoney(sale.realizedCents)
                  : lot.cost.state === 'legacy_unverified'
                    ? 'result not stated (cost unverified)'
                    : 'result unknown (no cost)'}
              </span>
              <button
                type="button"
                className="btn-ghost min-h-[44px] text-[13px]"
                onClick={() => onVoid(sale.saleId)}
              >
                Reverse sale
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}
