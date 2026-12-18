import { useId, useState } from 'react';
import {
  VAULT_ACQUISITIONS,
  VAULT_LIMITS,
  parseMoneyToCents,
  realizedCents,
} from '@tcgtracker/shared';
import type { CostBasis, VaultAcquisition, VaultLot, VaultLotPatch } from '@tcgtracker/shared';
import { Modal } from '../../../components/common/Modal';
import { MoneyField } from '../../../components/exchange/Fields';
import { VaultLocalError, vaultClient } from '../sync';
import { centsText } from './csv';
import { CONDITION_NAME, costLabel, money, signedMoney } from './lotModel';

/** What the ledger shows after a change: a sentence and the id that undoes it. */
export interface LedgerChange {
  mutationId: string;
  label: string;
}

type CostChoice = 'known' | 'unknown' | 'legacy_unverified';

const ACQUISITION_NAME: Record<VaultAcquisition, string> = {
  purchase: 'Bought',
  gift: 'Gift',
  pull: 'Pulled from a pack',
  trade: 'Traded for',
  other: 'Other',
};

const field =
  'mt-1 block min-h-[44px] w-full rounded-md border border-border-control bg-surface-base px-3 text-[14px] text-ink-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';
const labelCls = 'block text-meta text-ink-secondary';

function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function message(error: unknown): string {
  if (error instanceof VaultLocalError) return error.message;
  return error instanceof Error ? error.message : 'That change could not be saved.';
}

function DialogHeader({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="px-5 pt-5">
      <h2 className="font-serif text-[22px] leading-tight text-ink-primary">{title}</h2>
      {meta ? <p className="mt-1 text-meta text-ink-muted">{meta}</p> : null}
    </div>
  );
}

function Footer({
  onCancel,
  submitLabel,
  form,
  busy,
}: {
  onCancel: () => void;
  submitLabel: string;
  form: string;
  busy?: boolean;
}) {
  return (
    <div className="flex justify-end gap-2 px-5 py-3">
      <button type="button" className="btn-ghost min-h-[44px]" onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" form={form} className="btn-primary min-h-[44px]" disabled={busy}>
        {submitLabel}
      </button>
    </div>
  );
}

/** Cost state and amount, shared by the lot editor and bulk edit. */
function CostFields({
  choice,
  setChoice,
  amount,
  setAmount,
  allowUnverified,
  invalid,
}: {
  choice: CostChoice;
  setChoice: (c: CostChoice) => void;
  amount: string;
  setAmount: (t: string) => void;
  allowUnverified: boolean;
  invalid: boolean;
}) {
  const name = useId();
  const options: Array<{ id: CostChoice; label: string; hint: string }> = [
    { id: 'known', label: 'Paid', hint: '$0.00 is a real answer: a gift, a pull or a trade.' },
    { id: 'unknown', label: 'Not recorded', hint: 'Left out of cost and gain until you add it.' },
  ];
  if (allowUnverified) {
    options.push({
      id: 'legacy_unverified',
      label: 'Keep as unverified',
      hint: 'An older import filled this in. It stays out of gain until confirmed.',
    });
  }
  return (
    <fieldset>
      <legend className={labelCls}>Paid per copy</legend>
      <div className="mt-1 grid gap-1">
        {options.map((o) => (
          <label
            key={o.id}
            className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md px-2 py-2 hover:bg-surface-hover"
          >
            <input
              type="radio"
              name={name}
              className="mt-1"
              checked={choice === o.id}
              onChange={() => setChoice(o.id)}
            />
            <span className="text-[14px] text-ink-primary">
              {o.label}
              <span className="block text-meta text-ink-muted">{o.hint}</span>
            </span>
          </label>
        ))}
      </div>
      {choice !== 'unknown' ? (
        <MoneyField
          className="mt-2"
          label={choice === 'known' ? 'Amount per copy' : 'Unverified amount per copy'}
          value={amount}
          onChange={setAmount}
          invalid={invalid}
          hint={invalid ? 'Enter an amount, for example 40.00' : undefined}
        />
      ) : null}
    </fieldset>
  );
}

function costFrom(choice: CostChoice, amount: string): CostBasis | null {
  if (choice === 'unknown') return { state: 'unknown' };
  const cents = parseMoneyToCents(amount);
  if (cents === null) return null;
  return { state: choice, unitCents: cents };
}

