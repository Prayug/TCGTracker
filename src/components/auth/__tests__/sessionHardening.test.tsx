import { StrictMode } from 'react';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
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
import { isSafeReturnPath, readExpiredSession } from '../sessionRecovery';
import { isCredentialAttempt } from '../../../config/apiClient';

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname}</output>;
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

function Tree({ path }: { path: string }) {
  return (
    <MemoryRouter initialEntries={[path]}>
      <ToastProvider>
        <AuthProvider>
          <Link to="/journal">Journal</Link>
          <Routes>
            <Route path="/journal" element={<p>Journal page</p>} />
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

function axios401(config: InternalAxiosRequestConfig) {
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined, {
    status: 401,
    statusText: 'Unauthorized',
    headers: {},
    config,
    data: { error: 'Token expired' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('return path after an ended session', () => {
  it('only ever returns to a path inside the app', () => {
    expect(isSafeReturnPath('/vault?tab=lots#row-3')).toBe(true);
    expect(isSafeReturnPath('/')).toBe(true);
    expect(isSafeReturnPath('//evil.example/steal')).toBe(false);
    expect(isSafeReturnPath('/\\evil.example')).toBe(false);
    expect(isSafeReturnPath('https://evil.example')).toBe(false);
    expect(isSafeReturnPath('vault')).toBe(false);
    expect(isSafeReturnPath(undefined)).toBe(false);
  });

  it('ignores a stored session whose return path points at another site', () => {
    window.sessionStorage.setItem(
      'tcg.session.expired',
      JSON.stringify({ userId: 7, email: 'a@b.test', username: 'a', returnTo: '//evil.example' })
    );
    expect(readExpiredSession()).toBeNull();
  });
});

describe('several requests failing at once', () => {
  it('opens one recovery and signs the ended session out once', async () => {
    auth.getCurrentUser.mockResolvedValue(ash);
    render(<Tree path="/journal" />);
    await waitFor(() => expect(auth.getCurrentUser).toHaveBeenCalled());
    await act(async () => {});

    act(() => {
      for (let i = 0; i < 4; i += 1) window.dispatchEvent(new CustomEvent('auth:unauthorized'));
    });

    expect(await screen.findAllByRole('heading', { name: 'Sign in again' })).toHaveLength(1);
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(sync.handleLogoutLocalData).not.toHaveBeenCalled();
  });
});

describe('the 401 signal', () => {
  it('treats a wrong password as a failed attempt, not an ended session', async () => {
    expect(isCredentialAttempt('/api/auth/login')).toBe(true);
    expect(isCredentialAttempt('http://127.0.0.1:4101/api/auth/register')).toBe(true);
    expect(isCredentialAttempt('/api/vault/lots')).toBe(false);
    expect(isCredentialAttempt(undefined)).toBe(false);

    const seen: unknown[] = [];
    const listener = (e: Event) => seen.push((e as CustomEvent).detail);
    window.addEventListener('auth:unauthorized', listener);
    const adapter = async (config: InternalAxiosRequestConfig) => {
      throw axios401(config);
    };
    try {
      await expect(axios.post('/api/auth/login', {}, { adapter })).rejects.toThrow();
      expect(seen).toEqual([]);
      await expect(axios.get('/api/vault/lots', { adapter })).rejects.toThrow();
      expect(seen).toEqual([{ url: '/api/vault/lots' }]);
    } finally {
      window.removeEventListener('auth:unauthorized', listener);
    }
  });
});

describe('verification link', () => {
  it('sends a single-use token once even when React runs the effect twice', async () => {
    auth.getCurrentUser.mockResolvedValue(null);
    // The server accepts the token once; a second request with it fails.
    let used = false;
    auth.verifyEmail.mockImplementation(async () => {
      if (used) {
        throw new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, {
          status: 400,
          statusText: 'Bad Request',
          headers: {},
          config: { headers: new AxiosHeaders() },
          data: { error: 'Invalid or expired verification link' },
        });
      }
      used = true;
      return { user: ash };
    });
    render(
      <StrictMode>
        <Tree path="/verify-email?token=strict0123456789abcdef" />
      </StrictMode>
    );
    expect(await screen.findByText('Redirecting to your vault…')).toBeVisible();
    expect(auth.verifyEmail).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Invalid or expired verification link')).not.toBeInTheDocument();
  });

  it('does not pull the collector to the vault after they have left the page', async () => {
    auth.getCurrentUser.mockResolvedValue(null);
    auth.verifyEmail.mockResolvedValue({ user: ash });
    const user = userEvent.setup();
    render(<Tree path="/verify-email?token=leave0123456789abcdef" />);
    await screen.findByText('Redirecting to your vault…');
    await user.click(screen.getByRole('link', { name: 'Journal' }));
    // The router commits a navigation after the click resolves: wait for it.
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/journal'));
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(screen.getByTestId('where')).toHaveTextContent('/journal');
  });
});
