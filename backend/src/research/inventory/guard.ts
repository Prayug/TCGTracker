/**
 * Database guard for research tooling.
 *
 * Research scripts read a snapshot or a private clone, never the live
 * database. A path is accepted only when it (and whatever it links to) sits
 * under an `.isolated/` directory or the OS temp directory.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { isIsolatedDatabasePath } from '../../isolated/isolation';

export interface GuardedDatabase {
  /** Real path after following links. */
  path: string;
  /** Read-only SQLite URI. */
  uri: string;
  sizeBytes: number;
}

/** The temp directory is itself a link on macOS (/var → /private/var). */
function isUnderRealTemp(real: string, realpath: (p: string) => string): boolean {
  let tempRoot: string;
  try {
    tempRoot = realpath(os.tmpdir());
  } catch {
    return false;
  }
  return real.startsWith(tempRoot + path.sep);
}

export function guardResearchDatabase(
  databasePath: string,
  realpath: (p: string) => string = fs.realpathSync,
  stat: (p: string) => { size: number } = fs.statSync,
  exists: (p: string) => boolean = fs.existsSync
): GuardedDatabase {
  if (!databasePath || databasePath === ':memory:') {
    throw new Error('A database file path is required.');
  }
  const given = path.resolve(databasePath);
  if (!isIsolatedDatabasePath(given)) {
    throw new Error(
      `Refusing to open "${databasePath}": research tooling only reads databases under an .isolated/ directory or the OS temp directory, never the live database.`
    );
  }
  if (!exists(given)) {
    throw new Error(`No database at "${databasePath}".`);
  }
  const real = realpath(given);
  if (!isIsolatedDatabasePath(real) && !isUnderRealTemp(real, realpath)) {
    throw new Error(
      `Refusing to open "${databasePath}": it links to "${real}", which is not an isolated location.`
    );
  }
  // `immutable` skips locking and WAL recovery, which is only safe for a file
  // nothing is writing to. A clone with a WAL beside it is opened plain read-only.
  const quiescent = !exists(`${real}-wal`);
  const uri = `file:${encodeURI(real)}?mode=ro${quiescent ? '&immutable=1' : ''}`;
  return { path: real, uri, sizeBytes: stat(real).size };
}
