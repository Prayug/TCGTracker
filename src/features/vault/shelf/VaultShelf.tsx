import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import type { VaultGame, VaultLot } from '@tcgtracker/shared';
import { Artwork, type ArtworkSource } from '../../../components/exchange/Artwork';
import { SpineBand } from '../../../components/exchange/PrintStrip';
import { cn } from '@/lib/utils';
import {
  conditionName,
  costLabel,
  finishName,
  groupLotsByPrint,
  money,
  numberOf,
  type PrintGroup,
} from '../lots/lotModel';
import { useVaultLots } from '../lots/useVaultLots';
import { useLotQuotes, waitingCopies } from '../lots/useLotQuotes';
import { shelfSections, type ShelfGrouping, type ShelfPrivacy } from './shelfModel';

const GROUPINGS: { id: ShelfGrouping; label: string }[] = [
  { id: 'set', label: 'Set' },
  { id: 'era', label: 'Era' },
  { id: 'language', label: 'Language' },
];

function artOf(group: PrintGroup): ArtworkSource {
  const card = group.card ?? {};
  const images =
    card.images && typeof card.images === 'object'
      ? (card.images as ArtworkSource['images'])
      : undefined;
  const set =
    card.set && typeof card.set === 'object'
      ? (card.set as { id?: string; name?: string })
      : undefined;
  return {
    id: group.cardId,
    name: group.cardName,
    images,
    number: numberOf(group.card) || undefined,
    set,
  };
}

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function gradeOf(group: PrintGroup): string | null {
  const graded = group.lots.find((l) => l.quantity > 0 && l.grade);
  return graded?.grade ? `${graded.grade.company} ${graded.grade.grade}` : null;
}

function LotSlip({
  group,
  privacy,
  example,
}: {
  group: PrintGroup;
  privacy: ShelfPrivacy;
  example: boolean;
}) {
  const held = group.lots.filter((l) => l.quantity > 0);
  return (
    <div
      className="border border-dashed border-border-strong bg-surface-raised px-4 py-3"
      role="region"
      aria-label={`Lots of ${group.cardName}`}
    >
      <p className="font-serif text-[19px] leading-tight text-ink-primary">{group.cardName}</p>
      <p className="text-[12.5px] text-ink-muted">
        {[numberOf(group.card), finishName(group.variant)].filter(Boolean).join(' · ')}
        {' · '}
        {held.length === 1 ? '1 lot' : `${held.length} lots`}
      </p>
      <ul className="mt-2 divide-y divide-border-subtle text-[13.5px]">
        {held.map((lot: VaultLot) => (
          <li
            key={lot.lotId}
            className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5"
          >
            <span>
              {privacy.details ? 'Copies hidden' : `${lot.quantity} × `}
              {privacy.details
                ? null
                : lot.grade
                  ? `${lot.grade.company} ${lot.grade.grade}`
                  : conditionName(lot.condition)}
            </span>
            <span className="font-mono text-[12.5px] tabular-nums text-ink-secondary">
              {privacy.values ? 'Value hidden' : costLabel(lot.cost, lot.acquisition)}
              {privacy.details || !lot.acquiredAt ? null : ` · ${lot.acquiredAt.slice(0, 10)}`}
            </span>
          </li>
        ))}
      </ul>
      {example ? (
        <p className="mt-2 text-[12.5px] text-ink-muted">Example lots: nothing here is saved.</p>
      ) : (
        <Link
          to={`/vault?mode=ledger&print=${encodeURIComponent(group.key)}`}
          className="mt-2 inline-flex min-h-[44px] items-center text-[14px] text-accent hover:underline"
        >
          Edit, sell or correct these lots in the ledger
        </Link>
      )}
    </div>
  );
}

/**
 * The collection as a shelf of real art, filed by set, era or language. Built
 * from the same lots and quotes as the ledger; a frame opens its lots in place.
 */
