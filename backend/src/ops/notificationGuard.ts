/**
 * Real notifications (email, alert delivery, the deal watcher) may only leave
 * the process on real time. A simulated clock, a test seed or the test
 * environment means the run is a rehearsal: whatever it decides, nobody is
 * told. The job runner routes every notifying step through this check.
 */
import type { Clock } from './clock';

export interface NotificationDecision {
  allowed: boolean;
  /** Why notifications are held back; absent when they are allowed. */
  reason?: string;
}

const present = (value: string | undefined): boolean => value != null && value.trim() !== '';

export function realNotificationsAllowed(
  clock: Clock,
  envVars: NodeJS.ProcessEnv = process.env
): NotificationDecision {
  if (!clock.isReal) return { allowed: false, reason: 'simulated clock' };
  if (present(envVars.TCG_FAKE_NOW)) return { allowed: false, reason: 'TCG_FAKE_NOW is set' };
  if (present(envVars.TCG_TEST_SEED)) return { allowed: false, reason: 'TCG_TEST_SEED is set' };
  if (envVars.NODE_ENV === 'test') return { allowed: false, reason: 'test environment' };
  return { allowed: true };
}
