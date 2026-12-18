/**
 * Same-origin API responses that are allowed to fail in the isolated
 * environment, each with the reason. Everything else that fails is a test
 * failure. Keep this list short: an entry here is a documented
 * "provider unavailable" state, not a way to quiet a bug.
 */
export interface ExpectedFailure {
  /** Path prefix under the app origin. */
  path: string;
  /** Statuses this entry covers. */
  status: number[];
  reason: string;
}

export const EXPECTED_API_FAILURES: ExpectedFailure[] = [
  {
    path: '/api/auth/me',
    status: [401],
    reason: 'a guest has no session; the app treats 401 here as "not signed in"',
  },
  {
    path: '/api/grading/health',
    status: [502, 503],
    reason: 'the Python vision service is not started for this suite',
  },
  {
    path: '/api/deals',
    status: [502, 503],
    reason: 'the marketplace provider is unreachable: outbound network is blocked in isolated mode',
  },
];

export function expectedFailureFor(pathname: string, status: number): ExpectedFailure | undefined {
  return EXPECTED_API_FAILURES.find(
    (entry) => pathname.startsWith(entry.path) && entry.status.includes(status)
  );
}
