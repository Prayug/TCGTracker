/**
 * Must be the first import of `src/index.ts`.
 *
 * When `TCG_ISOLATED=1` this validates the boot, blanks credentials before
 * `config/env.ts` reads them, and installs the outbound network guard. In a
 * normal boot it does nothing.
 */
import fs from 'fs';
import dotenv from 'dotenv';
import {
  isIsolatedEnv,
  isolatedEnvOverrides,
  readIsolation,
  scrubProxyEnv,
  validateIsolatedBoot,
} from './isolation';
import { installNetworkGuard } from './networkGuard';

if (isIsolatedEnv()) {
  // Load .env first so anything it holds is overwritten below instead of being
  // picked up later by config/env.ts.
  dotenv.config();

  const result = validateIsolatedBoot({ env: process.env, fileExists: fs.existsSync });
  if (!result.ok) {
    console.error('Isolated mode refused to start:');
    for (const error of result.errors) console.error(`  - ${error}`);
    process.exit(1);
  }

  Object.assign(process.env, isolatedEnvOverrides(process.env));
  // A proxy on loopback would let a request out through an allowed address.
  scrubProxyEnv(process.env);
  const cfg = readIsolation();
  fs.mkdirSync(cfg.mailSinkDir, { recursive: true });
  installNetworkGuard(cfg.allowHosts);

  console.log(
    `[isolated] db=${process.env.DATABASE_PATH} port=${process.env.PORT} storage=${cfg.storageDir} jobs=${cfg.jobsEnabled ? 'on' : 'off'} outbound=${cfg.allowHosts.length ? cfg.allowHosts.join(',') : 'loopback only'}`
  );
}
