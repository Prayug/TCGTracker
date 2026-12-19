import axios from 'axios';

// Set global defaults for all axios requests
axios.defaults.withCredentials = true;
axios.defaults.timeout = 30000;

/**
 * A 401 from these is a wrong password or an unverified account, not a session
 * that ended, so it must not trigger session recovery.
 */
const CREDENTIAL_ATTEMPTS = ['/api/auth/login', '/api/auth/register'];

export function isCredentialAttempt(url: string | undefined): boolean {
  return Boolean(url) && CREDENTIAL_ATTEMPTS.some((path) => url!.includes(path));
}

// Global response interceptor for auth errors
axios.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && !isCredentialAttempt(error.config?.url)) {
      window.dispatchEvent(
        new CustomEvent('auth:unauthorized', { detail: { url: error.config?.url ?? null } })
      );
    }
    return Promise.reject(error);
  }
);

export { axios };
