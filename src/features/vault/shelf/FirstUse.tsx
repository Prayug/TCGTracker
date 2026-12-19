import { useMemo, useState } from 'react';
import type { VaultGame } from '@tcgtracker/shared';
import { ImportDialog } from '../lots/ImportDialog';
import { VaultShelf } from './VaultShelf';
import { exampleLots } from './exampleLots';

/** First use: a clean CSV import, and an example shelf only when the visitor asks for one. */
export function FirstUse({ game }: { game: VaultGame }) {
  const [importing, setImporting] = useState(false);
  const [preview, setPreview] = useState(false);
  const lots = useMemo(() => (preview ? exampleLots(game) : []), [preview, game]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-secondary min-h-[44px]"
          onClick={() => setImporting(true)}
        >
          Import a spreadsheet (CSV)
        </button>
        <button
          type="button"
          className="btn-ghost min-h-[44px]"
          aria-expanded={preview}
          onClick={() => setPreview((v) => !v)}
        >
          {preview ? 'Close the example' : 'Preview the vault with example cards'}
        </button>
      </div>
      {preview ? (
        <div className="border border-dashed border-border-strong p-3 sm:p-4">
          <p className="mb-4 text-[14px] text-ink-secondary" role="status">
            <span className="font-medium text-ink-primary">Example data.</span> These cards, costs
            and prices are made up to show how the shelf works. Nothing is saved, synced or added to
            your totals.
          </p>
          <VaultShelf game={game} lots={lots} example />
        </div>
      ) : null}
      {importing ? (
        <ImportDialog
          game={game}
          onClose={() => setImporting(false)}
          onDone={() => setImporting(false)}
        />
      ) : null}
    </div>
  );
}
