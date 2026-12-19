/**
 * Local mail sink for isolated mode. Each message becomes one JSON file so a
 * test (or a person) can read exactly what would have been sent.
 */
import fs from 'fs';
import path from 'path';
import { readIsolation } from './isolation';

export interface SunkMail {
  id: string;
  to: string;
  subject: string;
  text: string;
  sentAt: string;
}

let counter = 0;

export function sinkMail(message: { to: string; subject: string; text: string }): SunkMail {
  const cfg = readIsolation();
  fs.mkdirSync(cfg.mailSinkDir, { recursive: true });
  counter += 1;
  const sentAt = new Date().toISOString();
  const id = `${sentAt.replace(/[:.]/g, '-')}-${String(counter).padStart(4, '0')}`;
  const mail: SunkMail = { id, sentAt, ...message };
  fs.writeFileSync(path.join(cfg.mailSinkDir, `${id}.json`), JSON.stringify(mail, null, 2));
  return mail;
}

export function readSunkMail(): SunkMail[] {
  const cfg = readIsolation();
  if (!fs.existsSync(cfg.mailSinkDir)) return [];
  return fs
    .readdirSync(cfg.mailSinkDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(cfg.mailSinkDir, f), 'utf8')) as SunkMail);
}

export function clearSunkMail(): void {
  const cfg = readIsolation();
  if (!fs.existsSync(cfg.mailSinkDir)) return;
  for (const f of fs.readdirSync(cfg.mailSinkDir)) {
    if (f.endsWith('.json')) fs.unlinkSync(path.join(cfg.mailSinkDir, f));
  }
}
