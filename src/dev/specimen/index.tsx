import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Artwork } from '../../components/exchange/Artwork';
import { CardRow, CardRowList, type CardRowItem } from '../../components/exchange/CardRow';
import { EvidenceSnippet } from '../../components/exchange/EvidenceSnippet';
import {
  EditionCaption,
  FeaturedPrint,
  type FeaturedPrintItem,
} from '../../components/exchange/FeaturedPrint';
import { ConditionPicker, MoneyField } from '../../components/exchange/Fields';
import { MiniSeries } from '../../components/exchange/MiniSeries';
import { Price } from '../../components/exchange/Price';
import { PriceReceipt, type ReceiptComparison } from '../../components/exchange/PriceReceipt';
import { FamilyScale, PrintStrip, SpineBand } from '../../components/exchange/PrintStrip';
import { RangeMarker, type RangeMark } from '../../components/exchange/RangeMarker';
import { ShelfList } from '../../components/exchange/ShelfList';
import { EmptyState, ErrorState, LoadingRows } from '../../components/exchange/States';
import { StepPriceChart } from '../../components/exchange/StepPriceChart';
import { flyBetween, settleInto } from '../../components/exchange/motion';
import { useStableSelection } from '../../components/exchange/useStableSelection';
import {
  cleanSeries,
  dayNumber,
  judge,
  money,
  parseMoney,
  seriesStats,
  shortDate,
  toCents,
  verdictCopy,
  type Condition,
  type Obs,
} from '../../components/exchange/rangeMath';
import {
  compareFigures,
  fetchCardQuote,
  isAmbiguousQuote,
  type ServerCardQuote,
} from '../../features/card-research/quote';
import { FilterChip } from '../../components/layout/PageShell';
import { useFamily, useObserved, usePokemonSets } from '../compositions/c/useFamily';
import { artOf, toPrintFrame } from './family';

function Block({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="border-t border-rule-strong pt-4">
      <h2 className="text-h2">{title}</h2>
      {note ? <p className="mt-1 max-w-[68ch] text-meta text-ink-muted">{note}</p> : null}
      <div className="mt-5">{children}</div>
    </section>
  );
}

/** A card's first raw frame and its observed series, for the data-state samples. */
function useSample(id: string) {
  const family = useFamily(id);
  const sibling = family.siblings.find((s) => s.kind !== 'grade') ?? null;
  const observed = useObserved(sibling);
  return { family, sibling, points: observed.points, loading: observed.loading };
}

function observedBand(points: Obs[]) {
  const series = cleanSeries(points);
  const stats = seriesStats(series);
  if (!stats) return { series, stats: null, observed: null };
  return {
    series,
    stats,
    observed: {
      low: { cents: toCents(stats.low.price) as number, day: stats.low.date },
      high: { cents: toCents(stats.high.price) as number, day: stats.high.date },
      days: stats.count,
      since: stats.first.date,
    },
  };
}

function useServerQuote(cardId: string, enabled: boolean): ServerCardQuote | null {
  const [state, setState] = useState<{ id: string; quote: ServerCardQuote | null }>({
    id: cardId,
    quote: null,
  });
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    fetchCardQuote(cardId, { game: 'pokemon', signal: controller.signal })
      .then((q) => setState({ id: cardId, quote: q && !isAmbiguousQuote(q) ? q : null }))
      .catch(() => setState({ id: cardId, quote: null }));
    return () => controller.abort();
  }, [cardId, enabled]);
  return state.id === cardId ? state.quote : null;
}

function SampleRange({ id, label }: { id: string; label: string }) {
  const sample = useSample(id);
  const band = observedBand(sample.points);
  const last = band.stats?.last;
  const marks: RangeMark[] = last
    ? [
        {
          key: 'basis',
          label: 'Basis',
          cents: toCents(last.price) as number,
          tone: 'basis',
          detail: `Latest observation, ${shortDate(last.date, true)}.`,
        },
      ]
    : [];
  return (
    <div>
      <p className="mb-2 text-h3">{label}</p>
      {sample.loading || sample.family.status === 'loading' ? (
        <div className="skeleton h-14 rounded" aria-hidden />
      ) : (
        <>
          <RangeMarker marks={marks} observed={band.observed} />
          <MiniSeries className="mt-3" points={sample.points} label={label} height={72} />
        </>
      )}
    </div>
  );
}

