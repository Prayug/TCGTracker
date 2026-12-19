/**
 * Disposable collectors for one test. Every identity is invented. A handle is
 * built from the worker process's start time, the browser project, the worker,
 * repeat and retry indexes, and the test's own half of its Playwright test id,
 * so no two tests share an account, whether they run in one worker or several.
 * Addresses use the reserved `.test` domain; mail lands in the local sink.
 */
import type { TestInfo } from '@playwright/test';

export interface Actor {
  username: string;
  email: string;
  /** Local test password for a disposable isolated instance. */
  password: string;
}

// One value per worker process, so a rerun against a server that is still up
// (E2E_BASE_URL) registers new people instead of colliding with the last run.
const RUN = Date.now().toString(36);

const TEST_PASSWORD = 'Fixture-Only-Passw0rd!';

export function newActor(testInfo: TestInfo, role: string): Actor {
  const unique = [
    RUN,
    testInfo.project.name.replace(/[^a-z0-9]/gi, ''),
    testInfo.workerIndex,
    testInfo.repeatEachIndex,
    testInfo.retry,
    // testId is `<file hash>-<test hash>`; the file half is the same for every test in a file.
    testInfo.testId.split('-').pop()!.slice(0, 8),
  ]
    .join('')
    .toLowerCase();
  const handle = `${role}_${unique}`;
  // Shortening it would cut the test's own hash off the end, so a long role fails instead.
  if (handle.length > 40) throw new Error(`newActor: "${handle}" is over 40 characters`);
  return { username: handle, email: `${handle}@fixtures.test`, password: TEST_PASSWORD };
}
