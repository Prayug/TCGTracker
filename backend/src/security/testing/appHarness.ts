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
import { runDb } from '../../utils/dbAsync';

type RoutesModule = typeof import('../../routes');
type ServiceModules = {
  auth: typeof import('../../services/authService');
  alerts: typeof import('../../services/alertService');
  portfolio: typeof import('../../services/portfolioService');
  binders: typeof import('../../services/binderService');
  watchlists: typeof import('../../services/watchlistService');
};

/**
 * Loads the route tree with every timer it starts at import unref'd, so a
 * module-level cache sweep cannot keep the test process alive.
 */
function loadRouteTree(): { routes: RoutesModule; services: ServiceModules } {
  const realSetInterval = global.setInterval;
  const spy = jest.spyOn(global, 'setInterval').mockImplementation(((
    fn: () => void,
    ms?: number
  ) => {
    const timer = realSetInterval(fn, ms);
    timer.unref();
    return timer;
  }) as never);
  try {
    /* eslint-disable @typescript-eslint/no-require-imports */
    return {
      routes: require('../../routes') as RoutesModule,
      services: {
        auth: require('../../services/authService'),
        alerts: require('../../services/alertService'),
        portfolio: require('../../services/portfolioService'),
        binders: require('../../services/binderService'),
        watchlists: require('../../services/watchlistService'),
      },
    };
    /* eslint-enable @typescript-eslint/no-require-imports */
  } finally {
    spy.mockRestore();
  }
}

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
  const { routes, services } = loadRouteTree();
  const db = getDb();
  const authService = new services.auth.AuthService(db);
  const alertService = new services.alerts.AlertService(db);
  const watchlistService = new services.watchlists.WatchlistService(db);
  await Promise.all([authService.init(), alertService.init(), watchlistService.ensureSchema()]);
  const app = express();
  app.use(express.json({ limit: '20mb' }));
  routes.registerRoutes(app, {
    authService,
    alertService,
    portfolioService: new services.portfolio.PortfolioService(db),
    binderService: new services.binders.BinderService(db),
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
