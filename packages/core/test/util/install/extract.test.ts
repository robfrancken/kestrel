import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { extractArchive, InstallError } from '#core/util/install';
import { tarGzOf, tarOf, tempFolders, zipOf, type TarEntry } from '../../runtimes/managed/fixtures';

// Unpacking a verified download (sites Phase 3 plan §3.1.3 step 5; shared with WP 5.2's driver installs since its PR 2):
// nothing lands outside the folder, and an archive with anything that could escape it, or that is too big, unpacks
// nothing useful and says `unsafeArchive`.

const folders = tempFolders();
afterEach(() => folders.cleanup());

const POSIX = process.platform !== 'win32';

async function extractTar(
  entries: readonly TarEntry[],
  options: { strip?: number; unpackedMax?: number; maxEntries?: number } = {},
) {
  const dir = folders.make();
  const file = path.join(dir, 'runtime.tar.gz');
  writeFileSync(file, tarGzOf(entries));
  const dest = path.join(dir, 'out');
  await extractArchive(file, dest, {
    archive: 'tar.gz',
    strip: options.strip ?? 0,
    unpackedMax: options.unpackedMax ?? 10_000_000,
    ...(options.maxEntries === undefined ? {} : { maxEntries: options.maxEntries }),
  });
  return { dir, dest };
}

async function unsafe(run: Promise<unknown>): Promise<void> {
  const error = await run.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(InstallError);
  expect((error as InstallError).problem).toBe('unsafeArchive');
}

