import { useState } from 'react';
import { cost } from '@tcgtracker/shared';
import { MoneyField } from '@/components/exchange/Fields';
import { parseMoney } from '@/components/exchange/rangeMath';
import {
  PURCHASE_CURRENCIES,
  costAssumptionsFor,
  defaultCostOverrides,
  setPreferences,
  usePreferences,
  type CostOverrides,
  type PurchaseCurrency,
} from './preferences';
import { PercentField } from './controls';
import { parsePercentToPpm, ppmToPercentText } from './percent';

type RateKey = 'marketplaceFeePpm' | 'paymentFeePpm';
type CentsKey = 'fixedFeeCents' | 'rawSellerShippingCents' | 'slabSellerShippingCents';

const RATE_FIELDS: { key: RateKey; label: string }[] = [
  { key: 'marketplaceFeePpm', label: 'Marketplace fee' },
  { key: 'paymentFeePpm', label: 'Payment processing' },
];

const CENTS_FIELDS: { key: CentsKey; label: string }[] = [
  { key: 'fixedFeeCents', label: 'Per-order fee' },
  { key: 'rawSellerShippingCents', label: 'Shipping a raw card' },
  { key: 'slabSellerShippingCents', label: 'Shipping a slab' },
];

function centsText(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** Local date, YYYY-MM-DD, for the "edited on" stamp. */
function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Selling fees, shipping, purchase tax and currency, stored in the shared
 * preferences store. After-cost screens read them through useCostAssumptions()
 * (./preferences); a worked sale shows what the current terms leave you.
 */
export function FeeSettings() {
  const preferences = usePreferences();
  const assumptions = costAssumptionsFor(preferences);
  const effective: CostOverrides = preferences.cost ?? defaultCostOverrides(today());

  // Text as typed, so a half-typed "13." is not rewritten under the cursor.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saleText, setSaleText] = useState('100.00');

  const textFor = (key: RateKey | CentsKey | 'purchaseTaxPpm'): string => {
    if (key in drafts) return drafts[key];
    if (key === 'purchaseTaxPpm') return ppmToPercentText(preferences.purchaseTaxPpm);
    if (key === 'marketplaceFeePpm' || key === 'paymentFeePpm') {
      return ppmToPercentText(effective[key]);
    }
    return centsText(effective[key]);
  };

  const commitCost = (patch: Partial<CostOverrides>) => {
    setPreferences({ cost: { ...effective, ...patch, editedOn: today() } });
  };

  const onRate = (key: RateKey | 'purchaseTaxPpm', text: string) => {
    setDrafts((d) => ({ ...d, [key]: text }));
    const ppm = parsePercentToPpm(text);
    if (ppm == null) return;
    if (key === 'purchaseTaxPpm') setPreferences({ purchaseTaxPpm: ppm });
    else commitCost({ [key]: ppm });
  };

  const onCents = (key: CentsKey, text: string) => {
    setDrafts((d) => ({ ...d, [key]: text }));
    const cents = parseMoney(text);
    if (cents == null || cents > 100_000_00) return;
    commitCost({ [key]: cents });
  };

  const invalidRate = (key: RateKey | 'purchaseTaxPpm') =>
    key in drafts && parsePercentToPpm(drafts[key]) == null;
  const invalidCents = (key: CentsKey) => {
    if (!(key in drafts)) return false;
    const cents = parseMoney(drafts[key]);
    return cents == null || cents > 100_000_00;
  };

  const saleCents = parseMoney(saleText);
  const sale =
    saleCents != null && saleCents <= 100_000_000_00
      ? cost.netSale(saleCents, assumptions.rawSale)
      : null;
  const provenance = assumptions.provenance;
  const basis =
    preferences.cost == null
      ? `Shared default estimate${provenance.asOf ? `, as of ${provenance.asOf}` : ''}. Edit any line to use your own terms.`
      : `Your own terms, edited ${preferences.cost.editedOn}.`;

  return (
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,340px)]">
      <div className="min-w-0 space-y-5">
        <div className="grid gap-4 sm:grid-cols-2">
          {RATE_FIELDS.map(({ key, label }) => (
            <PercentField
              key={key}
              label={label}
              value={textFor(key)}
              onChange={(text) => onRate(key, text)}
              invalid={invalidRate(key)}
              hint={
                invalidRate(key) ? 'Enter a percentage such as 13.25' : 'Share of the sale price'
              }
            />
          ))}
          {CENTS_FIELDS.map(({ key, label }) => (
            <MoneyField
              key={key}
              label={label}
              value={textFor(key)}
              onChange={(text) => onCents(key, text)}
              invalid={invalidCents(key)}
              hint={invalidCents(key) ? 'Enter an amount such as 4.50' : undefined}
            />
          ))}
          <PercentField
            label="Sales tax when I buy"
            value={textFor('purchaseTaxPpm')}
            onChange={(text) => onRate('purchaseTaxPpm', text)}
            invalid={invalidRate('purchaseTaxPpm')}
            hint={
              invalidRate('purchaseTaxPpm')
                ? 'Enter a percentage such as 8.25'
                : 'Added to what you paid. 0 if none.'
            }
          />
        </div>

        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div>
            <label htmlFor="settings-currency" className="block text-meta text-ink-secondary">
              Currency for new purchases
            </label>
            <select
              id="settings-currency"
              value={preferences.purchaseCurrency}
              onChange={(e) =>
                setPreferences({ purchaseCurrency: e.target.value as PurchaseCurrency })
              }
              className="mt-1 h-11 rounded-md border border-border-control bg-surface-raised px-3 text-[15px] text-ink-primary focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]"
            >
              {PURCHASE_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          {preferences.cost != null || preferences.purchaseTaxPpm !== 0 ? (
            <button
              type="button"
              onClick={() => {
                setDrafts({});
                setPreferences({ cost: null, purchaseTaxPpm: 0 });
              }}
              className="btn-ghost min-h-[44px]"
            >
              Use the shared defaults
            </button>
          ) : null}
        </div>
        <p className="text-[12.5px] text-ink-muted">
          Market prices are in US dollars. The currency above is the one a new purchase is entered
          in.
        </p>
      </div>

      <figure
        aria-labelledby="fee-example-caption"
        className="order-first min-w-0 self-start border-b border-rule-strong py-4 lg:order-none lg:border-t"
      >
        <MoneyField label="If a raw card sells for" value={saleText} onChange={setSaleText} />
        <figcaption id="fee-example-caption" className="sr-only">
          What you keep from a raw sale on these terms
        </figcaption>
        {sale ? (
          <dl className="mt-4 space-y-1.5 font-mono text-[13.5px] tabular-nums">
            <Line
              label={`Marketplace fee ${ppmToPercentText(assumptions.rawSale.marketplaceFeePpm)}%`}
              cents={-sale.marketplaceFeeCents}
            />
            <Line
              label={`Payment processing ${ppmToPercentText(assumptions.rawSale.paymentFeePpm)}%`}
              cents={-sale.paymentFeeCents}
            />
            <Line label="Per-order fee" cents={-sale.fixedFeeCents} />
            <Line label="Shipping" cents={-sale.sellerShippingCents} />
            <div className="flex items-baseline justify-between gap-3 border-t border-rule pt-2">
              <dt className="font-sans text-[14px] font-medium text-ink-primary">You keep</dt>
              <dd className="text-[20px] font-medium text-ink-primary">
                {cost.formatCents(sale.netCents)}
              </dd>
            </div>
          </dl>
        ) : (
          <p className="mt-4 text-[13px] text-ink-muted">
            Enter a sale price to see what you would keep.
          </p>
        )}
        <p className="mt-3 text-[12px] text-ink-muted">{basis}</p>
      </figure>
    </div>
  );
}

function Line({ label, cents }: { label: string; cents: number }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="min-w-0 font-sans text-[13px] text-ink-secondary">{label}</dt>
      <dd className="shrink-0 text-ink-primary">
        {cents === 0 ? '$0.00' : `−${cost.formatCents(Math.abs(cents))}`}
      </dd>
    </div>
  );
}
