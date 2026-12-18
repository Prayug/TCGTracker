/**
 * Create the fixture collectors and their holdings on an isolated database,
 * through the same services the API uses (registration, the email
 * verification link from the local mail sink, vault mutations).
 *
 *   TCG_ISOLATED=1 DATABASE_PATH=../.isolated/run/NAME/tcg.db \
 *   TCG_ISOLATED_STORAGE=../.isolated/run/NAME/storage \
 *     npx ts-node --transpile-only src/scripts/seedFixtures.ts
 *
 * Refuses to run without TCG_ISOLATED=1. Running it again changes nothing:
 * accounts are reused and the holdings mutation is replayed, not re-applied.
 */
import '../testSupport/requireIsolated';
import '../isolated/preflight';
import { initializeDatabase, getDb } from '../db/database';
import { runMigrations } from '../db/migrations';
import { readSunkMail } from '../isolated/mailSink';
import { AuthService } from '../services/authService';
import { PortfolioService } from '../services/portfolioService';
import {
  FIXTURE_ACTORS,
  fixtureSeedMutation,
  type FixtureActor,
} from '../testSupport/fixtureActors';
import { getDbRow } from '../utils/dbAsync';

const print = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

interface UserRow {
  id: number;
  email_verified: number;
}

function verificationToken(email: string): string {
  const mail = readSunkMail()
    .filter((message) => message.to === email)
    .pop();
  const token = mail?.text.match(/[?&]token=([A-Za-z0-9]+)/)?.[1];
  if (!token) throw new Error(`No verification mail for ${email} in the local mail sink.`);
  return token;
}

async function seedActor(
  actor: FixtureActor,
  auth: AuthService,
  portfolio: PortfolioService
): Promise<string> {
  const db = getDb();
  const find = () =>
    getDbRow<UserRow>(db, 'SELECT id, email_verified FROM users WHERE email = ?', [actor.email]);

  let user = await find();
  if (!user) {
    await auth.register(actor.username, actor.email, actor.password);
    user = await find();
  }
  if (!user) throw new Error(`Could not create ${actor.email}.`);
  if (!user.email_verified) await auth.verifyEmailToken(verificationToken(actor.email));

  const response = await portfolio.applyVaultMutations(user.id, {
    mutations: [fixtureSeedMutation(actor)],
  });
  const result = response.results[0];
  if (!result || result.status !== 'applied') {
    throw new Error(`Holdings for ${actor.email} were not applied: ${JSON.stringify(result)}`);
  }
  const outcome = result.replayed ? 'already seeded' : 'seeded';
  return `${actor.key}  ${actor.email}  user ${user.id}  ${actor.lots.length} lots  ${outcome}`;
}

async function main(): Promise<void> {
  await initializeDatabase();
  const db = getDb();
  await runMigrations(db);
  const auth = new AuthService(db);
  const portfolio = new PortfolioService(db);
  await auth.init();

  for (const actor of FIXTURE_ACTORS) print(await seedActor(actor, auth, portfolio));
  print('Passwords are in backend/src/testSupport/fixtureActors.ts.');
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
