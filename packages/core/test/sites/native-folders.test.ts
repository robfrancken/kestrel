import { lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { privateFolder, runFolder } from '#core/applets/sites/native/folders';

// The #346 review (blocker 1): a Unix socket's path has a limit, 103 bytes on macOS and 107 on Linux, and a data
// folder in a long home or temp folder passes it. MySQL and MariaDB can't do without their socket, so an instance
// whose run folder is too long gets a short one, /tmp/suite-<uid>/<hash>, that has to be a real folder of this
// user's, 0700, or nothing starts. Windows has no sockets to place.

const posix = process.platform !== 'win32';
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const temp = () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-folders-')));
  roots.push(root);
  return root;
};

/** A run folder path `bytes` long. */
const runOf = (bytes: number) => `/${'d'.repeat(bytes - '/run'.length - 1)}/run`;

describe('the run folder', () => {
  it('stays the instance’s own while a socket of up to 16 bytes there fits the OS’s limit', () => {
    // 86 + '/' + 16 = 103 on macOS; 90 + 1 + 16 = 107 on Linux.
    expect(runFolder(runOf(86), 'darwin', 501)).toBe(runOf(86));
    expect(runFolder(runOf(87), 'darwin', 501)).toMatch(/^\/tmp\/suite-501\/[0-9a-f]{16}$/);
    expect(runFolder(runOf(90), 'linux', 1000, {})).toBe(runOf(90));
    expect(runFolder(runOf(91), 'linux', 1000, {})).toMatch(/^\/tmp\/suite-1000\/[0-9a-f]{16}$/);
  });

  it('is under XDG_RUNTIME_DIR on Linux when the session has one, the user’s own already', () => {
    // Review of #355, item 6.
    const env = { XDG_RUNTIME_DIR: '/run/user/1000' };
    expect(runFolder(runOf(91), 'linux', 1000, env)).toMatch(/^\/run\/user\/1000\/suite\/[0-9a-f]{16}$/);
    // One that isn't absolute, or is too long itself, isn't used.
    expect(runFolder(runOf(91), 'linux', 1000, { XDG_RUNTIME_DIR: 'run/user' })).toMatch(
      /^\/tmp\/suite-1000\//,
    );
    expect(runFolder(runOf(91), 'linux', 1000, { XDG_RUNTIME_DIR: `/${'x'.repeat(80)}` })).toMatch(
      /^\/tmp\/suite-1000\//,
    );
    // Not on macOS, whose sessions have none.
    expect(runFolder(runOf(87), 'darwin', 501, env)).toMatch(/^\/tmp\/suite-501\//);
  });

  it('is short for a data folder in macOS’s temp folder, the same each time and one per instance', () => {
    const long =
      '/private/var/folders/0_/c920d3y5215dlbhx56w6knnw0000gn/T/suite-native-it-AbC123/sites/services';
    const mariadb = runFolder(`${long}/mariadb-11.8/run`, 'darwin', 501);
    expect(mariadb.length).toBeLessThan(40);
    expect(runFolder(`${long}/mariadb-11.8/run`, 'darwin', 501)).toBe(mariadb);
    expect(runFolder(`${long}/mysql-8.4/run`, 'darwin', 501)).not.toBe(mariadb);
  });

  it('stays put on Windows', () => {
    const long = `C:\\Users\\${'x'.repeat(120)}\\AppData\\Roaming\\data\\sites\\services\\mysql-8.4\\run`;
    expect(runFolder(long, 'win32', 0)).toBe(long);
  });
});

describe.skipIf(!posix)('a private folder', () => {
  const uid = process.getuid?.() ?? 0;

  it('is made 0700, with its parent', async () => {
    const dir = path.join(temp(), 'suite-x', 'abc');
    await privateFolder(dir, uid);
    for (const folder of [path.dirname(dir), dir]) expect(lstatSync(folder).mode & 0o777).toBe(0o700);
    // Again: it's there already, and still the user's.
    await privateFolder(dir, uid);
  });

  it('is never a link, at either level, and nothing is made where the link leads', async () => {
    const root = temp();
    const elsewhere = path.join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, path.join(root, 'suite-x'));
    await expect(privateFolder(path.join(root, 'suite-x', 'abc'), uid)).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
    expect(readdirSync(elsewhere)).toEqual([]);

    mkdirSync(path.join(root, 'suite-y'), { mode: 0o700 });
    symlinkSync(elsewhere, path.join(root, 'suite-y', 'abc'));
    await expect(privateFolder(path.join(root, 'suite-y', 'abc'), uid)).rejects.toMatchObject({
      code: 'IO_ERROR',
    });
  });

  it('is refused when someone else owns it', async () => {
    const dir = path.join(temp(), 'suite-x', 'abc');
    await expect(privateFolder(dir, uid + 1)).rejects.toMatchObject({ code: 'IO_ERROR' });
  });
});
