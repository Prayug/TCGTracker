import { useCallback, useEffect, useState } from 'react';
import { Section } from '../../../components/exchange/Section';
import { startVaultSync, VAULT_UPDATED_EVENT, vaultClient } from './index';
import type { GuestImportPreview, VaultSyncConflict, VaultSyncStatus } from './vaultClient';

interface PanelState {
  status: VaultSyncStatus;
  preview: GuestImportPreview;
  conflicts: VaultSyncConflict[];
}

function read(): PanelState {
  return {
    status: vaultClient.getStatus(),
    preview: vaultClient.guestImportPreview(),
    conflicts: vaultClient.getConflicts(),
  };
}

const GAME_LABEL = { pokemon: 'Pokémon', onepiece: 'One Piece' } as const;

function statusLine(status: VaultSyncStatus): string {
  if (status.phase === 'guest')
    return 'Saved on this device only. Sign in to keep it on your account.';
  if (status.conflicts > 0) {
    return `${status.conflicts} ${status.conflicts === 1 ? 'item needs' : 'items need'} a decision before your vault matches your account.`;
  }
  if (status.guestImportWaiting)
    return 'Cards saved before you signed in are waiting to be merged.';
  if (status.phase === 'error') {
    return `Not connected. ${status.pending} change${status.pending === 1 ? '' : 's'} saved on this device will be sent when the connection is back.`;
  }
  if (status.phase === 'pending') return 'Saving to your account…';
  return 'Saved to your account.';
}

function downloadExport() {
  const blob = new Blob([vaultClient.exportAll()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `vault-export-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/**
 * Sync status, guest-vault merge preview, conflict recovery and export.
 * Self-contained: mount it once on the vault page (or in settings).
 */
export function VaultSyncPanel({ className }: { className?: string }) {
  const [state, setState] = useState<PanelState>(read);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => setState(read()), []);

  useEffect(() => {
    startVaultSync();
    window.addEventListener(VAULT_UPDATED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(VAULT_UPDATED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, [refresh]);

  const act = (fn: () => void) => {
    try {
      setError(null);
      fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Nothing was changed.');
    }
    refresh();
  };

  const { status, preview, conflicts } = state;
  const deviceOnly = conflicts.filter((c) => c.source === 'device_only').length;
  return (
    <Section
      id="vault-sync"
      title="Vault sync"
      className={className}
      action={
        <button type="button" className="btn-ghost" onClick={downloadExport}>
          Export everything
        </button>
      }
    >
      <p role="status" className="text-sm">
        {statusLine(status)}
        {status.phase !== 'guest' && (
          <button
            type="button"
            className="btn-ghost ml-2"
            onClick={() => void vaultClient.sync().then(refresh)}
          >
            Sync now
          </button>
        )}
      </p>
      {status.recovery > 0 && (
        <p className="mt-2 text-sm">
          {status.recovery} older {status.recovery === 1 ? 'entry' : 'entries'} could not be read.{' '}
          {status.recovery === 1 ? 'It is' : 'They are'} kept unchanged and included in the export.
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm">
          {error}
        </p>
      )}

      {preview.waiting && (
        <div className="mt-4 min-w-0" aria-label="Merge cards saved before sign-in">
          <p className="text-sm font-medium">
            {preview.total} lot{preview.total === 1 ? '' : 's'} saved on this device before you
            signed in
          </p>
          <table className="mt-2 w-full text-sm tabular-nums">
            <thead>
              <tr className="text-left">
                <th scope="col">Game</th>
                <th scope="col">New</th>
                <th scope="col">Already on account</th>
                <th scope="col">Different on account</th>
              </tr>
            </thead>
            <tbody>
              {(['pokemon', 'onepiece'] as const).map((game) => (
                <tr key={game}>
                  <th scope="row" className="text-left font-normal">
                    {GAME_LABEL[game]}
                  </th>
                  <td>{preview.games[game].new}</td>
                  <td>{preview.games[game].matching}</td>
                  <td>{preview.games[game].conflicting}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2 text-sm">
            Merging adds the new lots to your account. Lots that differ are kept for you to decide;
            nothing on your account is replaced. A copy of both sides is kept on this device first.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-primary"
              disabled={!preview.ready}
              onClick={() => act(() => vaultClient.confirmGuestImport())}
            >
              Merge into my account
            </button>
            <button type="button" className="btn-secondary" onClick={downloadExport}>
              Export first
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => act(() => vaultClient.dismissGuestImport())}
            >
              Keep separate
            </button>
          </div>
        </div>
      )}

      {deviceOnly > 1 && (
        <div className="mt-4 min-w-0">
          <p className="text-sm">
            {deviceOnly} lots are on this device but not on your account. Decide one by one below,
            or all at once.
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => act(() => vaultClient.resolveDeviceOnly('keep_server'))}
            >
              Leave all {deviceOnly} out
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => act(() => vaultClient.resolveDeviceOnly('keep_mine'))}
            >
              Add all {deviceOnly} to my account
            </button>
          </div>
        </div>
      )}

      {conflicts.length > 0 && (
        <ul className="mt-4 space-y-3" aria-label="Changes that need a decision">
          {conflicts.map((conflict) => {
            const mine = conflict.localLots[0];
            const theirs = conflict.conflicts[0]?.serverLot ?? null;
            return (
              <li key={conflict.id} className="min-w-0 text-sm">
                <p className="font-medium break-words">
                  {mine?.cardName ?? theirs?.cardName ?? conflict.label ?? 'Vault change'}
                </p>
                <p className="break-words">{conflict.message}</p>
                {mine && (
                  <p className="break-words">
                    This device: {mine.quantity} × {mine.condition}
                    {mine.notes ? `, “${mine.notes}”` : ''}
                    {theirs
                      ? ` · Account: ${theirs.deletedAt ? 'deleted' : `${theirs.quantity} × ${theirs.condition}${theirs.notes ? `, “${theirs.notes}”` : ''}`}`
                      : ''}
                  </p>
                )}
                <div className="mt-1 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() =>
                      act(() => vaultClient.resolveConflict(conflict.id, 'keep_server'))
                    }
                  >
                    {conflict.source === 'device_only' ? 'Leave it out' : 'Keep the account’s copy'}
                  </button>
                  {conflict.source !== 'rejected' && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() =>
                        act(() => vaultClient.resolveConflict(conflict.id, 'keep_mine'))
                      }
                    >
                      {conflict.source === 'device_only'
                        ? 'Add to my account'
                        : conflict.source === 'guest_import'
                          ? 'Keep both'
                          : 'Apply my change again'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