export function SpecimenRoute() {
  const [params] = useSearchParams();
  const cardId = params.get('card') ?? 'swsh7-215';
  const family = useFamily(cardId);
  const sets = usePokemonSets(!family.isOnePiece);
  const frames = useMemo(
    () => family.siblings.map((s) => toPrintFrame(s, sets)),
    [family.siblings, sets]
  );
  const keys = frames.map((f) => f.key);
  const [selectedKey, select] = useStableSelection(`tcg.specimen.print:${cardId}`, keys);
  const selected = family.siblings.find((s) => s.key === selectedKey) ?? null;
  const { points, loading } = useObserved(selected);
  const server = useServerQuote(cardId, !family.isOnePiece);
  const band = useMemo(() => observedBand(points), [points]);
  const [cursor, setCursor] = useState<string | null>(null);
  const gap = useSample('swsh7-100');

  const [ask, setAsk] = useState('1350');
  const [shipping, setShipping] = useState('');
  const [paid, setPaid] = useState('1100');
  const [targetCents, setTargetCents] = useState<number | null>(120000);
  const [condition, setCondition] = useState<Condition>('NM');
  const [added, setAdded] = useState<Record<string, boolean>>({});
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [windowKey, setWindowKey] = useState('90');
  const [chips, setChips] = useState<Record<string, boolean>>({ Holofoil: true });

  if (family.status === 'missing') {
    return <EmptyState title={`No card ${cardId} on this server`} />;
  }
  if (family.status === 'loading' || !family.anchor || !selected) {
    return (
      <div className="p-6">
        <LoadingRows rows={6} label="Loading the specimen" />
      </div>
    );
  }

  const anchor = family.anchor;
  const set = sets.get(anchor.set.id.toLowerCase());
  const year = set?.releaseDate?.slice(0, 4);
  const basisCents = selected.price != null ? toCents(selected.price) : null;
  const first = band.stats?.first;
  const last = band.stats?.last;
  const featured: FeaturedPrintItem[] = family.siblings.slice(0, 8).map((s, i) => ({
    frame: frames[i],
    name: anchor.name,
    caption: s.printLine.split(' · ').concat(year && s.kind === 'finish' ? [year] : []),
    basis:
      s.key === selectedKey && server && s.kind === 'finish'
        ? `${server.receipt.source?.marketplaceLabel ?? ''} ${server.receipt.source?.kindLabel.toLowerCase() ?? ''} · ${server.receipt.line.condition} · ${server.receipt.line.date ?? 'no date'}`
        : `${s.priceKind} · ${s.label}`,
    series: s.key === selectedKey && !loading ? points : s.key === selectedKey ? undefined : [],
    change:
      s.key === selectedKey && first && last && first.date !== last.date
        ? {
            amount: last.price - first.price,
            pct: ((last.price - first.price) / first.price) * 100,
            since: shortDate(first.date),
          }
        : null,
  }));

  const askCents = parseMoney(ask);
  const shippingCents = parseMoney(shipping);
  const paidCents = parseMoney(paid);
  const marks: RangeMark[] = [];
  if (basisCents != null) {
    marks.push({
      key: 'basis',
      label: 'Basis',
      cents: basisCents,
      tone: 'basis',
      detail: `Basis ${money(basisCents)}: ${selected.priceKind.toLowerCase()} for ${selected.label}.`,
    });
  }
  if (askCents != null) {
    marks.push({
      key: 'ask',
      label: 'Seller',
      cents: askCents + (shippingCents ?? 0),
      tone: 'ask',
      detail: `Seller asks ${money(askCents)}${shippingCents ? ` plus ${money(shippingCents)} shipping` : ''}.`,
    });
  }
  if (paidCents != null) {
    marks.push({
      key: 'paid',
      label: 'Paid',
      cents: paidCents,
      tone: 'paid',
      detail: `You paid ${money(paidCents)} (entered here, kept in this browser).`,
    });
  }
  if (targetCents != null) {
    marks.push({
      key: 'target',
      label: 'Target',
      cents: targetCents,
      tone: 'target',
      detail: `Your target ${money(targetCents)}. Left and right arrows move it.`,
    });
  }
  const verdict = judge({
    askCents,
    shippingCents,
    basisCents,
    observedCents: band.series.map((p) => toCents(p.price) as number),
  });
  const copy = verdictCopy(verdict, {
    basisCents,
    basisDate: last?.date ?? null,
    low: band.stats?.low ?? null,
    high: band.stats?.high ?? null,
    condition,
    shippingCents,
  });

  const psa10 = family.siblings.find((s) => s.kind === 'grade' && s.label === 'PSA 10');
  const comparison: ReceiptComparison | undefined =
    server && psa10?.graded
      ? (() => {
          const a = {
            label: 'Raw',
            value: server.receipt.amounts.normalized
              ? Number(server.receipt.amounts.normalized.decimal)
              : null,
            kind: server.receipt.source?.kind ?? null,
            marketplace: server.receipt.source?.marketplace ?? null,
            finish: server.quote.identity.finish,
            condition: server.receipt.line.condition,
            day: server.receipt.line.day,
          };
          const b = {
            label: 'PSA 10',
            value: psa10.price,
            kind: 'graded_guide' as const,
            marketplace: 'pricecharting' as const,
            finish: server.quote.identity.finish,
            condition: 'PSA 10',
            day: family.gradedFetchedAt ? family.gradedFetchedAt.slice(0, 10) : null,
          };
          return {
            a: { label: a.label, amount: server.receipt.line.amount },
            b: {
              label: b.label,
              amount: b.value != null ? money(toCents(b.value) as number) : null,
            },
            result: compareFigures(a, b),
          };
        })()
      : undefined;

  const rows: CardRowItem[] = family.siblings
    .filter((s) => s.kind !== 'grade')
    .slice(0, 4)
    .map((s, i) => ({
      id: s.key,
      art: artOf(s.card, s.band),
      name: s.card.name,
      number: s.card.number,
      setName: s.band.name,
      finish: s.kind === 'finish' ? s.label.replace(/, raw$/, '') : null,
      game: family.isOnePiece ? 'onepiece' : 'pokemon',
      price: s.price,
      basis: s.price != null ? 'NM · latest' : null,
      change:
        s.key === selectedKey && first && last
          ? { pct: ((last.price - first.price) / first.price) * 100, period: '130d' }
          : { pct: null, period: '30d' },
      owned: i === 0 ? 2 : 0,
      pocket: i === 1 ? 'Eeveelutions · p. 4 · pocket 7' : null,
    }));

  return (
    <div className="mx-auto w-full max-w-[1440px] space-y-10 px-4 pb-24 pt-4 sm:px-6 lg:px-8">
      <header>
        <h1 className="text-h1 font-display">Specimen</h1>
        <p className="mt-1 max-w-[68ch] text-meta text-ink-muted">
          The kit on this server&apos;s data for <span className="font-mono">{cardId}</span>. Add{' '}
          <span className="font-mono">?card=ID</span> for another print. Development only.
        </p>
      </header>

      <SpineBand
        code={anchor.set.id}
        name={anchor.set.name}
        era={set?.eraLabel}
        released={set?.releaseDate ? shortDate(set.releaseDate.replace(/\//g, '-'), true) : null}
        game={family.isOnePiece ? 'One Piece Card Game' : null}
        logo={set?.images?.logo}
      >
        <span className="text-meta text-ink-muted">{frames.length} frames on file</span>
      </SpineBand>

      <Block
        title="Featured print"
        note="Full art, edition caption, one number with its basis, the observed series, one action. Frames preview on hover or focus; a click, arrow keys or a swipe across the art selects."
      >
        <FeaturedPrint
          items={featured}
          selectedKey={featured.some((f) => f.frame.key === selectedKey) ? selectedKey : keys[0]}
          onSelect={select}
          label={`Prints and holders of ${anchor.name}`}
          action={{ label: 'Check a seller’s price', to: `/card/${anchor.id}` }}
          reason="Featured because it is the print this specimen was opened for."
        >
          <PriceReceipt receipt={server?.receipt ?? null} comparison={comparison} />
        </FeaturedPrint>
      </Block>

      <Block
        title="The sheet and one scale"
        note="Every sibling as a numbered frame, filed by set. The same numbers sit on one log scale."
      >
        <PrintStrip
          frames={frames}
          selectedKey={selectedKey}
          onSelect={select}
          pending={family.pending}
          label={`Every print and holder of ${anchor.name}`}
        />
        <FamilyScale className="mt-6" frames={frames} selectedKey={selectedKey} onSelect={select} />
      </Block>

      <Block
        title="Is the seller’s price good for this copy?"
        note="The first decision on card research: a quote, shipping and condition against the ruled range."
      >
        <div className="grid max-w-[46rem] grid-cols-2 gap-3 sm:grid-cols-[1fr_1fr_1.4fr]">
          <MoneyField
            label="Seller’s price"
            value={ask}
            onChange={setAsk}
            invalid={ask !== '' && askCents == null}
            hint={ask !== '' && askCents == null ? 'Enter dollars and cents.' : undefined}
          />
          <MoneyField label="Shipping" value={shipping} onChange={setShipping} />
          <ConditionPicker
            className="col-span-2 sm:col-span-1"
            value={condition}
            onChange={setCondition}
          />
        </div>
        <MoneyField
          className="mt-3 max-w-[14rem]"
          label="You paid"
          value={paid}
          onChange={setPaid}
          placeholder="not entered"
        />
        <RangeMarker
          className="mt-5 max-w-[60rem]"
          marks={marks}
          observed={band.observed}
          onTarget={setTargetCents}
        />
        <div className="mt-4 max-w-[60rem] border-l-2 border-ink-primary pl-3" aria-live="polite">
          <p className="font-display text-[20px] leading-snug text-ink-primary">{copy.headline}</p>
          {copy.lines.map((line) => (
            <p key={line} className="mt-1 text-[13.5px] text-ink-secondary">
              {line}
            </p>
          ))}
        </div>
        <div className="mt-8 grid gap-8 md:grid-cols-3">
          <SampleRange id="swsh7-150" label="Flat series (swsh7-150)" />
          <SampleRange id="swsh7-151" label="One observation (swsh7-151)" />
          <SampleRange id="swsh7-152" label="No price (swsh7-152)" />
        </div>
      </Block>

      <Block
        title="Price receipt"
        note="One line at rest; opened in place. The second is open with a reconciliation of two amounts."
      >
        <div className="grid gap-8 lg:grid-cols-2">
          <PriceReceipt receipt={server?.receipt ?? null} showAmount />
          <PriceReceipt receipt={server?.receipt ?? null} comparison={comparison} defaultOpen />
          <PriceReceipt
            receipt={null}
            label="Basis"
            fallback={{
              line: 'Holofoil · NM · no date',
              rows: [
                ['Source', 'Catalog snapshot'],
                ['Note', 'No dated reading is on file, so this is the catalog copy.'],
              ],
            }}
          />
        </div>
      </Block>

      <Block
        title="Card rows"
        note="Dense list (two lines on a phone) and gallery. Up and down arrows move between rows."
      >
        <CardRowList label="Prints of this card">
          {rows.map((item) => (
            <CardRow
              key={item.id}
              item={item}
              href={`/card/${anchor.id}`}
              expanded={openRow === item.id}
              onExpandedChange={(open) => setOpenRow(open ? item.id : null)}
              action={{
                label: 'Add to vault',
                doneLabel: 'In vault',
                done: added[item.id],
                onClick: () => setAdded((a) => ({ ...a, [item.id]: !a[item.id] })),
              }}
            >
              <MiniSeries points={item.id === selectedKey ? points : []} label={item.name} />
            </CardRow>
          ))}
        </CardRowList>
        <CardRowList layout="gallery" label="Prints of this card, gallery" className="mt-8">
          {rows.map((item) => (
            <CardRow
              key={item.id}
              item={item}
              layout="gallery"
              href={`/card/${anchor.id}`}
              action={{ label: 'Add to vault', onClick: () => undefined }}
            />
          ))}
        </CardRowList>
      </Block>

      <Block
        title="Observed-price charts"
        note="Step lines, a point per observation, gaps dashed and ticked, one cursor shared by both charts. Focus a chart and use the arrow keys."
      >
        <div className="grid gap-8 lg:grid-cols-2">
          <div>
            <p className="mb-2 text-h3">{selected.label}</p>
            <MiniSeries
              points={points}
              label={selected.label}
              cursorDay={cursor}
              onCursorDay={setCursor}
            />
          </div>
          <div>
            <p className="mb-2 text-h3">A nine-day gap (swsh7-100)</p>
            <MiniSeries
              points={gap.points}
              label="swsh7-100"
              cursorDay={cursor}
              onCursorDay={setCursor}
            />
          </div>
        </div>
        <div className="mt-8 grid gap-8 lg:grid-cols-2">
          <StepPriceChart
            title="Last 60 days, day labels"
            height={200}
            cursorDay={cursor}
            onCursorDay={setCursor}
            series={[
              {
                key: 'recent',
                label: selected.label,
                color: 'var(--ink-primary)',
                points: band.series.slice(-61),
              },
            ]}
            emptyText="No observed prices on file for this print."
          />
          <StepPriceChart
            title="With a gap, a marker and an asking series"
            height={200}
            gapDays={7}
            markers={
              gap.points.length > 40 ? [{ date: gap.points[40].date, label: 'Example marker' }] : []
            }
            series={[
              { key: 'obs', label: 'Observed', color: 'var(--ink-primary)', points: gap.points },
              {
                key: 'ask',
                label: 'Lowest listing',
                color: 'var(--accent)',
                kind: 'ask',
                points: cleanSeries(gap.points)
                  .filter((_, i) => i % 6 === 0)
                  .map((p) => ({ date: p.date, price: Math.round(p.price * 108) / 100 })),
              },
            ]}
            emptyText="No observed prices on file for this print."
          />
        </div>
        <StepPriceChart
          className="mt-6"
          title="Nothing observed"
          series={[]}
          emptyText="No observed prices on file for swsh7-152, so no chart is drawn."
        />
      </Block>

      <Block
        title="Evidence snippets"
        note="Shown only when every placeholder is supported. The second and third below are unsupported and render nothing."
      >
        <div className="space-y-2">
          {last && first ? (
            <EvidenceSnippet
              template="{name} moved {change} since {since}."
              values={{
                name: anchor.name,
                change: money(Math.round((last.price - first.price) * 100), { signed: true }),
                since: shortDate(first.date),
              }}
              to="#observed"
              rowsLabel={`See the ${band.series.length} observations`}
              rows={band.series.length}
            />
          ) : null}
          <EvidenceSnippet
            template="You need {count} cards. {n} are under your targets."
            values={{ count: 12, n: null }}
            to="/wishlist"
            rowsLabel="See them"
          />
          <EvidenceSnippet
            template="A 9 loses {amount} after fees."
            values={{ amount: '$41.20' }}
            to="/grading"
            rowsLabel="See the fee lines"
            rows={0}
          />
        </div>
      </Block>

      <Block
        title="Artwork failures"
        note="When no art loads the frame becomes a plate with the real number, set code and print name, inked from the print."
      >
        <div className="flex flex-wrap items-end gap-6">
          {[220, 130, 64, 40].map((w) => (
            <div key={w} style={{ width: w }}>
              <Artwork card={artOf(anchor)} printName={selected.label} forcePlate />
              <p className="mt-1 font-mono text-[11px] text-ink-muted">{w}px</p>
            </div>
          ))}
          <div style={{ width: 130 }}>
            <Artwork card={artOf(anchor)} printName={selected.label} />
            <p className="mt-1 font-mono text-[11px] text-ink-muted">art on file</p>
          </div>
        </div>
      </Block>

      <Block title="Motion" note="Transform and opacity only; skipped under reduced motion.">
        <div className="flex flex-wrap items-center gap-6">
          <div id="specimen-from" className="w-[48px]">
            <Artwork card={artOf(anchor)} flat />
          </div>
          <div id="specimen-to" className="w-[110px] border border-dashed border-rule-strong p-1">
            <Artwork card={artOf(anchor)} flat />
          </div>
          <button
            type="button"
            className="h-10 rounded-md border border-ink-primary px-3 text-[13.5px]"
            onClick={() => {
              const from = document.getElementById('specimen-from');
              const to = document.getElementById('specimen-to');
              if (from && to) flyBetween(from, to);
            }}
          >
            Travel to detail
          </button>
          <button
            type="button"
            className="h-10 rounded-md border border-border-strong px-3 text-[13.5px]"
            onClick={() => {
              const to = document.getElementById('specimen-to');
              if (to) settleInto(to);
            }}
          >
            Settle into pocket
          </button>
        </div>
      </Block>

      <Block
        title="On the shelf"
        note="Home’s numbered list of reference prints. Choosing one makes it the featured print. A row can carry its move over a window (an arrow and a signed percent), for lists such as “Moving this week”."
      >
        <ShelfList
          className="max-w-[30rem]"
          currentId={selectedKey}
          onPick={select}
          items={[
            ...family.siblings
              .filter((s) => s.kind !== 'grade')
              .slice(0, 3)
              .map((s) => ({
                id: s.key,
                art: artOf(s.card, s.band),
                name: s.card.name,
                meta: `${s.band.name} · No. ${s.card.number}`,
                price: s.price,
                change:
                  s.key === selectedKey && first && last && first.date !== last.date
                    ? {
                        pct: ((last.price - first.price) / first.price) * 100,
                        period: `${dayNumber(last.date) - dayNumber(first.date)}d`,
                      }
                    : { pct: null, period: '7d' },
              })),
            { id: 'loading-row' },
            { id: 'missing-row', missing: true },
          ]}
        />
      </Block>

      <Block
        title="Touch targets"
        note="Segmented controls and filter chips are 44px tall on a touch screen and at phone widths; with a mouse on a wider screen they keep their compact sizes (28px and 32px)."
      >
        <div className="flex flex-wrap items-center gap-4">
          <div className="segmented" role="group" aria-label="Observed over">
            {[
              ['30', '30 days'],
              ['90', '90 days'],
              ['all', 'All'],
            ].map(([key, text]) => (
              <button
                key={key}
                type="button"
                aria-pressed={windowKey === key}
                onClick={() => setWindowKey(key)}
              >
                {text}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {['Holofoil', 'Reverse', 'Graded', 'JP'].map((chip) => (
              <FilterChip
                key={chip}
                active={Boolean(chips[chip])}
                onClick={() => setChips((c) => ({ ...c, [chip]: !c[chip] }))}
              >
                {chip}
              </FilterChip>
            ))}
          </div>
        </div>
      </Block>

      <Block title="Typography, spacing and actions">
        <div className="grid gap-8 lg:grid-cols-2">
          <div className="min-w-0 space-y-3">
            <EditionCaption
              name={anchor.name}
              parts={[
                anchor.set.name,
                `No. ${anchor.number}`,
                'Holofoil',
                `English, ${year ?? ''}`,
              ]}
              size="lg"
              as="p"
            />
            <p className="text-h1 font-display">Page title, Newsreader 26 to 30</p>
            <p className="text-h2">Section heading, Plex Sans 17</p>
            <p className="text-h3">Sub-heading, Plex Sans 14</p>
            <p className="text-[14px]">Body, Plex Sans 14 on a 68-character measure.</p>
            <p className="text-meta text-ink-muted">Metadata, Plex Sans 12.5, muted ink.</p>
            <p className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
              <Price value={selected.price} size="xl" />
              <Price value={selected.price} size="lg" />
              <Price value={selected.price} size="md" />
              <Price value={null} size="md" />
            </p>
          </div>
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <button className="h-11 rounded-md bg-ink-primary px-4 text-[14px] font-medium text-surface-base">
                Primary
              </button>
              <button className="h-11 rounded-md border border-ink-primary px-4 text-[14px] font-medium text-ink-primary">
                Secondary
              </button>
              <button className="h-11 px-2 text-[14px] text-accent underline-offset-2 hover:underline">
                Quiet link
              </button>
              <button
                disabled
                className="h-11 rounded-md border border-border-default px-4 text-[14px] text-ink-disabled"
              >
                Disabled
              </button>
            </div>
            <div
              className="flex flex-wrap items-end gap-2"
              aria-label="Spacing scale, 4 pixel base"
            >
              {[4, 8, 12, 16, 24, 32, 40].map((s) => (
                <span key={s} className="text-center font-mono text-[10.5px] text-ink-muted">
                  <span className="block bg-ink-primary" style={{ width: s, height: s }} />
                  {s}
                </span>
              ))}
            </div>
            <LoadingRows rows={2} label="Loading rows" />
            <EmptyState title="Nothing here yet">An empty state says what to do next.</EmptyState>
            <ErrorState onRetry={() => undefined}>The price service did not answer.</ErrorState>
          </div>
        </div>
      </Block>
    </div>
  );
}