describe('tar.gz', () => {
  it('unpacks files and folders, dropping the leading folder it is asked to strip', async () => {
    const { dest } = await extractTar(
      [
        { name: 'php-8.4/', type: '5' },
        { name: 'php-8.4/bin/', type: '5' },
        { name: 'php-8.4/bin/php', body: '#!/bin/sh\necho 8.4.23\n', mode: 0o755 },
        { name: 'php-8.4/README', body: 'hello' },
      ],
      { strip: 1 },
    );
    expect(readFileSync(path.join(dest, 'README'), 'utf8')).toBe('hello');
    expect(existsSync(path.join(dest, 'php-8.4'))).toBe(false);
    if (POSIX) {
      expect(statSync(path.join(dest, 'bin/php')).mode & 0o777).toBe(0o700);
      expect(statSync(path.join(dest, 'README')).mode & 0o777).toBe(0o600);
    }
  });

  it('refuses every entry that could land outside the folder', async () => {
    const hostile: TarEntry[][] = [
      [{ name: '../evil', body: 'x' }],
      [{ name: 'a/../../evil', body: 'x' }],
      [{ name: '/etc/evil', body: 'x' }],
      [{ name: 'C:\\evil', body: 'x' }],
      [{ name: 'bin\\php', body: 'x' }],
      [{ name: 'link', type: '2', linkname: '/etc/passwd' }],
      [{ name: 'bin/link', type: '2', linkname: '../../outside' }],
      [{ name: 'hard', type: '1', linkname: 'bin/php' }],
      [{ name: 'fifo', type: '6' }],
      [{ name: 'tty', type: '3' }],
    ];
    for (const entries of hostile) await unsafe(extractTar(entries));
  });

  it('refuses a chain of links that leaves the folder on disk, though each stays inside as text', async () => {
    // d1/d2/l1 → ../.. is the folder itself, so through it l2's `..` climbs above the folder.
    const chain = (target: string): TarEntry[] => [
      { name: 'd1/', type: '5' },
      { name: 'd1/d2/', type: '5' },
      { name: 'd1/d2/l1', type: '2', linkname: '../..' },
      { name: 'l2', type: '2', linkname: target },
    ];
    const dir = folders.make();
    writeFileSync(path.join(dir, 'OUTSIDE'), 'not the runtime’s');
    const file = path.join(dir, 'runtime.tar.gz');
    writeFileSync(file, tarGzOf(chain('d1/d2/l1/../OUTSIDE')));

    await unsafe(
      extractArchive(file, path.join(dir, 'out'), { archive: 'tar.gz', strip: 0, unpackedMax: 1_000_000 }),
    );
    // And one that leads nowhere: a link that doesn't resolve is refused too.
    await unsafe(extractTar(chain('d1/d2/l1/../../NOWHERE')));
  });

  it('says why in fixed words, never with a path on this computer', async () => {
    const dir = folders.make();
    const error = await extractArchive(path.join(dir, 'missing.tar.gz'), path.join(dir, 'out'), {
      archive: 'tar.gz',
      strip: 0,
      unpackedMax: 1000,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(InstallError);
    expect((error as InstallError).message).not.toContain(dir);
    expect((error as InstallError).message).not.toContain(path.basename(dir));
  });

  it('keeps a relative link that stays inside, as Node’s bin/npm is', async () => {
    const { dest } = await extractTar([
      { name: 'lib/node_modules/npm/bin/npm-cli.js', body: 'cli' },
      { name: 'bin/npm', type: '2', linkname: '../lib/node_modules/npm/bin/npm-cli.js' },
    ]);
    if (POSIX) {
      expect(lstatSync(path.join(dest, 'bin/npm')).isSymbolicLink()).toBe(true);
      expect(readlinkSync(path.join(dest, 'bin/npm'))).toBe('../lib/node_modules/npm/bin/npm-cli.js');
    }
  });

  it('clears setuid, setgid and sticky bits', async () => {
    const { dest } = await extractTar([{ name: 'tool', body: 'x', mode: 0o6755 }]);
    if (POSIX) expect(statSync(path.join(dest, 'tool')).mode & 0o7777).toBe(0o700);
  });

  it('refuses too many entries, and more bytes than the manifest allows', async () => {
    const many = Array.from({ length: 6 }, (_, n) => ({ name: `f${n}`, body: 'x' }));
    await unsafe(extractTar(many, { maxEntries: 5 }));
    await unsafe(extractTar([{ name: 'big', body: Buffer.alloc(2048) }], { unpackedMax: 1024 }));
  });

  it('refuses a file that isn’t a gzip tar at all', async () => {
    const dir = folders.make();
    const file = path.join(dir, 'runtime.tar.gz');
    writeFileSync(file, 'not an archive');
    await unsafe(
      extractArchive(file, path.join(dir, 'out'), { archive: 'tar.gz', strip: 0, unpackedMax: 1000 }),
    );
  });
});

// Cloudflared's Linux and Windows releases are the executable itself: nothing to unpack, only a name to give it.
describe('binary', () => {
  it('saves the download as the named executable, user-only and executable', async () => {
    const dir = folders.make();
    const file = path.join(dir, 'tool.download');
    writeFileSync(file, '#!/bin/sh\necho 1.0.0\n');
    const dest = path.join(dir, 'out');
    await extractArchive(file, dest, { archive: 'binary', strip: 0, unpackedMax: 1000, bin: 'tool' });
    expect(readdirSync(dest)).toEqual(['tool']);
    expect(readFileSync(path.join(dest, 'tool'), 'utf8')).toBe('#!/bin/sh\necho 1.0.0\n');
    if (POSIX) expect(statSync(path.join(dest, 'tool')).mode & 0o777).toBe(0o700);
  });

  it('refuses a name with a folder in it, or none, and more bytes than allowed', async () => {
    for (const bin of [undefined, 'bin/tool', '../tool', 'a:b']) {
      const dir = folders.make();
      const file = path.join(dir, 'tool.download');
      writeFileSync(file, 'x');
      const dest = path.join(dir, 'out');
      await unsafe(
        extractArchive(file, dest, {
          archive: 'binary',
          strip: 0,
          unpackedMax: 1000,
          ...(bin === undefined ? {} : { bin }),
        }),
      );
      expect(existsSync(dest) ? readdirSync(dest) : [], String(bin)).toEqual([]);
    }
    const dir = folders.make();
    const file = path.join(dir, 'tool.download');
    writeFileSync(file, 'x'.repeat(2000));
    await unsafe(
      extractArchive(file, path.join(dir, 'out'), {
        archive: 'binary',
        strip: 0,
        unpackedMax: 1000,
        bin: 'tool',
      }),
    );
  });
});

describe('tar.xz', () => {
  it('decompresses with the system’s xz, then unpacks with the same rules', async () => {
    const dir = folders.make();
    const file = path.join(dir, 'runtime.tar.xz');
    writeFileSync(file, 'xz bytes');
    const dest = path.join(dir, 'out');
    // A stand-in for `xz -dc`: writes the plain tar the real one would.
    const unxz = (_archive: string, out: string) => {
      writeFileSync(out, tarOf([{ name: 'mysql/bin/mysqld', body: 'x', mode: 0o755 }]));
      return Promise.resolve();
    };
    await extractArchive(file, dest, { archive: 'tar.xz', strip: 1, unpackedMax: 1_000_000 }, { unxz });
    expect(readFileSync(path.join(dest, 'bin/mysqld'), 'utf8')).toBe('x');
    const evil = (_archive: string, out: string) => {
      writeFileSync(out, tarOf([{ name: '../evil', body: 'x' }]));
      return Promise.resolve();
    };
    await unsafe(
      extractArchive(
        file,
        path.join(dir, 'out2'),
        { archive: 'tar.xz', strip: 0, unpackedMax: 1000 },
        { unxz: evil },
      ),
    );
  });

  it('says extractorMissing without xz', async () => {
    const dir = folders.make();
    const file = path.join(dir, 'runtime.tar.xz');
    writeFileSync(file, 'xz bytes');
    const error = await extractArchive(
      file,
      path.join(dir, 'out'),
      { archive: 'tar.xz', strip: 0, unpackedMax: 1000 },
      { xzBinary: path.join(dir, 'no-such-xz') },
    ).catch((caught: unknown) => caught);
    expect((error as InstallError).problem).toBe('extractorMissing');
  });
});

describe('zip', () => {
  async function extractZip(bytes: Buffer, unpackedMax = 1_000_000) {
    const dir = folders.make();
    const file = path.join(dir, 'runtime.zip');
    writeFileSync(file, bytes);
    const dest = path.join(dir, 'out');
    await extractArchive(file, dest, { archive: 'zip', strip: 1, unpackedMax });
    return dest;
  }

  it('unpacks files, keeping the execute bit', async () => {
    const dest = await extractZip(
      await zipOf([
        { name: 'node-v24/node.exe', body: 'MZ', mode: 0o100755 },
        { name: 'node-v24/README.md', body: 'readme' },
      ]),
    );
    expect(readFileSync(path.join(dest, 'README.md'), 'utf8')).toBe('readme');
    if (POSIX) expect(statSync(path.join(dest, 'node.exe')).mode & 0o777).toBe(0o700);
  });

  it('refuses a name that climbs out, a link, and more bytes than allowed', async () => {
    await unsafe(
      extractZip(
        await zipOf([{ name: 'top/aa/evil', body: 'x' }], { from: 'top/aa/evil', to: 'top/../evil' }),
      ),
    );
    await unsafe(extractZip(await zipOf([{ name: 'top/link', body: '/etc/passwd', mode: 0o120777 }])));
    await unsafe(extractZip(await zipOf([{ name: 'top/big', body: 'x'.repeat(4096) }]), 1024));
  });

  // WP 5.2 PR 2: a zip entry is a file or a folder; any other unix kind is refused before anything is written.
  it.each([
    ['a character device', 0o020644],
    ['a block device', 0o060644],
    ['a FIFO', 0o010644],
    ['a socket', 0o140644],
  ])('refuses %s, and writes nothing', async (_kind, mode) => {
    const dir = folders.make();
    const file = path.join(dir, 'runtime.zip');
    writeFileSync(
      file,
      await zipOf([
        { name: 'top/ok', body: 'fine' },
        { name: 'top/odd', body: '', mode },
      ]),
    );
    const dest = path.join(dir, 'out');
    const error = await extractArchive(file, dest, {
      archive: 'zip',
      strip: 1,
      unpackedMax: 1_000_000,
    }).catch((caught: unknown) => caught as InstallError);
    expect(error).toBeInstanceOf(InstallError);
    expect(error).toMatchObject({
      problem: 'unsafeArchive',
      message: expect.stringContaining('top/odd isn’t a file or a folder') as string,
    });
    expect(existsSync(path.join(dest, 'ok'))).toBe(false);
  });

  it('a file and a folder with no unix mode (a Windows zip) still unpack', async () => {
    // A Windows zip leaves the unix half of an entry's attributes zero.
    const dest = await extractZip(await zipOf([{ name: 'top/dir/file.txt', body: 'win', mode: 0 }]));
    expect(readFileSync(path.join(dest, 'dir', 'file.txt'), 'utf8')).toBe('win');
  });
});

// WP 5.2 PR 2: two names equal after case folding (NFC, then lower case) are one file on macOS and Windows, so an
// archive could replace one with the other as it unpacks. Drivers refuse them; runtimes may hold them on purpose.
describe('case collisions', () => {
  const options = (archive: 'zip' | 'tar.gz', refuseCaseCollisions?: boolean) => ({
    archive,
    strip: 0,
    unpackedMax: 1_000_000,
    ...(refuseCaseCollisions === undefined ? {} : { refuseCaseCollisions }),
  });

  it.each([
    ['bin/Driver', 'bin/driver'],
    ['A/x', 'a/y'],
    ['caf\u00e9/x', 'cafe\u0301/y'],
    // Review of #491 item 2: folded through upper case too, as file systems fold (ſ is S, ı is I, ς is Σ).
    ['bin/\u017ftate', 'bin/state'],
    ['bin/\u0131d', 'bin/id'],
    ['bin/\u03c3\u03c2', 'bin/\u03c3\u03c3'],
  ])('with refuseCaseCollisions, %s with %s is refused, and nothing is left', async (first, second) => {
    for (const archive of ['zip', 'tar.gz'] as const) {
      const dir = folders.make();
      const file = path.join(dir, `driver.${archive}`);
      const entries = [
        { name: first, body: 'one' },
        { name: second, body: 'two' },
      ];
      writeFileSync(file, archive === 'zip' ? await zipOf(entries) : tarGzOf(entries));
      const dest = path.join(dir, 'out');
      const error = await extractArchive(file, dest, options(archive, true)).catch(
        (caught: unknown) => caught,
      );
      expect(error, archive).toBeInstanceOf(InstallError);
      expect((error as InstallError).problem).toBe('unsafeArchive');
      expect(existsSync(dest) ? readdirSync(dest) : [], archive).toEqual([]);
    }
  });

  // Review of #491 item 2: `a:b` is an NTFS alternate stream of `a` on Windows; refused on every platform.
  it('refuses a colon in an entry name, for every archive and platform', async () => {
    for (const archive of ['zip', 'tar.gz'] as const) {
      const dir = folders.make();
      const file = path.join(dir, `driver.${archive}`);
      const entries = [{ name: 'bin/driver:stream', body: 'x' }];
      writeFileSync(file, archive === 'zip' ? await zipOf(entries) : tarGzOf(entries));
      const dest = path.join(dir, 'out');
      const error = await extractArchive(file, dest, options(archive)).catch((caught: unknown) => caught);
      expect((error as InstallError).problem, archive).toBe('unsafeArchive');
      expect(existsSync(dest) ? readdirSync(dest) : [], archive).toEqual([]);
    }
  });

  it.skipIf(!POSIX || process.platform === 'darwin')(
    'without it, a tar holding E/x and e/y unpacks as today (on a case-sensitive file system)',
    async () => {
      const dir = folders.make();
      const file = path.join(dir, 'runtime.tar.gz');
      writeFileSync(
        file,
        tarGzOf([
          { name: 'E/x', body: 'upper' },
          { name: 'e/y', body: 'lower' },
        ]),
      );
      const dest = path.join(dir, 'out');
      await extractArchive(file, dest, options('tar.gz'));
      expect(readFileSync(path.join(dest, 'E', 'x'), 'utf8')).toBe('upper');
      expect(readFileSync(path.join(dest, 'e', 'y'), 'utf8')).toBe('lower');
    },
  );
});
