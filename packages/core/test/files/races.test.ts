import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSqlFiles } from '#core/files';
import { silentLogger } from '#core/server/logger';
import { createMemoryStore } from '#core/store/memory';

// Races between the checks and the file system calls after them.
// ROB-90: a save checks the file's folder, writes a temp file next to it, and renames it over. A folder swapped for a
// link after the check would take the temp file and the rename elsewhere, so the folder is checked again once the
// temp file is written. (A swap after the temp file exists makes the rename miss it, which fails on its own.)
// Review of #78, L2: a read checks the file, then opens it; the opened file must be the one checked.
// Re-check of #78: the identity the checks record is the file's own, so a link swapped in after realpath can't lend
// them its target's.

/** Runs once, right before the temp file is written: after the checks, where a swap would win the race. */
const beforeTempWrite = vi.hoisted(() => ({ run: null as (() => void) | null }));
/** Runs once, right before a file ending in `.sql` is opened. */
const beforeOpen = vi.hoisted(() => ({ run: null as (() => void) | null }));
/** Runs once, right after a path ending in `.sql` is resolved: before the checks take its identity. */
const afterRealpath = vi.hoisted(() => ({ run: null as (() => void) | null }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    realpath: async (...args: Parameters<typeof actual.realpath>) => {
      const real = await actual.realpath(...args);
      if (typeof args[0] === 'string' && args[0].endsWith('.sql')) {
        const run = afterRealpath.run;
        afterRealpath.run = null;
        run?.();
      }
      return real;
    },
    open: async (...args: Parameters<typeof actual.open>) => {
      if (typeof args[0] === 'string' && args[0].endsWith('.sql')) {
        const run = beforeOpen.run;
        beforeOpen.run = null;
        run?.();
      }
      return actual.open(...args);
    },
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      if (typeof args[0] === 'string' && args[0].endsWith('.tmp')) {
        const run = beforeTempWrite.run;
        beforeTempWrite.run = null;
        beforeOpen.run = null;
        run?.();
      }
      await actual.writeFile(...args);
    },
  };
});

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'sql-race-')));
});
afterEach(() => {
  beforeTempWrite.run = null;
  afterRealpath.run = null;
  rmSync(root, { recursive: true, force: true });
});

describe('a save whose folder is swapped for a link before the rename', () => {
  it('is refused, and writes nothing where the link leads', async ({ skip }) => {
    const paths = {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'temp'),
      logsDir: path.join(root, 'logs'),
    };
    const [queries, other] = [path.join(root, 'queries'), path.join(root, 'other')];
    for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir, queries, other]) mkdirSync(dir);
    const file = path.join(queries, 'a.sql');
    writeFileSync(file, 'mine');
    writeFileSync(path.join(other, 'a.sql'), 'theirs');
    const files = createSqlFiles({ paths, logger: silentLogger, store: createMemoryStore() });
    await files.grant([file]);
    const read = await files.read(file);

    beforeTempWrite.run = () => {
      renameSync(queries, `${queries}-old`);
      try {
        symlinkSync(other, queries);
      } catch {
        renameSync(`${queries}-old`, queries);
      }
    };
    const saving = files.write({ ...read, text: 'new', expect: { hash: read.hash } });
    await expect(saving).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notChosen' } });
    if (readdirSync(root).includes('queries-old') === false) skip('symlinks need a privilege here');
    expect(readFileSync(path.join(other, 'a.sql'), 'utf8')).toBe('theirs');
    expect(readdirSync(other)).toEqual(['a.sql']);
    expect(readFileSync(path.join(`${queries}-old`, 'a.sql'), 'utf8')).toBe('mine');
  });
});

describe('a read whose file is swapped for a link after the checks', () => {
  it('is refused, and returns nothing of what the link leads to', async ({ skip }) => {
    const paths = {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'temp'),
      logsDir: path.join(root, 'logs'),
    };
    for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir]) mkdirSync(dir);
    const [file, secret] = [path.join(root, 'a.sql'), path.join(root, 'credentials')];
    writeFileSync(file, 'mine');
    writeFileSync(secret, 'token');
    const files = createSqlFiles({ paths, logger: silentLogger, store: createMemoryStore() });
    await files.grant([file]);

    let swapped = false;
    beforeOpen.run = () => {
      unlinkSync(file);
      try {
        symlinkSync(secret, file);
        swapped = true;
      } catch {
        writeFileSync(file, 'mine');
      }
    };
    const reading = files.read(file);
    await expect(reading).rejects.toMatchObject({ code: 'IO_ERROR', data: { code: 'EAGAIN' } });
    if (!swapped) skip('symlinks need a privilege here');
    const error = await reading.catch((caught: unknown) => caught);
    expect(JSON.stringify(error)).not.toContain('token');
  });
});

describe('a read whose file is swapped for a link between realpath and the identity check', () => {
  it('is refused, and returns nothing of what the link leads to', async ({ skip }) => {
    const paths = {
      dataDir: path.join(root, 'data'),
      tempDir: path.join(root, 'temp'),
      logsDir: path.join(root, 'logs'),
    };
    for (const dir of [paths.dataDir, paths.tempDir, paths.logsDir]) mkdirSync(dir);
    const [file, secret] = [path.join(root, 'a.sql'), path.join(root, 'credentials')];
    writeFileSync(file, 'mine');
    writeFileSync(secret, 'token');
    const files = createSqlFiles({ paths, logger: silentLogger, store: createMemoryStore() });
    await files.grant([file]);

    let swapped = false;
    afterRealpath.run = () => {
      try {
        unlinkSync(file);
        symlinkSync(secret, file);
        swapped = true;
      } catch {
        // Skipped below.
      }
    };
    const outcome = await files.read(file).catch((caught: unknown) => caught);
    if (!swapped) skip('symlinks need a privilege here');
    expect(outcome).toMatchObject({ code: 'IO_ERROR', data: { code: 'EAGAIN' } });
    expect(JSON.stringify(outcome)).not.toContain('token');
  });
});
