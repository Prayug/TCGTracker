import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError, AxiosHeaders } from 'axios';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

const ash = {
  id: 7,
  username: 'ash',
  email: 'ash@example.test',
  email_verified: true,
  created_at: '2026-01-01',
  updated_at: '2026-01-01',
};

const auth = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  logout: vi.fn(async () => undefined),
  login: vi.fn(),
  verifyEmail: vi.fn(),
  resendVerification: vi.fn(),
  getUser: vi.fn(() => null),
}));
const sync = vi.hoisted(() => ({
  saveGuestSnapshot: vi.fn(),
  syncUserDataOnLogin: vi.fn(async () => ({ message: 'Synced vault to this device' })),
  handleLogoutLocalData: vi.fn(),
}));
vi.mock('../../../services/authService', () => ({ authService: auth }));
// focus-trap needs a layout engine to find tabbable nodes, which jsdom lacks.
vi.mock('focus-trap-react', () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('../../../services/userDataSyncService', () => sync);
vi.mock('../../../config/env', async (orig) => {
  const actual = await orig<typeof import('../../../config/env')>();
  return { ...actual, env: { ...actual.env, enableAuth: true } };
});

import { AuthProvider, useAuth } from '../../../hooks/useAuth';
import { ToastProvider } from '../../common/Toast';
import { SignInModal } from '../SignInModal';
import { VerifyEmailPage } from '../../../pages/VerifyEmailPage';

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
}

function Draft() {
  return (
    <div>
      <label htmlFor="draft">Purchase note</label>
      <textarea id="draft" />
      <Link to="/vault">Vault</Link>
    </div>
  );
}

function Modal() {
  const { authModalOpen, authModalMode, setAuthModalMode, closeAuthModal } = useAuth();
  return (
    <SignInModal
      isOpen={authModalOpen}
      mode={authModalMode}
      onModeChange={setAuthModalMode}
      onClose={closeAuthModal}
    />
  );
}

function renderApp(path = '/journal/new') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <AuthProvider>
          <Routes>
            <Route path="/journal/new" element={<Draft />} />
            <Route path="/vault" element={<p>Vault page</p>} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
          </Routes>
          <Where />
          <Modal />
        </AuthProvider>
      </ToastProvider>
    </MemoryRouter>
  );
}

function sessionEnds() {
  act(() => {
    window.history.replaceState(null, '', '/journal/new');
    window.dispatchEvent(new CustomEvent('auth:unauthorized'));
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('session recovery', () => {
  it('keeps the draft and the page when a session ends, and signs back in over it', async () => {
    auth.getCurrentUser.mockResolvedValue(ash);
    auth.login.mockResolvedValue({ user: ash });
    const user = userEvent.setup();
    renderApp();
    await waitFor(() => expect(auth.getCurrentUser).toHaveBeenCalled());
    await act(async () => {});

    await user.type(screen.getByLabelText('Purchase note'), 'Paid 40 at table 12');
    sessionEnds();

    expect(await screen.findByRole('heading', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveValue('ash@example.test');
    expect(sync.handleLogoutLocalData).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Purchase note')).toHaveValue('Paid 40 at table 12');

    await user.type(screen.getByLabelText('Password'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Sign in & sync' }));

    await waitFor(() =>
      expect(auth.login).toHaveBeenCalledWith('ash@example.test', 'correct horse')
    );
    // The ended account's local data is not snapshotted as guest data.
    expect(sync.saveGuestSnapshot).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Sign in again' })).not.toBeInTheDocument()
    );
    expect(screen.getByTestId('where')).toHaveTextContent('/journal/new');
    expect(screen.getByLabelText('Purchase note')).toHaveValue('Paid 40 at table 12');
    expect(window.sessionStorage.getItem('tcg.session.expired')).toBeNull();
  });

  it('returns to the page the session ended on after signing in again', async () => {
    auth.getCurrentUser.mockResolvedValue(ash);
    auth.login.mockResolvedValue({ user: ash });
    const user = userEvent.setup();
    renderApp();
    await waitFor(() => expect(auth.getCurrentUser).toHaveBeenCalled());
    await act(async () => {});
    sessionEnds();
    await screen.findByRole('heading', { name: 'Sign in again' });

    fireEvent.click(screen.getByRole('link', { name: 'Vault' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/vault');

    await user.type(screen.getByLabelText('Password'), 'correct horse');
    await user.click(screen.getByRole('button', { name: 'Sign in & sync' }));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/journal/new'));
  });

  it('can sign out on this device instead, restoring the signed-out data', async () => {
    auth.getCurrentUser.mockResolvedValue(ash);
    const user = userEvent.setup();
    renderApp();
    await waitFor(() => expect(auth.getCurrentUser).toHaveBeenCalled());
    await act(async () => {});
    sessionEnds();
    await user.click(
      await screen.findByRole('button', { name: 'Sign out on this device instead' })
    );
    expect(sync.handleLogoutLocalData).toHaveBeenCalledTimes(1);
    expect(window.sessionStorage.getItem('tcg.session.expired')).toBeNull();
  });

  it('never touches a guest’s local data on a 401', async () => {
    auth.getCurrentUser.mockResolvedValue(null);
    renderApp();
    await waitFor(() => expect(auth.getCurrentUser).toHaveBeenCalled());
    await act(async () => {});
    sessionEnds();
    expect(sync.handleLogoutLocalData).not.toHaveBeenCalled();
    expect(auth.logout).not.toHaveBeenCalled();
    expect(screen.queryByRole('heading', { name: 'Sign in again' })).not.toBeInTheDocument();
  });
});

describe('verification links', () => {
  it('turns an expired link into a request for a new one without saying whether the email exists', async () => {
    auth.getCurrentUser.mockResolvedValue(null);
    auth.verifyEmail.mockRejectedValue(
      new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
        status: 400,
        statusText: 'Bad Request',
        headers: {},
        config: { headers: new AxiosHeaders() },
        data: { error: 'Verification link has expired. Request a new one.' },
      })
    );
    auth.resendVerification.mockResolvedValue({
      success: true,
      emailSent: true,
      message: 'If that email is registered and unverified, a new link was sent.',
    });
    const user = userEvent.setup();
    renderApp('/verify-email?token=0123456789abcdef0123');

    expect(
      (await screen.findAllByText('Verification link has expired. Request a new one.')).length
    ).toBeGreaterThan(0);
    await user.type(screen.getByLabelText('Send a new link to'), 'brock@example.test');
    await user.click(screen.getByRole('button', { name: 'Send new link' }));
    expect(auth.resendVerification).toHaveBeenCalledWith('brock@example.test');
    expect(
      await screen.findByText('If that email is registered and unverified, a new link was sent.')
    ).toHaveAttribute('role', 'status');
  });
});