/** Correct one lot: copies, condition, cost, how and when it was acquired, notes, grade. */
export function LotEditor({
  lot,
  onClose,
  onDone,
}: {
  lot: VaultLot;
  onClose: () => void;
  onDone: (change: LedgerChange) => void;
}) {
  const form = useId();
  const sold = lot.sales.filter((s) => s.voidedAt === null).reduce((n, s) => n + s.quantity, 0);
  const [quantity, setQuantity] = useState(String(lot.quantity));
  const [condition, setCondition] = useState(lot.condition);
  const [choice, setChoice] = useState<CostChoice>(lot.cost.state);
  const [amount, setAmount] = useState(
    lot.cost.state === 'unknown' ? '' : centsText(lot.cost.unitCents)
  );
  const [acquisition, setAcquisition] = useState<VaultAcquisition | ''>(lot.acquisition ?? '');
  const [acquiredAt, setAcquiredAt] = useState((lot.acquiredAt ?? '').slice(0, 10));
  const [notes, setNotes] = useState(lot.notes ?? '');
  const [company, setCompany] = useState(lot.grade?.company ?? '');
  const [grade, setGrade] = useState(lot.grade?.grade ?? '');
  const [cert, setCert] = useState(lot.grade?.certNumber ?? '');
  const [error, setError] = useState<string | null>(null);
  const [amountInvalid, setAmountInvalid] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const patch: VaultLotPatch = {};
    const qty = Number(quantity);
    if (!Number.isSafeInteger(qty) || qty < (sold > 0 ? 0 : 1)) {
      return setError(
        sold > 0
          ? 'Copies held must be 0 or more.'
          : 'Copies held must be 1 or more. To remove the lot, delete it.'
      );
    }
    if (qty !== lot.quantity) patch.quantity = qty;
    if (condition !== lot.condition) patch.condition = condition;
    const cost = costFrom(choice, amount);
    if (!cost) return setAmountInvalid(true);
    setAmountInvalid(false);
    const sameCost =
      cost.state === lot.cost.state &&
      (cost.state === 'unknown' ||
        (lot.cost.state !== 'unknown' && cost.unitCents === lot.cost.unitCents));
    if (!sameCost) patch.cost = cost;
    if ((acquisition || null) !== lot.acquisition) patch.acquisition = acquisition || null;
    if (acquiredAt !== (lot.acquiredAt ?? '').slice(0, 10)) patch.acquiredAt = acquiredAt || null;
    if ((notes.trim() || null) !== lot.notes) patch.notes = notes.trim() || null;
    const nextGrade =
      company.trim() && grade.trim()
        ? { company: company.trim(), grade: grade.trim(), certNumber: cert.trim() || null }
        : null;
    if ((company.trim() || grade.trim()) && !nextGrade)
      return setError('A graded copy needs both the company and the grade.');
    if (JSON.stringify(nextGrade) !== JSON.stringify(lot.grade ?? null)) patch.grade = nextGrade;
    if (Object.keys(patch).length === 0) return onClose();
    try {
      const { mutationId } = vaultClient.applyTransaction({
        ops: [{ type: 'lot.update', lotId: lot.lotId, patch }],
        kind: 'edit',
        label: `Edited ${lot.cardName}`,
      });
      onDone({ mutationId, label: `Saved ${lot.cardName}.` });
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="medium"
      ariaLabel={`Edit lot of ${lot.cardName}`}
      header={
        <DialogHeader
          title={lot.cardName}
          meta={`Edit this lot · ${costLabel(lot.cost, lot.acquisition)}`}
        />
      }
      footer={<Footer onCancel={onClose} submitLabel="Save lot" form={form} />}
    >
      <form id={form} onSubmit={submit} className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <label className={labelCls}>
            Copies held
            <input
              className={field}
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </label>
          <label className={labelCls}>
            Condition
            <select
              className={field}
              value={condition}
              onChange={(e) => setCondition(e.target.value)}
            >
              {Object.entries(CONDITION_NAME).map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
              {!(lot.condition in CONDITION_NAME) ? (
                <option value={lot.condition}>{lot.condition}</option>
              ) : null}
            </select>
          </label>
        </div>
        {sold > 0 ? (
          <p className="text-meta text-ink-muted">
            {sold} sold from this lot; sales are listed under it.
          </p>
        ) : null}
        <CostFields
          choice={choice}
          setChoice={setChoice}
          amount={amount}
          setAmount={setAmount}
          allowUnverified={lot.cost.state === 'legacy_unverified'}
          invalid={amountInvalid}
        />
        <div className="grid grid-cols-2 gap-3">
          <label className={labelCls}>
            How acquired
            <select
              className={field}
              value={acquisition}
              onChange={(e) => setAcquisition(e.target.value as VaultAcquisition | '')}
            >
              <option value="">Not recorded</option>
              {VAULT_ACQUISITIONS.map((a) => (
                <option key={a} value={a}>
                  {ACQUISITION_NAME[a]}
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            Acquired on
            <input
              className={field}
              type="date"
              value={acquiredAt}
              onChange={(e) => setAcquiredAt(e.target.value)}
            />
          </label>
        </div>
        <label className={labelCls}>
          Cost notes
          <textarea
            className={`${field} min-h-[88px] py-2`}
            maxLength={VAULT_LIMITS.notesLength}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Where it came from, what was included"
          />
        </label>
        <fieldset className="grid grid-cols-3 gap-3">
          <legend className={labelCls}>Graded slab (leave blank for a raw copy)</legend>
          <label className={labelCls}>
            Company
            <input
              className={field}
              value={company}
              onChange={(e) => setCompany(e.target.value)}
              placeholder="PSA"
            />
          </label>
          <label className={labelCls}>
            Grade
            <input
              className={field}
              value={grade}
              onChange={(e) => setGrade(e.target.value)}
              placeholder="10"
            />
          </label>
          <label className={labelCls}>
            Cert
            <input className={field} value={cert} onChange={(e) => setCert(e.target.value)} />
          </label>
        </fieldset>
        {error ? (
          <p role="alert" className="text-[13px] text-loss">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/** Record a sale of some or all copies in a lot, with fees and the realized result. */
export function SellDialog({
  lot,
  onClose,
  onDone,
}: {
  lot: VaultLot;
  onClose: () => void;
  onDone: (change: LedgerChange) => void;
}) {
  const form = useId();
  const [quantity, setQuantity] = useState('1');
  const [price, setPrice] = useState('');
  const [fees, setFees] = useState('');
  const [soldAt, setSoldAt] = useState(today());
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const qty = Number(quantity);
  const unit = parseMoneyToCents(price);
  const feeCents = fees.trim() === '' ? 0 : parseMoneyToCents(fees);
  const validQty = Number.isSafeInteger(qty) && qty >= 1 && qty <= lot.quantity;
  const result =
    validQty && unit !== null && feeCents !== null
      ? realizedCents(lot.cost, { quantity: qty, unitPriceCents: unit, feesCents: feeCents })
      : undefined;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validQty) return setError(`Sell between 1 and ${lot.quantity} copies.`);
    if (unit === null) return setError('Enter the price per copy, for example 52.00.');
    if (feeCents === null) return setError('Fees must be an amount, or blank for none.');
    if (!soldAt) return setError('Enter the date it sold.');
    try {
      const { mutationId } = vaultClient.sellLot(lot.lotId, {
        quantity: qty,
        unitPriceCents: unit,
        feesCents: feeCents,
        soldAt,
        notes: notes.trim() || null,
      });
      onDone({ mutationId, label: `Recorded the sale of ${qty} ${lot.cardName}.` });
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="medium"
      ariaLabel={`Record a sale from ${lot.cardName}`}
      header={
        <DialogHeader
          title={`Sell ${lot.cardName}`}
          meta={`${lot.quantity} held in this lot · ${costLabel(lot.cost, lot.acquisition)}`}
        />
      }
      footer={<Footer onCancel={onClose} submitLabel="Record sale" form={form} />}
    >
      <form id={form} onSubmit={submit} className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <label className={labelCls}>
            Copies sold
            <input
              className={field}
              inputMode="numeric"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
          </label>
          <label className={labelCls}>
            Sold on
            <input
              className={field}
              type="date"
              value={soldAt}
              onChange={(e) => setSoldAt(e.target.value)}
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <MoneyField label="Price per copy" value={price} onChange={setPrice} />
          <MoneyField
            label="Fees and shipping, total"
            value={fees}
            onChange={setFees}
            placeholder="0.00"
          />
        </div>
        <label className={labelCls}>
          Notes
          <input
            className={field}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Buyer, venue"
          />
        </label>
        <p className="text-[14px] text-ink-secondary" aria-live="polite">
          {result === undefined ? (
            'Enter the copies and price to see the result.'
          ) : result === null ? (
            lot.cost.state === 'legacy_unverified' ? (
              'Result not stated: this lot’s cost is unverified. Confirm it with Edit to count a gain or a loss.'
            ) : (
              'Result unknown: this lot has no recorded cost, so the sale is not counted as a gain or a loss.'
            )
          ) : (
            <>
              Realized result{' '}
              <span
                className={`font-mono tabular-nums ${result > 0 ? 'text-gain' : result < 0 ? 'text-loss' : ''}`}
              >
                {signedMoney(result)}
              </span>
              <span className="text-ink-muted">
                {' '}
                after {money(feeCents ?? 0)} fees and{' '}
                {money((lot.cost.state === 'known' ? lot.cost.unitCents : 0) * qty)} cost
              </span>
            </>
          )}
        </p>
        {error ? (
          <p role="alert" className="text-[13px] text-loss">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

/** Change several lots at once, as one change that one Undo reverses. */
export function BulkEditDialog({
  lots,
  onClose,
  onDone,
}: {
  lots: VaultLot[];
  onClose: () => void;
  onDone: (change: LedgerChange) => void;
}) {
  const form = useId();
  const [condition, setCondition] = useState('');
  const [setCost, setSetCost] = useState(false);
  const [choice, setChoice] = useState<CostChoice>('known');
  const [amount, setAmount] = useState('');
  const [acquiredAt, setAcquiredAt] = useState('');
  const [acquisition, setAcquisition] = useState<VaultAcquisition | ''>('');
  const [error, setError] = useState<string | null>(null);
  const [amountInvalid, setAmountInvalid] = useState(false);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const patch: VaultLotPatch = {};
    if (condition) patch.condition = condition;
    if (acquiredAt) patch.acquiredAt = acquiredAt;
    if (acquisition) patch.acquisition = acquisition;
    if (setCost) {
      const cost = costFrom(choice, amount);
      if (!cost) return setAmountInvalid(true);
      patch.cost = cost;
    }
    if (Object.keys(patch).length === 0) return setError('Choose at least one change.');
    try {
      const { mutationId } = vaultClient.applyTransaction({
        ops: lots.map((l) => ({ type: 'lot.update' as const, lotId: l.lotId, patch })),
        kind: 'edit',
        label: `Edited ${lots.length} lots`,
      });
      onDone({ mutationId, label: `Edited ${lots.length} lot${lots.length === 1 ? '' : 's'}.` });
    } catch (err) {
      setError(message(err));
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="medium"
      ariaLabel="Edit selected lots"
      header={
        <DialogHeader
          title={`Edit ${lots.length} lot${lots.length === 1 ? '' : 's'}`}
          meta="Only the fields you set change. One Undo reverses all of it."
        />
      }
      footer={<Footer onCancel={onClose} submitLabel="Apply to all" form={form} />}
    >
      <form id={form} onSubmit={submit} className="grid gap-4">
        <div className="grid grid-cols-2 gap-3">
          <label className={labelCls}>
            Condition
            <select
              className={field}
              value={condition}
              onChange={(e) => setCondition(e.target.value)}
            >
              <option value="">Leave as is</option>
              {Object.entries(CONDITION_NAME).map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className={labelCls}>
            Acquired on
            <input
              className={field}
              type="date"
              value={acquiredAt}
              onChange={(e) => setAcquiredAt(e.target.value)}
            />
          </label>
        </div>
        <label className={labelCls}>
          How acquired
          <select
            className={field}
            value={acquisition}
            onChange={(e) => setAcquisition(e.target.value as VaultAcquisition | '')}
          >
            <option value="">Leave as is</option>
            {VAULT_ACQUISITIONS.map((a) => (
              <option key={a} value={a}>
                {ACQUISITION_NAME[a]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-h-[44px] items-center gap-3 text-[14px] text-ink-primary">
          <input type="checkbox" checked={setCost} onChange={(e) => setSetCost(e.target.checked)} />
          Set the cost of every selected lot
        </label>
        {setCost ? (
          <CostFields
            choice={choice}
            setChoice={setChoice}
            amount={amount}
            setAmount={setAmount}
            allowUnverified={false}
            invalid={amountInvalid}
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] text-loss">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
