import { money } from '../../components/exchange/rangeMath';

/**
 * What a journal entry holds, shown to a visitor before they sign in: one
 * invented entry, labelled as an example. The result is worked out here from
 * the example's inputs, so its figures always agree with each other.
 */
const PAID_CENTS = 5_400;
const MARK_CENTS = 6_100;
const FEE_BPS = 1_300; // example selling fee, 13%
const POSTAGE_CENTS = 100;

export function JournalExample({ className }: { className?: string }) {
  const change = MARK_CENTS - PAID_CENTS;
  const changePct = ((change / PAID_CENTS) * 100).toFixed(1);
  const fees = Math.round((MARK_CENTS * FEE_BPS) / 10_000);
  const net = MARK_CENTS - fees - POSTAGE_CENTS - PAID_CENTS;
  return (
    <figure className={className} aria-labelledby="journal-example-caption">
      <figcaption id="journal-example-caption" className="text-meta text-ink-secondary">
        Example entry, invented card
      </figcaption>
      <div className="mt-2 border-y border-rule py-3">
        <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <span className="font-serif text-[18px] text-ink-primary">Bought a holo rare</span>
          <span className="font-mono text-[15px] tabular-nums text-ink-primary">
            {money(PAID_CENTS)} · Nov 2
          </span>
        </p>
        <dl className="mt-3 grid gap-y-2 text-[14px] sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-x-4">
          <dt className="text-meta text-ink-secondary">Your reason</dt>
          <dd className="text-ink-primary">Finishing the set.</dd>
          <dt className="text-meta text-ink-secondary">What the app said then</dt>
          <dd className="text-ink-primary">
            Fair: inside the card&rsquo;s 30-day range of $48.00 to $63.00. Frozen at that moment.
          </dd>
          <dt className="text-meta text-ink-secondary">Judged after 30 days</dt>
          <dd className="text-ink-primary">
            Market {money(MARK_CENTS)}, {money(change, { signed: true })} (+{changePct}%). Sold at
            that mark, fees and postage would leave{' '}
            <span className="font-mono tabular-nums">{money(net, { signed: true })}</span>.
          </dd>
        </dl>
      </div>
      <p className="mt-3 max-w-[62ch] text-[13.5px] text-ink-secondary">
        The advice and what you did are scored apart, and the result stays hidden until it is
        mature, so nothing is judged with hindsight.
      </p>
    </figure>
  );
}
