import { FormEvent, useEffect, useState } from 'react';
import type { UserDataSyncResult } from '../services/userDataSyncService';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { PageHeader, PageShell } from '../components/layout/PageShell';
import { useAuth } from '../hooks/useAuth';
import { useToast } from '../components/common/Toast';
import { formatApiError } from '../utils/apiError';

/**
 * A verification link works once. React can run the verifying effect twice for
 * one visit (development double-mount, a dependency that changes identity), and
 * a second request with the same token would fail and show an error to someone
 * who was just verified. One request per token, shared by every run.
 */
const verifications = new Map<string, Promise<UserDataSyncResult>>();

function verifyTokenOnce(
  token: string,
  verify: (token: string) => Promise<UserDataSyncResult>
): Promise<UserDataSyncResult> {
  const existing = verifications.get(token);
  if (existing) return existing;
  const request = verify(token);
  verifications.set(token, request);
  // A failed attempt (network, expired) may be retried from a fresh visit.
  request.catch(() => verifications.delete(token));
  return request;
}

export function VerifyEmailPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const { verifyEmail, resendVerification, openAuthModal } = useAuth();
  const [resendEmail, setResendEmail] = useState('');
  const [resendState, setResendState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
  const [resendMessage, setResendMessage] = useState<string | null>(null);

  const handleResend = async (e: FormEvent) => {
    e.preventDefault();
    setResendState('sending');
    try {
      const result = await resendVerification(resendEmail.trim());
      setResendState('sent');
      // The server's wording never says whether the address has an account.
      setResendMessage(
        result.message || 'If that email is registered and unverified, a new link was sent.'
      );
    } catch (err: unknown) {
      setResendState('failed');
      setResendMessage(formatApiError(err, 'Could not send a new link. Try again in a minute.'));
    }
  };
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [status, setStatus] = useState<'loading' | 'success' | 'error'>(
    token ? 'loading' : 'error'
  );
  const [message, setMessage] = useState(
    token ? 'Verifying your email…' : 'Missing verification token.'
  );

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let redirect: number | undefined;

    void (async () => {
      try {
        const sync = await verifyTokenOnce(token, verifyEmail);
        if (cancelled) return;
        setStatus('success');
        setMessage(sync.message || 'Email verified. You are signed in.');
        showToast('Email verified — welcome!', 'success');
        redirect = window.setTimeout(() => navigate('/vault', { replace: true }), 1600);
      } catch (err: unknown) {
        if (cancelled) return;
        setStatus('error');
        setMessage(formatApiError(err, 'Verification failed'));
      }
    })();

    return () => {
      cancelled = true;
      // Leaving the page cancels the trip to the vault.
      if (redirect !== undefined) window.clearTimeout(redirect);
    };
  }, [token, verifyEmail, navigate, showToast]);

  return (
    <PageShell>
      <PageHeader title="Email verification" description={message} />
      <div className="mx-auto flex max-w-md flex-col items-center rounded-xl border border-border-default bg-surface-raised px-6 py-10 text-center">
        {status === 'loading' && (
          <Loader2 className="mb-4 h-10 w-10 animate-spin text-accent" aria-hidden />
        )}
        {status === 'success' && <CheckCircle2 className="mb-4 h-10 w-10 text-gain" aria-hidden />}
        {status === 'error' && <XCircle className="mb-4 h-10 w-10 text-loss" aria-hidden />}

        <p className="text-sm text-ink-secondary">{message}</p>

        {status === 'success' && (
          <p className="mt-3 text-xs text-ink-muted">Redirecting to your vault…</p>
        )}

        {status === 'error' && (
          <div className="mt-6 w-full space-y-5 text-left">
            <form onSubmit={(e) => void handleResend(e)} className="space-y-2">
              <label htmlFor="resend-email" className="block text-meta text-ink-secondary">
                Send a new link to
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  id="resend-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={resendEmail}
                  onChange={(e) => setResendEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="h-11 min-w-0 flex-1 rounded-md border border-border-control bg-surface-raised px-3 text-[16px] text-ink-primary placeholder:text-ink-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-[var(--ring-accent)]"
                />
                <button
                  type="submit"
                  disabled={resendState === 'sending'}
                  className="btn-primary min-h-[44px] justify-center"
                >
                  {resendState === 'sending' ? 'Sending…' : 'Send new link'}
                </button>
              </div>
              {resendMessage ? (
                <p
                  role={resendState === 'failed' ? 'alert' : 'status'}
                  className={`text-[13px] ${resendState === 'failed' ? 'text-loss' : 'text-ink-secondary'}`}
                >
                  {resendMessage}
                </p>
              ) : (
                <p className="text-[12px] text-ink-muted">
                  Links work once and expire after 24 hours.
                </p>
              )}
            </form>
            <div className="flex flex-wrap items-center justify-center gap-3 border-t border-rule pt-4">
              <span className="text-[13px] text-ink-muted">Already verified?</span>
              <button
                type="button"
                onClick={() => openAuthModal('login')}
                className="btn-secondary min-h-[44px]"
              >
                Sign in
              </button>
              <Link to="/settings?mode=register" className="btn-ghost min-h-[44px]">
                Create account
              </Link>
            </div>
          </div>
        )}
      </div>
    </PageShell>
  );
}
