import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../services/authService', () => ({
  authService: {
    getCurrentUser: vi.fn(async () => null),
    logout: vi.fn(async () => undefined),
    login: vi.fn(),
    getUser: vi.fn(() => null),
  },
}));
vi.mock('../../services/userDataSyncService', () => ({
  saveGuestSnapshot: vi.fn(),
  syncUserDataOnLogin: vi.fn(async () => ({ message: 'Synced' })),
  handleLogoutLocalData: vi.fn(),
}));
vi.mock('../../features/vault/sync/VaultSyncPanel', () => ({
  VaultSyncPanel: () => <section aria-label="Vault sync">Vault sync</section>,
}));

import { SettingsPage } from '../SettingsPage';
import { AuthProvider } from '../../hooks/useAuth';
import { ThemeProvider } from '../../hooks/useTheme';
import { ToastProvider } from '../../components/common/Toast';
import { preferencesStore } from '../../features/settings/preferences';
import { privacyStore } from '../../features/settings/privacy';
import { appearanceStore } from '../../features/settings/appearance';

function renderSettings() {
  return render(
    <MemoryRouter initialEntries={['/settings']}>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <SettingsPage />
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  act(() => {
    preferencesStore.reset();
    privacyStore.reset();
    appearanceStore.reset();
  });
  document.documentElement.removeAttribute('data-motion');
});

describe('SettingsPage', () => {
  it('gives a guest every setting without an account, plus a way to sign in', async () => {
    renderSettings();
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument();
    for (const name of [
      'Account',
      'Prices and fees',
      'Privacy',
      'Appearance and accessibility',
      'Import and export',
    ]) {
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    }
    expect(screen.getByLabelText('Vault sync')).toBeInTheDocument();
  });

  it('shows what a sale keeps on the shared defaults, then on edited fees, through the cost engine', async () => {
    const user = userEvent.setup();
    renderSettings();
    const example = await screen.findByRole('figure');
    // $100.00 sale, 13.25% marketplace fee, $0.30 per order, $1.00 shipping.
    expect(within(example).getByText('$85.45')).toBeInTheDocument();
    expect(within(example).getByText(/Shared default estimate/)).toBeInTheDocument();

    const fee = screen.getByLabelText('Marketplace fee');
    await user.clear(fee);
    await user.type(fee, '10');
    expect(preferencesStore.get().cost?.marketplaceFeePpm).toBe(100_000);
    expect(within(example).getByText('$88.70')).toBeInTheDocument();
    expect(within(example).getByText(/Your own terms, edited/)).toBeInTheDocument();

    await user.clear(fee);
    await user.type(fee, 'abc');
    expect(fee).toHaveAttribute('aria-invalid', 'true');
    // Invalid text is never saved: the last valid rate stays.
    expect(preferencesStore.get().cost?.marketplaceFeePpm).toBe(100_000);

    await user.click(screen.getByRole('button', { name: 'Use the shared defaults' }));
    expect(preferencesStore.get().cost).toBeNull();
    expect(within(example).getByText('$85.45')).toBeInTheDocument();
  });

  it('saves purchase currency and sales tax to the shared preferences store', async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.selectOptions(await screen.findByLabelText('Currency for new purchases'), 'JPY');
    expect(preferencesStore.get().purchaseCurrency).toBe('JPY');
    const tax = screen.getByLabelText('Sales tax when I buy');
    await user.clear(tax);
    await user.type(tax, '8.25');
    expect(preferencesStore.get().purchaseTaxPpm).toBe(82_500);
  });

  it('switches privacy, theme and motion from the page', async () => {
    const user = userEvent.setup();
    renderSettings();
    const hideMoney = await screen.findByRole('switch', { name: 'Hide my values' });
    await user.click(hideMoney);
    expect(privacyStore.get().hideMoney).toBe(true);
    expect(hideMoney).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('switch', { name: 'Hide identifying details' }));
    expect(privacyStore.get().hideDetails).toBe(true);

    await user.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(window.localStorage.getItem('tcg.theme')).toBe('dark');
    await user.click(screen.getByRole('radio', { name: 'Match device' }));
    expect(window.localStorage.getItem('tcg.theme')).toBeNull();

    await user.click(screen.getByRole('switch', { name: 'Reduce motion' }));
    expect(appearanceStore.get().motion).toBe('reduce');
    expect(document.documentElement.getAttribute('data-motion')).toBe('reduce');
  });

  it('offers to sign in again when a session ended, keeping the local data', async () => {
    window.sessionStorage.setItem(
      'tcg.session.expired',
      JSON.stringify({
        userId: 7,
        email: 'misty@example.test',
        username: 'misty',
        returnTo: '/vault',
      })
    );
    renderSettings();
    expect(await screen.findByText(/Your session for/)).toHaveTextContent('misty@example.test');
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out on this device' })).toBeInTheDocument();
  });
});
