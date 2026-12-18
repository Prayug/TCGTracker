import {
  useState,
  useEffect,
  useRef,
  createContext,
  useContext,
  useCallback,
  useMemo,
  type ReactNode,
} from 'react';
import { authService, User, AuthResponse } from '../services/authService';
import {
  saveGuestSnapshot,
  syncUserDataOnLogin,
  handleLogoutLocalData,
  type UserDataSyncResult,
} from '../services/userDataSyncService';
import type { AuthModalMode } from '../components/auth/SignInModal';
import {
  currentPath,
  forgetExpiredSession,
  readExpiredSession,
  rememberExpiredSession,
  type ExpiredSession,
} from '../components/auth/sessionRecovery';

export type { ExpiredSession };

export type RegisterResult =
  | (UserDataSyncResult & { requiresVerification?: false })
  | {
      requiresVerification: true;
      emailSent: boolean;
      verifyUrl?: string;
      message: string;
      email: string;
    };

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  authModalOpen: boolean;
  authModalMode: AuthModalMode;
  openAuthModal: (mode?: AuthModalMode) => void;
  closeAuthModal: () => void;
  setAuthModalMode: (mode: AuthModalMode) => void;
  login: (email: string, password: string) => Promise<UserDataSyncResult>;
  register: (username: string, email: string, password: string) => Promise<RegisterResult>;
  verifyEmail: (token: string) => Promise<UserDataSyncResult>;
  resendVerification: (email: string) => Promise<{
    emailSent?: boolean;
    verifyUrl?: string;
    message?: string;
  }>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  /**
   * Set when a signed-in session ended underneath the collector. Their local
   * data and the page they were on are kept until they sign in again or choose
   * to sign out on this device.
   */
  sessionExpired: ExpiredSession | null;
  /** Give up on the ended session: restore the signed-out data on this device. */
  endExpiredSession: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider = ({ children }: { children: ReactNode }) => {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<AuthModalMode>('login');
  const [sessionExpired, setSessionExpired] = useState<ExpiredSession | null>(() =>
    typeof window === 'undefined' ? null : readExpiredSession()
  );
  const userRef = useRef<User | null>(null);
  const expiredRef = useRef<ExpiredSession | null>(sessionExpired);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const clearExpired = useCallback(() => {
    forgetExpiredSession();
    expiredRef.current = null;
    setSessionExpired(null);
  }, []);

  const openAuthModal = useCallback((mode: AuthModalMode = 'login') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const initAuth = async () => {
      try {
        const currentUser = await authService.getCurrentUser();
        if (cancelled) return;
        setUser(currentUser);
        // Don't block first paint on vault/watchlist sync — run it in the background.
        if (currentUser) {
          if (expiredRef.current?.userId === currentUser.id) clearExpired();
          void syncUserDataOnLogin().catch((err) => {
            console.error('User data sync failed on boot:', err);
          });
        }
      } catch (error) {
        console.error('Failed to get current user:', error);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    initAuth();
    return () => {
      cancelled = true;
    };
  }, [clearExpired]);

  useEffect(() => {
    // A 401 while signed in means the session ended (expired or revoked). Keep
    // the collector's local data and the page they are on, and ask them to sign
    // in again over it. A 401 for a guest is not a session ending and must not
    // touch their local data.
    const onUnauthorized = () => {
      const signedIn = userRef.current;
      if (!signedIn || expiredRef.current) return;
      const expired: ExpiredSession = {
        userId: signedIn.id,
        email: signedIn.email,
        username: signedIn.username,
        returnTo: currentPath(),
      };
      rememberExpiredSession(expired);
      expiredRef.current = expired;
      userRef.current = null;
      setSessionExpired(expired);
      setUser(null);
      setAuthModalMode('login');
      setAuthModalOpen(true);
      void authService.logout().catch(() => undefined);
    };
    window.addEventListener('auth:unauthorized', onUnauthorized);
    return () => window.removeEventListener('auth:unauthorized', onUnauthorized);
  }, []);

  const finishSignedIn = useCallback(async (signedInUser: User): Promise<UserDataSyncResult> => {
    setUser(signedInUser);
    try {
      return await syncUserDataOnLogin();
    } catch (err) {
      console.error('Post-login sync failed:', err);
      return {
        vault: 'error',
        watchlists: 'error',
        alerts: 'error',
        message: 'Signed in, but cloud sync failed — retry from Settings',
      };
    }
  }, []);

  const login = useCallback(
    async (email: string, password: string) => {
      // After an ended session the local data belongs to that account, not to a
      // guest: snapshotting it as guest data would hand it to the next sign-out.
      if (!expiredRef.current) saveGuestSnapshot();
      const response = await authService.login(email, password);
      const result = await finishSignedIn(response.user);
      clearExpired();
      return result;
    },
    [finishSignedIn, clearExpired]
  );

  const register = useCallback(
    async (username: string, email: string, password: string): Promise<RegisterResult> => {
      saveGuestSnapshot();
      const response: AuthResponse = await authService.register(username, email, password);

      // Registration never signs you in — always wait for email verification.
      setUser(null);
      return {
        requiresVerification: true,
        emailSent: Boolean(response.emailSent),
        verifyUrl: response.verifyUrl,
        email,
        message:
          response.message ||
          (response.emailSent
            ? 'Check your email for a verification link.'
            : 'Account created. Configure SMTP to receive the verification email.'),
      };
    },
    []
  );

  const verifyEmail = useCallback(
    async (token: string) => {
      if (!expiredRef.current) saveGuestSnapshot();
      const response = await authService.verifyEmail(token);
      const result = await finishSignedIn(response.user);
      clearExpired();
      return result;
    },
    [finishSignedIn, clearExpired]
  );

  const resendVerification = useCallback(async (email: string) => {
    return authService.resendVerification(email);
  }, []);

  const logout = useCallback(async () => {
    await authService.logout();
    handleLogoutLocalData();
    clearExpired();
    setUser(null);
  }, [clearExpired]);

  const endExpiredSession = useCallback(() => {
    handleLogoutLocalData();
    clearExpired();
  }, [clearExpired]);

  const refreshUser = useCallback(async () => {
    const currentUser = await authService.getCurrentUser();
    setUser(currentUser);
  }, []);

  const value = useMemo(
    () => ({
      user,
      isAuthenticated: !!user,
      isLoading,
      authModalOpen,
      authModalMode,
      openAuthModal,
      closeAuthModal,
      setAuthModalMode,
      login,
      register,
      verifyEmail,
      resendVerification,
      logout,
      refreshUser,
      sessionExpired,
      endExpiredSession,
    }),
    [
      user,
      isLoading,
      authModalOpen,
      authModalMode,
      openAuthModal,
      closeAuthModal,
      login,
      register,
      verifyEmail,
      resendVerification,
      logout,
      refreshUser,
      sessionExpired,
      endExpiredSession,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
