/**
 * Reads the isolated API's local mail sink: one JSON file per message under
 * .isolated/run/<name>/storage/mail. Nothing is ever sent anywhere.
 */
import fs from 'node:fs';
import path from 'node:path';

export interface SunkMail {
  id: string;
  to: string;
  subject: string;
  text: string;
  sentAt: string;
}

function mailDir(): string {
  const dir = process.env.E2E_MAIL_DIR;
  if (!dir) throw new Error('E2E_MAIL_DIR is not set (playwright.config.ts sets it).');
  return path.resolve(dir);
}

export function readMailTo(address: string): SunkMail[] {
  const dir = mailDir();
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as SunkMail)
    .filter((mail) => mail.to === address);
}

/** Wait for the newest message to an address and return it. */
export async function waitForMailTo(address: string, timeoutMs = 15_000): Promise<SunkMail> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const mail = readMailTo(address).pop();
    if (mail) return mail;
    if (Date.now() > deadline) throw new Error(`No mail for ${address} in ${mailDir()}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** The first link in a message body. */
export function firstLink(mail: SunkMail): URL {
  const match = mail.text.match(/https?:\/\/\S+/);
  if (!match) throw new Error(`No link in the message "${mail.subject}"`);
  return new URL(match[0]);
}
