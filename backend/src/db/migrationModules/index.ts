import type { Migration } from '../migrationTypes';
import { vaultMigrations } from './vault';
import { pricingMigrations } from './pricing';
import { marketMigrations } from './market';
import { researchMigrations } from './research';
import { alertsMigrations } from './alerts';
import { showModeMigrations } from './showMode';
import { journalMigrations } from './journal';
import { bindersMigrations } from './binders';
import { dealsMigrations } from './deals';
import { gradingMigrations } from './grading';
import { tradeMigrations } from './trade';
import { perfMigrations } from './perf';
import { aiMigrations } from './ai';
import { packsMigrations } from './packs';
import { relationsMigrations } from './relations';
import { accountMigrations } from './account';
import { searchMigrations } from './search';
import { opsMigrations } from './ops';
import { securityMigrations } from './security';
import { yearbookMigrations } from './yearbook';
import { signalsMigrations } from './signals';

/**
 * Area-owned migrations. Each area keeps its own file and a reserved id range
 * so parallel work never collides on ids or on one giant array.
 */
export const MIGRATION_AREAS: Array<{
  area: string;
  start: number;
  end: number;
  migrations: Migration[];
}> = [
  { area: 'vault', start: 100, end: 119, migrations: vaultMigrations },
  { area: 'pricing', start: 120, end: 139, migrations: pricingMigrations },
  { area: 'market', start: 140, end: 159, migrations: marketMigrations },
  { area: 'research', start: 160, end: 179, migrations: researchMigrations },
  { area: 'alerts', start: 180, end: 199, migrations: alertsMigrations },
  { area: 'showMode', start: 200, end: 219, migrations: showModeMigrations },
  { area: 'journal', start: 220, end: 239, migrations: journalMigrations },
  { area: 'binders', start: 240, end: 259, migrations: bindersMigrations },
  { area: 'deals', start: 260, end: 279, migrations: dealsMigrations },
  { area: 'grading', start: 280, end: 299, migrations: gradingMigrations },
  { area: 'trade', start: 300, end: 319, migrations: tradeMigrations },
  { area: 'perf', start: 320, end: 339, migrations: perfMigrations },
  { area: 'ai', start: 340, end: 359, migrations: aiMigrations },
  { area: 'packs', start: 360, end: 379, migrations: packsMigrations },
  { area: 'relations', start: 380, end: 399, migrations: relationsMigrations },
  { area: 'account', start: 400, end: 419, migrations: accountMigrations },
  { area: 'search', start: 420, end: 439, migrations: searchMigrations },
  { area: 'ops', start: 440, end: 459, migrations: opsMigrations },
  { area: 'security', start: 460, end: 479, migrations: securityMigrations },
  { area: 'yearbook', start: 480, end: 499, migrations: yearbookMigrations },
  { area: 'signals', start: 500, end: 519, migrations: signalsMigrations },
];

function collect(): Migration[] {
  const seen = new Map<number, string>();
  const names = new Set<string>();
  const all: Migration[] = [];
  for (const { area, start, end, migrations } of MIGRATION_AREAS) {
    for (const migration of migrations) {
      if (migration.id < start || migration.id > end) {
        throw new Error(
          `Migration ${migration.id} (${migration.name}) is outside the ${area} range ${start}-${end}`
        );
      }
      if (seen.has(migration.id)) {
        throw new Error(
          `Duplicate migration id ${migration.id}: ${seen.get(migration.id)} and ${migration.name}`
        );
      }
      if (names.has(migration.name)) {
        throw new Error(`Duplicate migration name ${migration.name}`);
      }
      seen.set(migration.id, migration.name);
      names.add(migration.name);
      all.push(migration);
    }
  }
  return all.sort((a, b) => a.id - b.id);
}

export const moduleMigrations: Migration[] = collect();
