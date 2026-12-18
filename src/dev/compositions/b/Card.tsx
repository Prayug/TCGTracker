import { useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useVault } from '../../../hooks/useVault';
import { Price } from '../../../components/exchange/Price';
import { cardPath } from '../../../components/exchange/paths';
import { money, parseMoney, pctLabel, shortDate, toCents } from './counter';
import {
  printCode,
  printLine,
  sourceName,
  useCounter,
  type AnyCard,
  type CounterData,
} from './data';
import { buildReading, useEntry, type Reading } from './reading';
import {
  ConditionPicker,
  Mat,
  MoneyField,
  PrintArt,
  PrintStrip,
  RangeScale,
  Slip,
  SlipRows,
  Trace,
} from './parts';

const WINDOWS: Array<{ days: number | null; label: string }> = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: null, label: 'All' },
];

/**
 * Card research as a dealer counter: the print lies on a ruled mat that stays
 * in view, and the first thing on the paper beside it is the seller's price.
 */
export default function Card({ cardId }: { cardId?: string }) {
  const [params] = useSearchParams();
  const id = cardId ?? null;
  const data = useCounter(id);
  const { card } = data;
  const [entry, setEntry] = useEntry(card?.id ?? id);
  const [windowDays, setWindowDays] = useState<number | null>(null);
  const [mineOpen, setMineOpen] = useState(false);
  const askInput = useRef<HTMLInputElement | null>(null);
  const paidInput = useRef<HTMLInputElement | null>(null);
  const { cards: vault } = useVault();

  const finish = data.finishes.find((f) => f.key === data.finish) ?? null;
  const vaultPaid = useMemo(() => {
    const lot = vault.find(
      (v) => v.card.id === card?.id && v.costKnown !== false && v.purchasePrice > 0
    );
    const cents = toCents(lot?.purchasePrice);
    return lot && cents != null ? { cents, date: lot.purchaseDate?.slice(0, 10) ?? null } : null;
  }, [vault, card?.id]);
  const reading = useMemo(
    () =>
      buildReading({
        series: data.series,
        windowDays,
        quote: data.quote,
        entry,
        vaultPaid,
        lowAskCents: toCents(finish?.low),
        settled: data.seriesStatus === 'ready',
      }),
    [data.series, data.quote, data.seriesStatus, windowDays, entry, vaultPaid, finish?.low]
  );

  if (data.status === 'missing' || !id) {
    return (
      <div className="mx-auto max-w-[60ch] px-4 py-16">
        <h1 className="font-display text-h1">No print with that id</h1>
        <p className="mt-2 text-ink-secondary">
          The catalog has nothing filed under{' '}
          <span className="font-mono">{id ?? 'an empty id'}</span>. Search by name, or by the number
          printed on the card.
        </p>
        <Link to="/dev/compose/b/home" className="btn-secondary mt-5">
          Back to search
        </Link>
      </div>
    );
  }

  const ready = Boolean(card) && data.seriesStatus === 'ready';
  const focusAsk = () => {
    askInput.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    askInput.current?.focus({ preventScroll: true });
  };
  const focusPaid = () => {
    setMineOpen(true);
    window.requestAnimationFrame(() => {
      paidInput.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      paidInput.current?.focus({ preventScroll: true });
    });
  };

  return (
    <div
      data-b-root
      data-ready={ready}
      className="mx-auto w-full max-w-[1480px] lg:grid lg:grid-cols-[minmax(340px,29%)_minmax(0,1fr)]"
    >
      <aside className="border-b border-rule-strong lg:sticky lg:top-[var(--header-h)] lg:max-h-[calc(100dvh-var(--header-h))] lg:self-start lg:overflow-y-auto lg:border-b-0">
        <Identity data={data} reading={reading} broken={params.get('art') === 'broken'} />
        {card ? (
          <div className="border-t border-dashed border-rule-strong px-3 sm:px-5 lg:mx-7 lg:px-0">
            <Receipt data={data} reading={reading} card={card} />
          </div>
        ) : null}
      </aside>

      <div className="min-w-0 border-rule-strong px-4 pb-40 pt-5 sm:px-6 md:pb-16 lg:border-l lg:px-10 lg:pt-8">
        <section aria-labelledby="b-ask-h">
          <h2
            id="b-ask-h"
            className="max-w-[26ch] font-display text-[clamp(1.5rem,2.3vw,2.125rem)] font-medium leading-[1.12] tracking-[-0.01em]"
            aria-live="polite"
          >
            {reading.copy.headline}
          </h2>
          <div
            className="mt-2 max-w-[64ch] space-y-1 text-[14px] leading-snug text-ink-secondary"
            aria-live="polite"
          >
            {reading.copy.lines.length > 0 ? (
              reading.copy.lines.map((line) => <p key={line}>{line}</p>)
            ) : (
              <p className="hidden text-ink-muted sm:block">
                Type what the seller is asking. The answer comes from the basis and the observed
                prices on this page, nothing else.
              </p>
            )}
          </div>

          <div className="mt-4 grid max-w-[720px] grid-cols-2 gap-x-3 gap-y-3 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)_minmax(0,1.8fr)]">
            <MoneyField
              label="Seller’s price"
              value={entry.ask}
              onChange={(ask) => setEntry({ ask })}
              invalid={reading.askInvalid}
              hint={
                reading.askInvalid ? 'Enter dollars and cents, like 1900 or 1,900.50' : undefined
              }
              inputRef={(el) => {
                askInput.current = el;
              }}
            />
            <MoneyField
              label="Shipping"
              value={entry.shipping}
              onChange={(shipping) => setEntry({ shipping })}
              invalid={reading.shippingInvalid}
              hint={reading.shippingInvalid ? 'Dollars and cents' : undefined}
            />
            <ConditionPicker
              className="col-span-2 sm:col-span-1"
              value={entry.condition}
              onChange={(condition) => setEntry({ condition })}
            />
          </div>

          <div className="mt-6 flex items-end justify-between gap-3">
            <h3 className="text-h3">One rule, every number</h3>
            <div className="segmented" role="group" aria-label="Observed over">
              {WINDOWS.map((w) => (
                <button
                  key={w.label}
                  type="button"
                  aria-pressed={w.days === windowDays}
                  onClick={() => setWindowDays(w.days)}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>
          {data.seriesStatus === 'loading' ? (
            <div
              className="mt-3 h-[92px] border-b border-dashed border-rule-strong"
              aria-busy="true"
            >
              <p className="pt-8 text-meta text-ink-muted">
                Reading the observed prices for this print.
              </p>
            </div>
          ) : (
            <RangeScale
              className="mt-2"
              marks={reading.marks}
              low={reading.stats?.low ?? null}
              high={reading.stats?.high ?? null}
              observedDays={reading.stats?.count ?? 0}
              since={reading.stats?.first.date ?? null}
              onTarget={(targetCents) => setEntry({ targetCents })}
            />
          )}

          <div className="mt-4 border-t border-dashed border-rule-strong">
            <Slip
              label="Mine"
              open={mineOpen}
              onOpenChange={setMineOpen}
              summary={
                <>
                  Paid {reading.paidCents != null ? money(reading.paidCents) : 'not entered'}
                  <span className="text-ink-muted"> · </span>
                  Target {entry.targetCents != null ? money(entry.targetCents) : 'not set'}
                </>
              }
            >
              <div className="grid max-w-[480px] grid-cols-2 gap-3">
                <MoneyField
                  label="What I paid"
                  value={entry.paid}
                  onChange={(paid) => setEntry({ paid })}
                  invalid={reading.paidInvalid}
                  placeholder={vaultPaid ? (vaultPaid.cents / 100).toFixed(2) : '0.00'}
                  hint={
                    vaultPaid && !entry.paid ? 'From your vault' : 'Shown on the rule, not saved'
                  }
                  inputRef={(el) => {
                    paidInput.current = el;
                  }}
                />
                <MoneyField
                  label="My target"
                  value={entry.targetCents != null ? (entry.targetCents / 100).toFixed(2) : ''}
                  onChange={(text) => setEntry({ targetCents: parseMoney(text) })}
                  hint="Or click the rule"
                />
              </div>
            </Slip>
          </div>
        </section>

        {card ? <Prints data={data} card={card} basisCents={reading.basisCents} /> : null}

        <section aria-labelledby="b-obs-h" className="mt-9">
          <div className="flex items-baseline justify-between gap-3 border-b border-rule-strong pb-1.5">
            <h2 id="b-obs-h" className="text-h2">
              Observed prices
            </h2>
            <p className="text-meta text-ink-muted">
              USD, one point per observed day{windowDays ? `, last ${windowDays} days on file` : ''}
            </p>
          </div>
          {data.seriesStatus === 'loading' ? (
            <div
              className="mt-3 h-[220px] border-b border-dashed border-rule-strong"
              aria-busy="true"
            />
          ) : (
            <Trace
              className="mt-3"
              title={`Observed prices for ${card?.name ?? 'this print'}`}
              series={reading.window}
              refs={reading.marks.filter((m) => m.tone !== 'basis' && m.tone !== 'comp')}
            />
          )}
        </section>

        {card ? (
          <p className="mt-9 flex flex-wrap gap-x-5 gap-y-2 border-t border-rule pt-3 text-[13px]">
            <Link
              to="/dev/compose/b/home"
              className="inline-flex items-center gap-1 text-accent hover:underline"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> Back to search
            </Link>
            <Link to={cardPath(card.id)} className="text-accent hover:underline">
              Graded prices, population and grading math for this print
            </Link>
          </p>
        ) : null}
      </div>

      {card ? (
        <div className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-2 border-t border-border-default bg-surface-chrome px-3 py-2 md:hidden">
          <p className="min-w-0 flex-1 text-[12.5px] leading-tight">
            {reading.verdict.totalCents != null && reading.verdict.pct != null ? (
              <>
                <span className="block font-mono tabular-nums text-ink-primary">
                  {money(reading.verdict.totalCents)}{' '}
                  <span
                    className={
                      reading.verdict.pct < 0
                        ? 'text-gain'
                        : reading.verdict.pct > 0
                          ? 'text-loss'
                          : ''
                    }
                  >
                    {reading.verdict.pct < 0 ? '−' : '+'}
                    {pctLabel(reading.verdict.pct)}
                  </span>
                </span>
                <span className="block truncate text-ink-muted">
                  against the {shortDate(reading.basisDate ?? '')} basis
                </span>
              </>
            ) : (
              <>
                <span className="block font-mono tabular-nums text-ink-primary">
                  {reading.basisCents != null ? money(reading.basisCents) : 'No price on file'}
                </span>
                <span className="block truncate text-ink-muted">{card.name}</span>
              </>
            )}
          </p>
          <button type="button" className="btn-secondary h-11 px-3" onClick={focusPaid}>
            I paid
          </button>
          <button type="button" className="btn-primary h-11 px-3.5" onClick={focusAsk}>
            {reading.askCents != null ? 'Change price' : 'Seller’s price'}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Art on the mat, then the print's name, line and price. Stays put while the paper scrolls. */
function Identity({
  data,
  reading,
  broken,
}: {
  data: CounterData;
  reading: Reading;
  broken: boolean;
}) {
  const { card, isOP, quote } = data;
  const finish = data.finishes.find((f) => f.key === data.finish);
  return (
    <div className="flex lg:block">
      <Mat width="clamp(118px, 24vw, 330px)" className="shrink-0 lg:pr-7">
        {card ? (
          <PrintArt card={card} isOP={isOP} priority broken={broken} />
        ) : (
          <div className="card-art skeleton aspect-[63/88] w-full" aria-label="Loading the print" />
        )}
      </Mat>
      <div className="min-w-0 flex-1 px-3 py-3 sm:px-5 lg:px-7 lg:py-5">
        {card ? (
          <>
            <h1 className="line-clamp-4 font-display text-[clamp(1.3rem,2.2vw,2rem)] font-medium leading-[1.1] tracking-[-0.01em] [overflow-wrap:anywhere]">
              {card.name}
            </h1>
            <p className="mt-1.5 text-[12.5px] leading-snug text-ink-secondary lg:text-[13.5px]">
              {printLine(card, isOP, finish?.label)}
            </p>
            <div className="mt-3 lg:mt-4">
              {data.seriesStatus === 'loading' ? (
                <span className="skeleton block h-9 w-36 rounded" aria-label="Loading the price" />
              ) : (
                <Price
                  value={quote.value}
                  size="xl"
                  unavailableLabel="No price on file"
                  className="max-lg:text-[30px]"
                />
              )}
              {reading.basisCents == null && data.seriesStatus === 'ready' ? (
                <p className="mt-1 text-[12px] leading-snug text-ink-muted">
                  Unknown, not $0. The receipt says why.
                </p>
              ) : null}
            </div>
          </>
        ) : (
          <div className="space-y-2" aria-busy="true">
            <span className="skeleton block h-7 w-4/5 rounded" />
            <span className="skeleton block h-4 w-3/5 rounded" />
            <span className="skeleton block h-9 w-32 rounded" />
          </div>
        )}
      </div>
    </div>
  );
}

/** The one-line price receipt; opens to its sources and the reason this figure won. */
function Receipt({ data, reading, card }: { data: CounterData; reading: Reading; card: AnyCard }) {
  const { quote, isOP } = data;
  const finish = data.finishes.find((f) => f.key === data.finish);
  const stats = reading.stats;
  const lastSource = sourceName(stats?.last.source);
  const catalogCents = toCents(card.marketPrice);
  const asks = finish
    ? (
        [
          ['low', finish.low],
          ['mid', finish.mid],
          ['high', finish.high],
        ] as const
      )
        .map(([k, v]) => [k, toCents(v)] as const)
        .filter((row): row is readonly ['low' | 'mid' | 'high', number] => row[1] != null)
    : [];
  const longest = stats?.gaps.reduce((a, b) => (b.days > a.days ? b : a), stats.gaps[0]);
  const summary =
    reading.basisCents == null
      ? data.seriesStatus === 'loading'
        ? 'Reading'
        : 'No price on file'
      : [
          isOP ? printCode(card, true) : finish?.label,
          isOP ? quote.source : 'NM',
          quote.asOf ? shortDate(quote.asOf) : 'undated',
        ]
          .filter(Boolean)
          .join(' · ');
  return (
    <Slip label="Receipt" summary={summary}>
      <SlipRows
        rows={[
          [
            'Figure',
            reading.basisCents != null
              ? `${money(reading.basisCents)}, a ${quote.kind.toLowerCase()}: a market price, not one sale and not a listing.`
              : 'None. No market price has been recorded for this print and finish.',
          ],
          [
            'Source',
            [quote.source, lastSource ? `latest observation from ${lastSource}` : null]
              .filter(Boolean)
              .join(', '),
          ],
          [
            'Print',
            <>
              {card.name}, {printLine(card, isOP, finish?.label)}{' '}
              <span className="font-mono text-[11.5px] text-ink-muted">
                {printCode(card, isOP)}
              </span>
            </>,
          ],
          [
            'Observed',
            quote.asOf
              ? `${shortDate(quote.asOf, true)}${quote.stale ? '. Stale: nothing newer is on file.' : ''}`
              : 'No dated observation.',
          ],
          [
            'Coverage',
            stats
              ? `${stats.count} observed days, ${shortDate(stats.first.date, true)} to ${shortDate(stats.last.date, true)}; ${
                  longest
                    ? `${stats.gaps.length} gap${stats.gaps.length > 1 ? 's' : ''} over 7 days, the longest ${longest.days} days from ${shortDate(longest.from)}`
                    : 'no gap longer than 7 days'
                }.`
              : 'No observed days on file.',
          ],
          asks.length > 0
            ? [
                'Left out',
                `TCGplayer listings: ${asks.map(([k, c]) => `${k} ${money(c)}`).join(', ')}. Asking prices are never the basis.`,
              ]
            : null,
          catalogCents != null && reading.basisCents != null && catalogCents !== reading.basisCents
            ? [
                'Differs',
                `The catalog record says ${money(catalogCents)}. The basis is the dated observation; they are ${money(Math.abs(catalogCents - reading.basisCents))} (${pctLabel((catalogCents - reading.basisCents) / reading.basisCents)}) apart.`,
              ]
            : null,
          ['Why', quote.note],
        ]}
      />
    </Slip>
  );
}

/** Sibling prints with thumbnails, and the finish when there is more than one. */
function Prints({
  data,
  card,
  basisCents,
}: {
  data: CounterData;
  card: AnyCard;
  basisCents: number | null;
}) {
  const { isOP, prints } = data;
  const others = prints.length > 1;
  return (
    <section aria-labelledby="b-prints-h" className="mt-9">
      <div className="flex items-baseline justify-between gap-3 border-b border-rule-strong pb-1.5">
        <h2 id="b-prints-h" className="text-h2">
          {isOP ? `Prints of ${card.number}` : 'Prints and finishes'}
        </h2>
        <p className="text-meta text-ink-muted">
          {data.printsStatus === 'loading'
            ? 'Looking for sibling prints'
            : others
              ? `${prints.length} ${isOP ? 'share this number' : `prints of this name in ${card.set?.name ?? 'the set'}`}`
              : 'The only print on file'}
        </p>
      </div>
      {data.finishes.length > 1 ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <span className="text-meta text-ink-secondary">Finish</span>
          <div className="segmented" role="group" aria-label="Finish">
            {data.finishes.map((f) => (
              <button
                key={f.key}
                type="button"
                aria-pressed={f.key === data.finish}
                onClick={() => data.setFinish(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <PrintStrip
        className="-mx-4 mt-3 px-4 sm:mx-0 sm:px-0"
        prints={prints}
        currentId={card.id}
        isOP={isOP}
        currentCents={basisCents}
      />
    </section>
  );
}
