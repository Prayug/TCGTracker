import { useId, useMemo, useState } from 'react';
import type { VaultGame } from '@tcgtracker/shared';
import { Modal } from '../../../components/common/Modal';
import { VaultLocalError, vaultClient } from '../sync';
import {
  FIELD_LABEL,
  IMPORT_FIELDS,
  applyImportPlan,
  buildImportPlan,
  canApply,
  isPrivateExport,
  readHeaders,
  suggestMapping,
} from './importPlan';
import type { ColumnMapping, ImportField } from './importPlan';
import type { LedgerChange } from './LotDialogs';

const MAIN_FIELDS: ImportField[] = [
  'cardId',
  'cardName',
  'quantity',
  'unitCost',
  'costState',
  'condition',
  'variant',
  'acquiredAt',
  'notes',
];

const select =
  'mt-1 block min-h-[44px] w-full rounded-md border border-border-control bg-surface-base px-2 text-[14px] text-ink-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-accent';

/**
 * CSV import: pick a file, check the column mapping, read the preview, then
 * apply every row as one change (or none of them). Undo reverses it whole.
 */
export function ImportDialog({
  game,
  onClose,
  onDone,
}: {
  game: VaultGame;
  onClose: () => void;
  onDone: (change: LedgerChange) => void;
}) {
  const fileId = useId();
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState('');
  const [headers, setHeaders] = useState<string[]>([]);
  const [mapping, setMapping] = useState<ColumnMapping>({});
  const [readError, setReadError] = useState<string | null>(null);
  const [keepRepeated, setKeepRepeated] = useState(false);
  const [zeroUnknown, setZeroUnknown] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  const onFile = (file: File | undefined) => {
    if (!file) return;
    setApplyError(null);
    file
      .text()
      .then((content) => {
        const read = readHeaders(content);
        setFileName(file.name);
        if (!read.ok) {
          setText(null);
          setHeaders([]);
          return setReadError(`${read.error} Nothing was imported.`);
        }
        setReadError(null);
        setText(content);
        setHeaders(read.headers);
        setMapping(suggestMapping(read.headers));
      })
      .catch(() => setReadError('That file could not be opened. Nothing was imported.'));
  };

  const plan = useMemo(() => {
    if (text === null) return null;
    return buildImportPlan(text, mapping, vaultClient.getAllLots(), {
      game,
      newId: (prefix) => vaultClient.newLotId().replace(/^vault/, prefix),
      repeatedRows: keepRepeated ? 'keep' : 'skip',
      zeroCost: zeroUnknown ? 'unknown' : 'known',
    });
  }, [text, mapping, game, keepRepeated, zeroUnknown]);

  const own = isPrivateExport(headers);
  const apply = () => {
    if (!plan) return;
    try {
      const mutationId = applyImportPlan(vaultClient, plan, `Imported ${fileName || 'a CSV file'}`);
      onDone({
        mutationId,
        label: `Imported ${plan.creates.length} lot${plan.creates.length === 1 ? '' : 's'} from ${fileName || 'the file'}.`,
      });
    } catch (err) {
      setApplyError(
        err instanceof VaultLocalError || err instanceof Error
          ? `${err.message} Nothing was imported.`
          : 'Nothing was imported.'
      );
    }
  };

  const mapRow = (f: ImportField) => (
    <label key={f} className="block text-meta text-ink-secondary">
      {FIELD_LABEL[f]}
      <select
        className={select}
        value={mapping[f] ?? ''}
        onChange={(e) => {
          const v = e.target.value;
          setMapping((m) => {
            const next = { ...m };
            if (v === '') delete next[f];
            else next[f] = Number(v);
            return next;
          });
        }}
      >
        <option value="">Not in this file</option>
        {headers.map((h, i) => (
          <option key={`${h}-${i}`} value={i}>
            {h || `Column ${i + 1}`}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <Modal
      isOpen
      onClose={onClose}
      size="large"
      ariaLabel="Import a CSV file into the vault"
      header={
        <div className="px-5 pt-5">
          <h2 className="font-serif text-[22px] leading-tight text-ink-primary">
            Import a spreadsheet
          </h2>
          <p className="mt-1 text-meta text-ink-muted">
            Rows already in your vault are skipped. Everything applies together, or nothing does.
          </p>
        </div>
      }
      footer={
        <div className="flex items-center justify-end gap-2 px-5 py-3">
          <button type="button" className="btn-ghost min-h-[44px]" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary min-h-[44px]"
            disabled={!plan || !canApply(plan)}
            onClick={apply}
          >
            {plan && canApply(plan)
              ? `Import ${plan.creates.length} lot${plan.creates.length === 1 ? '' : 's'}`
              : 'Import'}
          </button>
        </div>
      }
    >
      <div className="grid gap-5">
        <div>
          <label htmlFor={fileId} className="block text-meta text-ink-secondary">
            CSV file (a TCGTracker export, or any sheet with a card id and name per row)
          </label>
          <input
            id={fileId}
            type="file"
            accept=".csv,text/csv"
            className="mt-1 block min-h-[44px] w-full text-[14px] text-ink-primary"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
          {readError ? (
            <p role="alert" className="mt-2 text-[13px] text-loss">
              {readError}
            </p>
          ) : null}
        </div>

        {text !== null ? (
          <>
            <section aria-label="Column mapping">
              <h3 className="text-[15px] font-medium text-ink-primary">
                {own ? 'A TCGTracker export: every column is matched.' : 'Match your columns'}
              </h3>
              <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                {MAIN_FIELDS.map(mapRow)}
              </div>
              <details className="mt-3">
                <summary className="min-h-[44px] cursor-pointer py-2 text-[14px] text-accent">
                  More columns
                </summary>
                <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
                  {IMPORT_FIELDS.filter((f) => !MAIN_FIELDS.includes(f)).map(mapRow)}
                </div>
              </details>
            </section>

            {plan ? (
              <section
                aria-label="Preview"
                aria-live="polite"
                className="border-t border-border-subtle pt-4"
              >
                <h3 className="text-[15px] font-medium text-ink-primary">Preview</h3>
                {plan.fatal ? (
                  <p role="alert" className="mt-2 text-[14px] text-loss">
                    {plan.fatal}
                  </p>
                ) : (
                  <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-1 text-[14px] sm:grid-cols-4">
                    <div>
                      <dt className="text-meta text-ink-muted">Rows read</dt>
                      <dd className="font-mono tabular-nums text-ink-primary">{plan.dataRows}</dd>
                    </div>
                    <div>
                      <dt className="text-meta text-ink-muted">New lots</dt>
                      <dd className="font-mono tabular-nums text-ink-primary">
                        {plan.creates.length}{' '}
                        <span className="text-ink-muted">({plan.copies} copies held)</span>
                      </dd>
                    </div>
                    <div>
                      <dt className="text-meta text-ink-muted">Already in your vault</dt>
                      <dd className="font-mono tabular-nums text-ink-primary">{plan.existing}</dd>
                    </div>
                    <div>
                      <dt className="text-meta text-ink-muted">Repeated rows skipped</dt>
                      <dd className="font-mono tabular-nums text-ink-primary">{plan.repeated}</dd>
                    </div>
                    {plan.sales.length > 0 ? (
                      <div>
                        <dt className="text-meta text-ink-muted">Sales</dt>
                        <dd className="font-mono tabular-nums text-ink-primary">
                          {plan.sales.length}
                        </dd>
                      </div>
                    ) : null}
                    {plan.existingSales > 0 ? (
                      <div>
                        <dt className="text-meta text-ink-muted">Sales of lots already here</dt>
                        <dd className="font-mono tabular-nums text-ink-primary">
                          {plan.existingSales}
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                )}
                {!plan.fatal && plan.existingSalesNotRecorded > 0 ? (
                  <p className="mt-2 text-[13px] text-ink-secondary">
                    {plan.existingSalesNotRecorded === 1
                      ? '1 of those sales is'
                      : `${plan.existingSalesNotRecorded} of those sales are`}{' '}
                    not in your vault’s record of that lot. The import leaves lots already in your
                    vault as they are: record {plan.existingSalesNotRecorded === 1 ? 'it' : 'them'}{' '}
                    with Sell in the ledger.
                  </p>
                ) : null}
                {!plan.fatal && plan.errors.length === 0 && plan.ops.length === 0 ? (
                  <p className="mt-2 text-[13px] text-ink-secondary">
                    Nothing to import: every row is already in your vault or repeats an earlier row.
                  </p>
                ) : null}
                <div className="mt-3 grid gap-1">
                  <label className="flex min-h-[44px] items-center gap-3 text-[14px] text-ink-primary">
                    <input
                      type="checkbox"
                      checked={keepRepeated}
                      onChange={(e) => setKeepRepeated(e.target.checked)}
                    />
                    Identical rows are separate purchases (import each one)
                  </label>
                  {!own && (plan.zeroCostRows > 0 || zeroUnknown) ? (
                    <label className="flex min-h-[44px] items-center gap-3 text-[14px] text-ink-primary">
                      <input
                        type="checkbox"
                        checked={zeroUnknown}
                        onChange={(e) => setZeroUnknown(e.target.checked)}
                      />
                      A paid amount of 0 means not recorded ({plan.zeroCostRows}{' '}
                      {plan.zeroCostRows === 1 ? 'row otherwise counts' : 'rows otherwise count'} as
                      a confirmed $0.00)
                    </label>
                  ) : null}
                </div>
                {plan.errors.length > 0 ? (
                  <div className="mt-3" role="alert">
                    <p className="text-[14px] text-loss">
                      {plan.errors.length} row{plan.errors.length === 1 ? '' : 's'} need fixing.
                      Nothing will be imported until every row reads cleanly.
                    </p>
                    <ul className="mt-2 max-h-48 overflow-auto rounded-md border border-border-subtle bg-surface-inset p-3 text-[13px] text-ink-secondary">
                      {plan.errors.slice(0, 200).map((e) => (
                        <li key={`${e.line}-${e.message}`}>
                          <span className="font-mono tabular-nums">Line {e.line}</span>: {e.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {applyError ? (
                  <p role="alert" className="mt-2 text-[13px] text-loss">
                    {applyError}
                  </p>
                ) : null}
              </section>
            ) : null}
          </>
        ) : null}
      </div>
    </Modal>
  );
}
