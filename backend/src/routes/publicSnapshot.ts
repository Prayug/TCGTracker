/**
 * Serves a generated last-known-good snapshot directory as static files.
 *
 * The files are produced by `src/services/publicSnapshot/cli.ts`; this router
 * only reads them. The same directory can be served by any static host (the
 * site's CDN, nginx) so the data outlives an outage of this process; this
 * route exists so local development and a single-host deployment use the
 * same URLs.
 */
import fs from 'fs';
import path from 'path';
import { Router } from 'express';
import { SNAPSHOT_FILE_PATTERN, SNAPSHOT_MANIFEST_NAME } from '../services/publicSnapshot/format';

export function createPublicSnapshotRouter(directory: string | undefined): Router {
  const router = Router();

  router.get('/:file', (req, res) => {
    const file = req.params.file;
    // Names are generated; anything else (including path traversal) is refused.
    if (!directory || (file !== SNAPSHOT_MANIFEST_NAME && !SNAPSHOT_FILE_PATTERN.test(file))) {
      res.status(404).json({ error: 'No such snapshot file' });
      return;
    }
    const fullPath = path.join(path.resolve(directory), file);
    fs.readFile(fullPath, (err, body) => {
      if (err) {
        res.status(404).json({ error: 'No such snapshot file' });
        return;
      }
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      // Scope files carry their hash in the name and never change; the
      // manifest is the only file that must be revalidated.
      res.setHeader(
        'Cache-Control',
        file === SNAPSHOT_MANIFEST_NAME
          ? 'public, max-age=60, must-revalidate'
          : 'public, max-age=31536000, immutable'
      );
      res.send(body);
    });
  });

  return router;
}
