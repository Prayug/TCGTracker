/**
 * Import this first in any script that writes accounts or holdings, followed
 * by `../isolated/preflight`. It stops the process unless `TCG_ISOLATED=1`;
 * the preflight then applies the same rules as the isolated API: the database
 * must be an isolated file, credentials are blanked and outbound connections
 * are refused.
 */
import { isIsolatedEnv } from '../isolated/isolation';

if (!isIsolatedEnv()) {
  console.error(
    'Refusing to run: this script creates test accounts and only runs with TCG_ISOLATED=1 against a database under .isolated/ or the temp directory.'
  );
  process.exit(1);
}

// A script listens on nothing, but the preflight insists on an explicit port
// so that an isolated process can never default to the live one.
process.env.PORT = process.env.PORT || '0';
