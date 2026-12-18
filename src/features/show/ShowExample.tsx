import { money } from '../../components/exchange/rangeMath';

/**
 * What Card Show Mode decides, shown to a visitor before they sign in: one
 * worked table with invented cards, labelled as an example. The arithmetic is
 * done here from the inputs, so the figures always agree with each other.
 */
const BUDGET_CENTS = 30_000;
const SHARE_BPS = 9_000; // pay up to 90% of market when collecting

const PILE: { name: string; detail: string; referenceCents: number | null }[] = [
  { name: 'Holo rare', detail: 'Near Mint', referenceCents: 6_000 },
  { name: 'Full art', detail: 'Near Mint', referenceCents: 4_000 },
  { name: 'Promo', detail: 'No price on file', referenceCents: null },
];

export function ShowExample({ className }: { className?: string }) {
  const priced = PILE.filter((c) => c.referenceCents != null);
  const pricedTotal = priced.reduce((sum, c) => sum + (c.referenceCents ?? 0), 0);
  const maxOffer = Math.min(BUDGET_CENTS, Math.floor((pricedTotal * SHARE_BPS) / 10_000));
  const unpriced = PILE.length - priced.length;
  return (
    <figure className={className} aria-labelledby="show-example-caption">
      <figcaption id="show-example-caption" className="text-meta text-ink-secondary">
        Example table, invented cards · budget {money(BUDGET_CENTS)} · paying up to{' '}
        {SHARE_BPS / 100}% of market
      </figcaption>
      <table className="mt-2 w-full border-collapse text-[14px]">
        <thead>
          <tr className="border-b border-rule text-meta text-ink-muted">
            <th scope="col" className="pb-1.5 pr-3 text-left font-normal">
              Card
            </th>
            <th scope="col" className="pb-1.5 pr-3 text-right font-normal">
              Market
            </th>
            <th scope="col" className="whitespace-nowrap pb-1.5 text-right font-normal">
              Toward offer
            </th>
          </tr>
        </thead>
        <tbody>
          {PILE.map((card) => (
            <tr key={card.name} className="border-b border-rule align-baseline">
              <th scope="row" className="py-2.5 pr-3 text-left font-normal">
                <span className="block font-serif text-[16px] text-ink-primary">{card.name}</span>
                <span className="block text-meta text-ink-muted">{card.detail}</span>
              </th>
              <td className="py-2.5 pr-3 text-right font-mono tabular-nums text-ink-primary">
                {card.referenceCents == null ? 'Unknown' : money(card.referenceCents)}
              </td>
              <td className="py-2.5 text-right font-mono tabular-nums text-ink-secondary">
                {card.referenceCents == null
                  ? 'left out'
                  : money(Math.floor((card.referenceCents * SHARE_BPS) / 10_000))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3">
        <div>
          <dt className="text-meta text-ink-secondary">Most to offer</dt>
          <dd className="font-mono text-[26px] font-medium tabular-nums text-ink-primary">
            {money(maxOffer)}
          </dd>
        </div>
        <div>
          <dt className="text-meta text-ink-secondary">Budget left after</dt>
          <dd className="font-mono text-[26px] tabular-nums text-ink-primary">
            {money(BUDGET_CENTS - maxOffer)}
          </dd>
        </div>
      </dl>
      <p className="mt-3 max-w-[60ch] text-[13.5px] text-ink-secondary">
        {unpriced === 1 ? 'One card has' : `${unpriced} cards have`} no price, so the offer leaves{' '}
        {unpriced === 1 ? 'it' : 'them'} out until you value {unpriced === 1 ? 'it' : 'them'}{' '}
        yourself. An unknown is never counted as $0.
      </p>
    </figure>
  );
}