export function VaultShelf({
  game,
  lots: given,
  example = false,
}: {
  game: VaultGame;
  /** Lots to show instead of the stored vault (the labelled example preview). */
  lots?: VaultLot[];
  example?: boolean;
}) {
  const stored = useVaultLots(game);
  const lots = given ?? stored;
  const [grouping, setGrouping] = useState<ShelfGrouping>('set');
  const [privacy, setPrivacy] = useState<ShelfPrivacy>({ values: false, details: false });
  const [openKey, setOpenKey] = useState<string | null>(null);

  // The ledger's marks: the example preview asks the network for nothing.
  const quotes = useLotQuotes(lots, { enabled: !example });
  const { quoteFor } = quotes;
  const groups = useMemo(() => groupLotsByPrint(lots, quoteFor), [lots, quoteFor]);
  const sections = useMemo(() => shelfSections(groups, grouping), [groups, grouping]);
  const copies = sections.reduce((n, s) => n + s.copies, 0);
  const quoted = sections.reduce((n, s) => n + s.quotedCopies, 0);
  const value = sections.reduce<number | null>(
    (sum, s) => (s.valueCents === null ? sum : (sum ?? 0) + s.valueCents),
    null
  );
  const waiting = waitingCopies(lots, quotes);
  const loadingQuotes = quotes.status === 'loading' && waiting > 0;
  const failedQuotes = quotes.status === 'failed' && waiting > 0;

  if (sections.length === 0) return null;

  return (
    <section aria-label={example ? 'Example shelf' : 'Shelf'} className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div>
          <p className="font-mono text-[26px] leading-none tabular-nums text-ink-primary">
            {privacy.values
              ? 'Value hidden'
              : value !== null
                ? money(value)
                : loadingQuotes
                  ? 'Looking up prices'
                  : failedQuotes
                    ? 'Prices unavailable'
                    : 'No quotes yet'}
          </p>
          <p className="mt-1 text-[12.5px] text-ink-muted">
            {privacy.values
              ? `${count(copies, 'copy', 'copies')} on the shelf`
              : loadingQuotes
                ? quoted > 0
                  ? `Market value of ${quoted} of ${count(copies, 'copy', 'copies')} so far; looking up today’s price for ${waiting} more.`
                  : `Looking up today’s price for ${waiting} of ${count(copies, 'copy', 'copies')}.`
                : quoted === copies
                  ? copies === 1
                    ? 'Market value of this copy.'
                    : `Market value of all ${count(copies, 'copy', 'copies')}.`
                  : quoted === 0
                    ? copies === 1
                      ? 'This copy has no quote; it is not counted as $0.'
                      : `None of the ${count(copies, 'copy', 'copies')} has a quote; none is counted as $0.`
                    : `Market value of ${quoted} of ${count(copies, 'copy', 'copies')} with a quote; the rest are not counted.`}
          </p>
          {!privacy.values && failedQuotes ? (
            <p role="status" className="mt-1 text-[12.5px] text-ink-secondary">
              Today’s prices could not be loaded for {count(waiting, 'copy', 'copies')}.{' '}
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
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="File the shelf by"
            className="flex border border-border-control"
          >
            {GROUPINGS.map((g) => (
              <button
                key={g.id}
                type="button"
                aria-pressed={grouping === g.id}
                onClick={() => setGrouping(g.id)}
                className={cn(
                  'min-h-[44px] px-3 text-[14px]',
                  grouping === g.id
                    ? 'bg-surface-selected text-ink-primary'
                    : 'text-ink-secondary hover:bg-surface-hover'
                )}
              >
                {g.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            aria-pressed={privacy.values}
            onClick={() => setPrivacy((p) => ({ ...p, values: !p.values }))}
            className="btn-secondary min-h-[44px]"
          >
            {privacy.values ? 'Show values' : 'Hide values'}
          </button>
          <button
            type="button"
            aria-pressed={privacy.details}
            onClick={() => setPrivacy((p) => ({ ...p, details: !p.details }))}
            className="btn-secondary min-h-[44px]"
          >
            {privacy.details ? 'Show copy details' : 'Hide copy details'}
          </button>
        </div>
      </div>

      {sections.map((section) => {
        const open = section.prints.find((p) => p.key === openKey) ?? null;
        return (
          <div key={section.key} className="[content-visibility:auto]">
            <SpineBand
              code={section.code}
              name={section.name}
              era={section.era}
              released={section.released}
            >
              {/* Two short lines on a phone, so the set name keeps its width. */}
              <span className="flex flex-col items-end font-mono text-[12.5px] tabular-nums text-ink-secondary sm:flex-row sm:gap-1">
                <span>
                  {privacy.details
                    ? count(section.prints.length, 'print')
                    : `${count(section.prints.length, 'print')} · ${count(section.copies, 'copy', 'copies')}`}
                </span>
                {privacy.values || section.valueCents === null ? null : (
                  <span>
                    <span className="hidden sm:inline">· </span>
                    {money(section.valueCents)}
                  </span>
                )}
              </span>
            </SpineBand>
            <ul className="mt-3 grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
              {section.prints.map((group) => {
                const grade = gradeOf(group);
                const selected = openKey === group.key;
                return (
                  <li key={group.key} className="min-w-0">
                    <button
                      type="button"
                      aria-expanded={selected}
                      aria-label={`${group.cardName}${group.variant ? `, ${finishName(group.variant)}` : ''}: show its lots`}
                      onClick={() => setOpenKey(selected ? null : group.key)}
                      className={cn(
                        'block w-full text-left outline-offset-4',
                        selected ? 'opacity-100' : 'opacity-95 hover:opacity-100'
                      )}
                    >
                      <Artwork
                        card={artOf(group)}
                        printName={finishName(group.variant) || undefined}
                        flat
                      />
                      <span className="mt-1.5 block truncate font-serif text-[14.5px] leading-tight text-ink-primary">
                        {group.cardName}
                      </span>
                      <span className="block truncate text-[12px] text-ink-muted">
                        {[numberOf(group.card), finishName(group.variant)]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      <span className="flex items-baseline justify-between gap-2 font-mono text-[12px] tabular-nums">
                        <span className="text-ink-secondary">
                          {privacy.details ? '' : grade ? grade : `×${group.copies}`}
                        </span>
                        <span
                          className={
                            group.valueCents === null ? 'text-ink-muted' : 'text-ink-primary'
                          }
                        >
                          {privacy.values
                            ? ''
                            : group.valueCents !== null
                              ? money(group.valueCents)
                              : loadingQuotes && quotes.isWaiting(group.key)
                                ? 'Looking up'
                                : 'No quote'}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {open ? (
              <div className="mt-3">
                <LotSlip group={open} privacy={privacy} example={example} />
              </div>
            ) : null}
          </div>
        );
      })}
    </section>
  );
}
