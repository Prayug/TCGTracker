import { FormEvent, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { PageHeader, PageShell } from '../components/layout/PageShell';
import { Section } from '../components/exchange/Section';
import { useAuth } from '../hooks/useAuth';
import { useTheme, type ThemeChoice } from '../hooks/useTheme';
import { useToast } from '../components/common/Toast';
import { authService } from '../services/authService';
import { env } from '../config/env';
import { syncUserDataOnLogin } from '../services/userDataSyncService';
import { formatApiError } from '../utils/apiError';
import { VaultSyncPanel } from '../features/vault/sync/VaultSyncPanel';
import { FeeSettings } from '../features/settings/FeeSettings';
import { ChoiceGroup, SettingSwitch } from '../features/settings/controls';
import { setPrivacy, usePrivacy } from '../features/settings/privacy';
import { setAppearance, useAppearance } from '../features/settings/appearance';

const inputClass =
  'h-11 w-full rounded-md border border-border-control bg-surface-raised px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]';
const labelClass = 'block text-meta text-ink-secondary';

const THEME_OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Match device' },
];

function deviceReducesMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function SettingsPage() {
  const { user, isAuthenticated, isLoading, openAuthModal, sessionExpired } = useAuth();
  const [searchParams] = useSearchParams();
  const modeParam = searchParams.get('mode');

  // Old links (/settings?mode=login|register) still open the right form.
  useEffect(() => {
    if ((modeParam === 'register' || modeParam === 'login') && !user && env.enableAuth) {
      openAuthModal(modeParam);
    }
  }, [modeParam, user, openAuthModal]);

  return (
    <PageShell>
      <PageHeader
        title="Settings"
        description="Your terms, your privacy and how the app looks. Everything here works without an account and is kept on this device."
      />

      <div className="max-w-[1040px] space-y-10">
        <Section id="account" title="Account" strong>
          {isLoading ? (
            <p className="text-[13.5px] text-ink-muted" role="status">
              Checking your account…
            </p>
          ) : isAuthenticated && user ? (
            <SignedInAccount />
          ) : sessionExpired ? (
            <ExpiredSessionNotice />
          ) : (
            <GuestAccount />
          )}
        </Section>

        <Section
          id="fees"
          title="Prices and fees"
          note="Your selling terms and purchase tax, kept on this device. The worked sale shows what they leave you."
        >
          <FeeSettings />
        </Section>

        <PrivacySection />
        <AppearanceSection />

        <VaultSyncPanel />

        <Section id="data" title="Import and export">
          <ul className="divide-y divide-rule text-[14px]">
            <DataLink
              to="/vault"
              label="Import a vault export file"
              note="On your vault page: Import an export file."
            />
            <DataLink
              to="/wishlist"
              label="Export your wishlist as CSV"
              note="On your wishlist page."
            />
          </ul>
          <p className="mt-3 text-[12.5px] text-ink-muted">
            Export everything above saves the whole vault, including entries that could not be read,
            as one file you can import again.
          </p>
        </Section>
      </div>
    </PageShell>
  );
}

function DataLink({ to, label, note }: { to: string; label: string; note: string }) {
  return (
    <li className="flex min-h-[44px] flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
      <Link to={to} className="text-accent hover:underline">
        {label}
      </Link>
      <span className="text-[12.5px] text-ink-muted">{note}</span>
    </li>
  );
}

