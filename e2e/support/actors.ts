/**
 * Disposable collectors for one test. Every identity is invented and unique
 * to the test and browser project, so parallel runs never share an account.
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
    testInfo.testId.replace(/[^a-z0-9]/gi, '').slice(0, 6),
  ]
    .join('')
    .toLowerCase();
  const handle = `${role}_${unique}`.slice(0, 40);
  return { username: handle, email: `${handle}@fixtures.test`, password: TEST_PASSWORD };
}
