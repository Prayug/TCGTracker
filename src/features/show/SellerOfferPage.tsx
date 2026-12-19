import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { show } from '@tcgtracker/shared';
import { PageShell } from '@/components/layout/PageShell';
import { Artwork } from '@/components/exchange/Artwork';
import { Price } from '@/components/exchange/Price';
import { money } from '@/components/exchange/rangeMath';
import { showApi, ShowApiError } from './showApi';

/** What the seller sees: the agreed cards and the offer. Nothing about the buyer. */
export function SellerOfferPage() {
  const { token = '' } = useParams();
  const [offer, setOffer] = useState<show.SellerOffer | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'gone' | 'failed'>('loading');

  useEffect(() => {
    let live = true;
    showApi
      .sellerOffer(token)
      .then((data) => {
        if (!live) return;
        setOffer(data);
        setState('ready');
      })
      .catch((error) => {
        if (live)
          setState(error instanceof ShowApiError && error.status === 404 ? 'gone' : 'failed');
      });
    return () => {
      live = false;
    };
  }, [token]);

  return (
    <PageShell>
      <div className="mx-auto max-w-2xl">
        {state === 'loading' ? <p className="text-ink-muted">Loading the offer</p> : null}
        {state === 'gone' ? (
          <div className="py-8">
            <h1 className="font-serif text-[28px] text-ink-primary">
              This offer link is not available
            </h1>
            <p className="mt-2 text-[15px] text-ink-secondary">
              It may have expired or been withdrawn. Ask the buyer to show you a fresh one.
            </p>
          </div>
        ) : null}
        {state === 'failed' ? (
          <p className="py-8 text-[15px] text-ink-secondary">
            The offer could not be loaded. Check the connection and reload.
          </p>
        ) : null}
        {offer ? (
          <article aria-labelledby="seller-offer-h">
            <header className="border-b border-[var(--rule-strong)] pb-4">
              <h1
                id="seller-offer-h"
                className="font-serif text-[28px] leading-tight text-ink-primary"
              >
                Offer for {offer.cards.reduce((sum, card) => sum + card.quantity, 0)} cards
              </h1>
              <p className="mt-2" data-testid="seller-total">
                <Price value={offer.offer.totalCents / 100} size="xl" allowZero />
              </p>
              <p className="mt-1 text-[14px] text-ink-secondary">
                {money(offer.offer.cashCents)} cash
                {offer.offer.tradeCreditCents > 0
                  ? ` plus ${money(offer.offer.tradeCreditCents)} in cards traded to you`
                  : ''}
                {' · '}valid until{' '}
                {new Date(offer.expiresAt).toLocaleString('en-US', {
                  month: 'short',
                  day: 'numeric',
                  hour: 'numeric',
                  minute: '2-digit',
                })}
              </p>
            </header>
            <ul className="mt-2 divide-y divide-border-subtle">
              {offer.cards.map((card, index) => (
                <li
                  key={`${card.name}-${index}`}
                  className="grid grid-cols-[56px_1fr_auto] items-center gap-3 py-3"
                >
                  <Artwork
                    card={{
                      name: card.name,
                      number: card.number ?? undefined,
                      set: { name: card.setName ?? undefined },
                      images: card.imageUrl ? { small: card.imageUrl } : undefined,
                    }}
                    flat
                    alt=""
                  />
                  <div className="min-w-0">
                    <p className="truncate font-serif text-[18px] text-ink-primary">{card.name}</p>
                    <p className="truncate text-meta text-ink-muted">
                      {[card.number ? `No. ${card.number}` : null, card.setName, card.condition]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  <p className="font-mono text-[14px] tabular-nums text-ink-secondary">
                    × {card.quantity}
                  </p>
                </li>
              ))}
            </ul>
            {offer.tradeCards.length > 0 ? (
              <section className="mt-6" aria-labelledby="seller-trade-h">
                <h2 id="seller-trade-h" className="text-[17px] font-medium text-ink-primary">
                  Cards you receive in trade
                </h2>
                <ul className="mt-1 divide-y divide-border-subtle">
                  {offer.tradeCards.map((card, index) => (
                    <li
                      key={`${card.name}-${index}`}
                      className="flex justify-between gap-3 py-2 text-[14px]"
                    >
                      <span className="truncate font-serif text-ink-primary">{card.name}</span>
                      <span className="font-mono tabular-nums text-ink-secondary">
                        × {card.quantity}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </article>
        ) : null}
      </div>
    </PageShell>
  );
}