function GuestAccount() {
  const { openAuthModal } = useAuth();
  if (!env.enableAuth) {
    return (
      <p className="text-[13.5px] text-ink-secondary">
        Accounts are turned off on this server. Your vault, wishlist and settings stay in this
        browser.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
      <p className="max-w-[60ch] text-[14px] text-ink-secondary">
        You are using TCGTracker as a guest. Your vault, wishlist and settings live in this browser;
        sign in to keep them on every device.
      </p>
      <div className="flex shrink-0 flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary min-h-[44px]"
          onClick={() => openAuthModal('login')}
        >
          Sign in
        </button>
        <button
          type="button"
          className="btn-secondary min-h-[44px]"
          onClick={() => openAuthModal('register')}
        >
          Create account
        </button>
      </div>
    </div>
  );
}

function ExpiredSessionNotice() {
  const { sessionExpired, openAuthModal, endExpiredSession } = useAuth();
  const { showToast } = useToast();
  if (!sessionExpired) return null;
  return (
    <div className="space-y-3" role="status">
      <p className="max-w-[64ch] text-[14px] text-ink-secondary">
        Your session for <span className="text-ink-primary">{sessionExpired.email}</span> ended.
        Your cards and anything you had not synced are still on this device. Sign in again to sync
        them.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className="btn-primary min-h-[44px]"
          onClick={() => openAuthModal('login')}
        >
          Sign in again
        </button>
        <button
          type="button"
          className="btn-ghost min-h-[44px]"
          onClick={() => {
            endExpiredSession();
            showToast('Signed out on this device', 'info');
          }}
        >
          Sign out on this device
        </button>
      </div>
    </div>
  );
}

function SignedInAccount() {
  const { user, logout, refreshUser } = useAuth();
  const { showToast } = useToast();
  const [profileUsername, setProfileUsername] = useState(user?.username ?? '');
  const [profileEmail, setProfileEmail] = useState(user?.email ?? '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordMessage, setPasswordMessage] = useState<{ ok: boolean; text: string } | null>(
    null
  );
  const [changingPassword, setChangingPassword] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  useEffect(() => {
    if (user) {
      setProfileUsername(user.username);
      setProfileEmail(user.email);
    }
  }, [user]);

  if (!user) return null;

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    try {
      await authService.updateProfile(
        profileUsername.trim() || undefined,
        profileEmail.trim() || undefined
      );
      await refreshUser();
      showToast('Profile updated', 'success');
    } catch (err: unknown) {
      showToast(formatApiError(err, 'Failed to update profile'), 'error');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    setPasswordMessage(null);
    setChangingPassword(true);
    try {
      await authService.changePassword(oldPassword, newPassword);
      setOldPassword('');
      setNewPassword('');
      setPasswordMessage({ ok: true, text: 'Password changed.' });
    } catch (err: unknown) {
      setPasswordMessage({ ok: false, text: formatApiError(err, 'Could not change password') });
    } finally {
      setChangingPassword(false);
    }
  };

  return (
    <div className="grid gap-x-10 gap-y-8 lg:grid-cols-2">
      <form onSubmit={(e) => void handleSaveProfile(e)} className="min-w-0 space-y-4">
        <h3 className="text-[15px] font-medium text-ink-primary">Profile</h3>
        <div>
          <label htmlFor="profile-username" className={labelClass}>
            Username
          </label>
          <input
            id="profile-username"
            className={`mt-1 ${inputClass}`}
            value={profileUsername}
            onChange={(e) => setProfileUsername(e.target.value)}
            autoComplete="username"
            minLength={3}
            required
          />
        </div>
        <div>
          <label htmlFor="profile-email" className={labelClass}>
            Email
          </label>
          <input
            id="profile-email"
            type="email"
            className={`mt-1 ${inputClass}`}
            value={profileEmail}
            onChange={(e) => setProfileEmail(e.target.value)}
            autoComplete="email"
            required
          />
          <p className="mt-1 text-[11.5px] text-ink-muted">
            Changing it signs you out until you confirm the new address from the email we send.
          </p>
        </div>
        <button type="submit" disabled={savingProfile} className="btn-primary min-h-[44px]">
          {savingProfile ? 'Saving…' : 'Save profile'}
        </button>
      </form>

      <div className="min-w-0 space-y-8">
        <form onSubmit={(e) => void handleChangePassword(e)} className="space-y-4">
          <h3 className="text-[15px] font-medium text-ink-primary">Password</h3>
          <div>
            <label htmlFor="current-password" className={labelClass}>
              Current password
            </label>
            <input
              id="current-password"
              type="password"
              className={`mt-1 ${inputClass}`}
              value={oldPassword}
              onChange={(e) => setOldPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>
          <div>
            <label htmlFor="new-password" className={labelClass}>
              New password
            </label>
            <input
              id="new-password"
              type="password"
              className={`mt-1 ${inputClass}`}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              autoComplete="new-password"
              minLength={8}
              required
            />
            <p className="mt-1 text-[11.5px] text-ink-muted">At least 8 characters.</p>
          </div>
          {passwordMessage ? (
            <p
              role={passwordMessage.ok ? 'status' : 'alert'}
              className={`text-[13px] ${passwordMessage.ok ? 'text-ink-secondary' : 'text-loss'}`}
            >
              {passwordMessage.text}
            </p>
          ) : null}
          <button type="submit" disabled={changingPassword} className="btn-secondary min-h-[44px]">
            {changingPassword ? 'Changing…' : 'Change password'}
          </button>
        </form>

        <div className="space-y-3 border-t border-rule pt-5">
          <p className="text-[13.5px] text-ink-secondary">
            Wishlist and alerts sync when you sign in.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className="btn-secondary min-h-[44px]"
              onClick={async () => {
                try {
                  const result = await syncUserDataOnLogin();
                  setSyncMessage(result.message);
                } catch {
                  setSyncMessage('Sync failed. Your local data is unchanged.');
                }
              }}
            >
              Sync wishlist and alerts now
            </button>
            <button
              type="button"
              onClick={async () => {
                await logout();
                showToast('Signed out', 'info');
              }}
              className="btn-ghost min-h-[44px] text-loss"
            >
              <LogOut className="h-4 w-4" aria-hidden />
              Sign out
            </button>
          </div>
          {syncMessage ? (
            <p role="status" className="text-[12.5px] text-ink-muted">
              {syncMessage}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function PrivacySection() {
  const { hideMoney, hideDetails } = usePrivacy();
  return (
    <Section
      id="privacy"
      title="Privacy"
      note="For screenshots and showing your screen at a table. Nothing stored changes."
    >
      <div className="divide-y divide-rule">
        <SettingSwitch
          label="Hide my values"
          description="What you paid, what your holdings are worth, gains and budgets. Market prices stay visible."
          checked={hideMoney}
          onChange={(next) => setPrivacy({ hideMoney: next })}
        />
        <SettingSwitch
          label="Hide identifying details"
          description="Your name and email, notes, storage locations, purchase dates, certificate numbers and sellers."
          checked={hideDetails}
          onChange={(next) => setPrivacy({ hideDetails: next })}
        />
      </div>
    </Section>
  );
}

function AppearanceSection() {
  const { choice, setThemeChoice } = useTheme();
  const { motion } = useAppearance();
  const deviceCalm = deviceReducesMotion();
  return (
    <Section id="appearance" title="Appearance and accessibility">
      <div className="divide-y divide-rule">
        <ChoiceGroup
          legend="Theme"
          value={choice}
          options={THEME_OPTIONS}
          onChange={setThemeChoice}
        />
        <SettingSwitch
          label="Reduce motion"
          description={
            deviceCalm
              ? 'Your device already asks for reduced motion, so the app keeps movement to a minimum.'
              : 'Calms transitions and animations in the app, whatever the device setting.'
          }
          checked={motion === 'reduce' || deviceCalm}
          disabled={deviceCalm}
          onChange={(next) => setAppearance({ motion: next ? 'reduce' : 'system' })}
        />
      </div>
    </Section>
  );
}
