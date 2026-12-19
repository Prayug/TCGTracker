import { authService } from './authService';
import { syncVaultOnLogin } from './vaultSyncService';
import { vaultClient } from '../features/vault/sync';
import { syncWatchlistsOnLogin } from './watchlistSyncService';
import { alertServiceFrontend } from './alertService';
import { priceTrackingService } from './priceTrackingService';

const GUEST_SNAPSHOT_KEY = 'tcg_guest_data_snapshot';
const LAST_USER_KEY = 'tcgtracker_last_user_id';

/** Local keys that hold collector data (guest or hydrated from server). */
const USER_DATA_KEYS = [
  'tcg_vault_cards',
  'tcg_vault_cards_pokemon',
  'tcg_vault_cards_onepiece',
  'tcg_vault_synced',
  'tcg_vault_activity_pokemon',
  'tcg_vault_activity_onepiece',
  'tcg_tracked_cards',
  'tcg_tracked_cards_pokemon',
  'tcg_tracked_cards_onepiece',
  'tcg_card_wishlist_pokemon',
  'tcg_card_wishlist_onepiece',
  'tcg_price_alerts',
  'tcg_price_alerts_pokemon',
  'tcg_price_alerts_onepiece',
  'tcg_alert_digest',
  'tcg_grading_history',
  // Kept on the device only, but tied to whoever is signed in: a show table with
  // budget and seller prices, the grading submission queue, copies already saved
  // from grading, simulated pulls and trade drafts. The next account must not see them.
  'tcg.show.table.v1',
  'tcg_psa_submission_queue',
  'tcg_grade_saved_to_vault_v1',
  'tcg_simulated_collection_v1',
  'tcg_trade_draft_pokemon',
  'tcg_trade_draft_onepiece',
] as const;

const VAULT_VIEW_KEYS: ReadonlySet<string> = new Set([
  'tcg_vault_cards',
  'tcg_vault_cards_pokemon',
  'tcg_vault_cards_onepiece',
]);

export interface UserDataSyncResult {
  vault: 'pulled' | 'pushed' | 'skipped' | 'error';
  watchlists: 'pulled' | 'pushed' | 'skipped' | 'error';
  alerts: 'pulled' | 'pushed' | 'skipped' | 'error';
  message: string;
}

function readKey(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeKey(key: string, value: string | null): void {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* quota / private mode */
  }
}

/** Snapshot guest local data before signing in so logout can restore it. */
export function saveGuestSnapshot(): void {
  if (authService.getUser()) return;
  const snapshot: Record<string, string | null> = {};
  for (const key of USER_DATA_KEYS) {
    snapshot[key] = readKey(key);
  }
  try {
    localStorage.setItem(GUEST_SNAPSHOT_KEY, JSON.stringify(snapshot));
  } catch {
    /* ignore */
  }
}

/** Restore pre-login guest data after sign-out. */
export function restoreGuestSnapshot(): void {
  try {
    const raw = localStorage.getItem(GUEST_SNAPSHOT_KEY);
    if (!raw) {
      clearLocalUserData();
      return;
    }
    const snapshot = JSON.parse(raw) as Record<string, string | null>;
    for (const key of USER_DATA_KEYS) {
      // The vault arrays belong to the vault store, which keeps the guest's lots
      // itself. Writing an old copy over them could hand one identity's cards to another.
      if (VAULT_VIEW_KEYS.has(key)) continue;
      writeKey(key, snapshot[key] ?? null);
    }
  } catch {
    clearLocalUserData();
  }
  // The vault arrays are a view of the vault store; show the signed-out vault again.
  vaultClient.ensureProjection();
  window.dispatchEvent(new CustomEvent('tcg:vault-updated'));
  window.dispatchEvent(new CustomEvent('tcg:alert-digest-updated'));
}

export function clearLocalUserData(): void {
  for (const key of USER_DATA_KEYS) {
    writeKey(key, null);
  }
  // Clearing the arrays clears a view only: lots and unsent changes stay in the
  // vault store, kept apart per account, and the view is rebuilt for whoever is signed in.
  vaultClient.ensureProjection();
  window.dispatchEvent(new CustomEvent('tcg:vault-updated'));
  window.dispatchEvent(new CustomEvent('tcg:alert-digest-updated'));
}

/**
 * Remote-wins alerts: if the account has server alerts, local threshold mirrors
 * are left alone (UI reads server). If remote is empty, push local alerts up.
 */
async function syncAlertsOnLogin(): Promise<'pulled' | 'pushed' | 'skipped' | 'error'> {
  if (!authService.getUser()) return 'skipped';
  try {
    const remote = await alertServiceFrontend.getAlerts();
    if (remote.length > 0) {
      return 'pulled';
    }

    const local = [
      ...priceTrackingService.getAlerts('pokemon'),
      ...priceTrackingService.getAlerts('onepiece'),
    ];
    if (local.length === 0) return 'skipped';

    let pushed = 0;
    for (const alert of local) {
      if (!alert.isActive) continue;
      try {
        await alertServiceFrontend.createAlert(
          alert.cardId,
          alert.cardName,
          alert.targetPrice,
          alert.alertType
        );
        pushed += 1;
      } catch {
        /* continue remaining */
      }
    }
    return pushed > 0 ? 'pushed' : 'skipped';
  } catch {
    return 'error';
  }
}

/**
 * Pull/push vault, watchlists, and alerts after a successful login/register.
 * Cookie session must already be set; authService user cache must be populated.
 */
export async function syncUserDataOnLogin(): Promise<UserDataSyncResult> {
  const user = authService.getUser();
  if (!user) {
    return {
      vault: 'skipped',
      watchlists: 'skipped',
      alerts: 'skipped',
      message: 'Not signed in',
    };
  }

  const previousUserId = localStorage.getItem(LAST_USER_KEY);
  const userId = String(user.id);
  // Switching accounts: don't leave the previous user's hydrated local cache.
  if (previousUserId && previousUserId !== userId) {
    clearLocalUserData();
  }
  localStorage.setItem(LAST_USER_KEY, userId);

  const result: UserDataSyncResult = {
    vault: 'skipped',
    watchlists: 'skipped',
    alerts: 'skipped',
    message: '',
  };

  try {
    await syncVaultOnLogin();
    result.vault = 'pulled';
  } catch {
    result.vault = 'error';
  }

  try {
    await syncWatchlistsOnLogin();
    result.watchlists = 'pulled';
  } catch {
    result.watchlists = 'error';
  }

  result.alerts = await syncAlertsOnLogin();

  const parts: string[] = [];
  if (result.vault !== 'error') parts.push('vault');
  if (result.watchlists !== 'error') parts.push('lists');
  if (result.alerts === 'pushed') parts.push('alerts uploaded');
  else if (result.alerts === 'pulled') parts.push('alerts');

  result.message =
    parts.length > 0
      ? `Synced ${parts.join(', ')} to this device`
      : 'Signed in — cloud sync had issues; local data kept';

  window.dispatchEvent(new CustomEvent('tcg:user-data-synced', { detail: result }));
  return result;
}

/** Clear session-linked local cache and restore guest snapshot. */
export function handleLogoutLocalData(): void {
  localStorage.removeItem(LAST_USER_KEY);
  restoreGuestSnapshot();
}
