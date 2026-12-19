import os from 'os';
import path from 'path';
import { guardResearchDatabase } from '../guard';
import { parseArgs } from '../cli';

const stat = () => ({ size: 1234 });
const yes = () => true;
const same = (p: string) => p;

describe('research database guard', () => {
  it('refuses a path outside an isolated location, such as the live database', () => {
    expect(() => guardResearchDatabase('/srv/app/backend/tcg-prices.db', same, stat, yes)).toThrow(
      /never the live database/
    );
    expect(() => guardResearchDatabase(':memory:', same, stat, yes)).toThrow(
      /file path is required/
    );
    expect(() => guardResearchDatabase('', same, stat, yes)).toThrow(/file path is required/);
  });

  it('refuses an isolated path that links to somewhere else', () => {
    expect(() =>
      guardResearchDatabase(
        '/repo/.isolated/snapshot/tcg-prices.db',
        () => '/srv/app/backend/tcg-prices.db',
        stat,
        yes
      )
    ).toThrow(/links to .* not an isolated location/);
  });

  it('reports a missing file', () => {
    expect(() =>
      guardResearchDatabase('/repo/.isolated/run/x/tcg.db', same, stat, () => false)
    ).toThrow(/No database at/);
  });

  it('opens a quiet snapshot immutable and a clone with a WAL plain read-only', () => {
    const snapshot = guardResearchDatabase(
      '/repo/.isolated/snapshot/tcg-prices.db',
      same,
      stat,
      (p) => !p.endsWith('-wal')
    );
    expect(snapshot).toEqual({
      path: '/repo/.isolated/snapshot/tcg-prices.db',
      uri: 'file:/repo/.isolated/snapshot/tcg-prices.db?mode=ro&immutable=1',
      sizeBytes: 1234,
    });
    const clone = guardResearchDatabase('/repo/.isolated/run/x/tcg.db', same, stat, yes);
    expect(clone.uri).toBe('file:/repo/.isolated/run/x/tcg.db?mode=ro');
  });

  it('accepts the OS temp directory', () => {
    const file = path.join(os.tmpdir(), 'inventory-test.db');
    expect(guardResearchDatabase(file, same, stat, yes).path).toBe(file);
  });
});

describe('inventory command arguments', () => {
  it('defaults outputs to docs/moonshot/research and the sample to 4000 series', () => {
    expect(parseArgs(['--db', 'x.db'], '/repo')).toEqual({
      db: 'x.db',
      json: '/repo/docs/moonshot/research/data-inventory.json',
      md: '/repo/docs/moonshot/research/data-inventory.md',
      sample: 4000,
      seed: 1,
    });
  });

  it('rejects missing, unknown and malformed options', () => {
    expect(() => parseArgs([], '/repo')).toThrow(/--db/);
    expect(() => parseArgs(['--db'], '/repo')).toThrow(/needs a value/);
    expect(() => parseArgs(['--db', 'x.db', '--everything', '1'], '/repo')).toThrow(
      /Unknown option/
    );
    expect(() => parseArgs(['--db', 'x.db', '--sample', '-3'], '/repo')).toThrow(/whole number/);
    expect(() => parseArgs(['x.db'], '/repo')).toThrow(/Unexpected argument/);
    expect(parseArgs(['--db', 'x.db', '--sample', '0', '--seed', '7'], '/repo')).toMatchObject({
      sample: 0,
      seed: 7,
    });
  });
});
