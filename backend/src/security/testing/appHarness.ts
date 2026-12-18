/**
 * The whole API as production wires it (routes.ts on a database built by the
 * real bootstrap and migration chain), on in-memory SQLite, for the security
 * suite. Accounts are invented and signed with the test secret; nothing here
 * reaches a network.
 */
import express from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../../config/env';
import { getDb, initializeDatabase } from '../../db/database';
import { runMigrations } from '../../db/migrations';
import { registerRoutes } from '../../routes';
import { AuthService } from '../../services/authService';
import { AlertService } from '../../services/alertService';
import { PortfolioService } from '../../services/portfolioService';
import { BinderService } from '../../services/binderService';
import { WatchlistService } from '../../services/watchlistService';
import { runDb } from '../../utils/dbAsync';

export interface Actor {
  id: number;
  username: string;
  email: string;
  auth: { Authorization: string };
}

/** Builds the schema the way index.ts does, with its timers held so the run can exit. */
export async function bootDatabase(): Promise<void> {
  const handle = { ref: () => handle, unref: () => handle };
  const timeout = jest.spyOn(global, 'setTimeout').mockImplementation((() => handle) as never);
  const interval = jest.spyOn(global, 'setInterval').mockImplementation((() => handle) as never);
  try {
    await initializeDatabase();
  } finally {
    timeout.mockRestore();
    interval.mockRestore();
  }
  await runMigrations(getDb());
}

/**
 * Every router mounted by routes.ts behind a plain JSON parser. The global
 * per-IP limiter is left out on purpose: the matrix sends hundreds of requests
 * and the limiter is covered separately.
 */
export async function bootApp(): Promise<express.Express> {
  await bootDatabase();
  const db = getDb();
  const authService = new AuthService(db);
  const alertService = new AlertService(db);
  const watchlistService = new WatchlistService(db);
  await Promise.all([authService.init(), alertService.init(), watchlistService.ensureSchema()]);
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  registerRoutes(app, {
    authService,
    alertService,
    portfolioService: new PortfolioService(db),
    binderService: new BinderService(db),
    watchlistService,
  });
  return app;
}

export async function closeDatabase(): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    getDb().close((err) => (err ? reject(err) : resolve()))
  );
}

export async function createActor(username: string): Promise<Actor> {
  const email = `${username}@collectors.test`;
  const { lastID } = await runDb(
    getDb(),
    'INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)',
    [username, email, 'not-a-real-hash']
  );
  const token = jwt.sign({ id: lastID, email, username }, env.jwt.secret, { expiresIn: '1h' });
  return { id: lastID, username, email, auth: { Authorization: `Bearer ${token}` } };
}
