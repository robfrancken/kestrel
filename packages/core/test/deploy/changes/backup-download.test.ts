import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

import { brand } from '@suite/brand';
import { suiteError } from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import { DUMP_MISSING_EXIT, dumpReadScript } from '#core/applets/deploy/changes/areas/backup-read';
import { shellQuote } from '#core/util/shell-quote';
import { writeChosenStream } from '#core/util/chosen-file';

// deploy.backups.download (WP 15.28, 2.67.0): root reads one of a backup's dumps by its checked name, and the core
// streams it into the file the user picked, which takes its name only once the read ended well: a read that fails
// leaves nothing behind, and an existing file as it was.

const root = mkdtempSync(path.join(tmpdir(), 'suite-download-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const DUMP = 'shop-20261114-031500.sql.gz';
const ok = () => Promise.resolve();

describe('writing a chosen file from a stream', () => {
  it('writes every chunk, and answers the bytes written', async () => {
    const file = path.join(root, 'a.sql.gz');
    const bytes = await writeChosenStream(file, Readable.from([Buffer.from('ab'), Buffer.from('cde')]), {
      extensions: ['.gz'],
      what: 'the dump',
      ended: ok,
    });
    expect(bytes).toBe(5);
    expect(readFileSync(file, 'utf8')).toBe('abcde');
  });

  it('leaves nothing, and an existing file as it was, when the read behind it fails', async () => {
    const folder = path.join(root, 'failed');
    mkdirSync(folder);
    const file = path.join(folder, 'b.sql.gz');
    writeFileSync(file, 'yesterday');
    await expect(
      writeChosenStream(file, Readable.from([Buffer.from('half')]), {
        extensions: ['.gz'],
        what: 'the dump',
        ended: () => Promise.reject(suiteError('TOOL_FAILED', 'Could not read the dump on web-1.')),
      }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(readdirSync(folder)).toEqual(['b.sql.gz']);
    expect(readFileSync(file, 'utf8')).toBe('yesterday');
  });

  it('refuses another extension, a relative path and a folder that isn’t there, before reading a byte', async () => {
    let read = false;
    const source = Readable.from(
      (function* () {
        read = true;
        yield Buffer.from('x');
      })(),
    );
    for (const file of [path.join(root, 'c.sql'), 'c.sql.gz', path.join(root, 'missing', 'c.sql.gz')]) {
      const refused = await writeChosenStream(file, source, {
        extensions: ['.gz'],
        what: 'the dump',
        ended: ok,
      }).catch((error: unknown) => error as { code?: string });
      expect(['INVALID_INPUT', 'IO_ERROR'], file).toContain((refused as { code?: string }).code);
    }
    expect(read).toBe(false);
  });
});

describe('root’s read of a dump', () => {
  /** The script, run with this test's folder standing in for the Server's backups folder. */
  function run(slug: string, dump: string, beforeRestore: boolean, folder: string) {
    const backups = `/var/backups/${brand.executableName}`;
    const script = dumpReadScript('root', slug, dump, beforeRestore).replace(
      shellQuote(`${backups}/${slug}/${beforeRestore ? 'before-restore/' : ''}${dump}`),
      shellQuote(path.join(folder, dump)),
    );
    return spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  }

  it('reads the dump as it is, by its checked name, and says when it isn’t a plain file there', () => {
    const folder = path.join(root, 'nightly');
    mkdirSync(folder);
    writeFileSync(path.join(folder, DUMP), 'gzip bytes');
    expect(run('nightly', DUMP, false, folder)).toMatchObject({ status: 0, stdout: 'gzip bytes' });
    const linked = 'shop-20261114-041500.sql.gz';
    symlinkSync(path.join(folder, DUMP), path.join(folder, linked));
    expect(run('nightly', linked, false, folder).status).toBe(DUMP_MISSING_EXIT);
    expect(run('nightly', 'shop-20261114-051500.sql.gz', false, folder).status).toBe(DUMP_MISSING_EXIT);
  });

  it('reads a dump a restore took first from its own folder, and nothing it can’t name', () => {
    expect(dumpReadScript('sudo', 'nightly', DUMP, true)).toContain(
      `f='/var/backups/${brand.executableName}/nightly/before-restore/${DUMP}'`,
    );
    expect(dumpReadScript('sudo', 'nightly', DUMP, false)).toContain('r() { sudo -n -- "$@" </dev/null; }');
    for (const [slug, dump] of [
      ['../etc', DUMP],
      ['nightly', '../../shadow'],
      ['nightly', 'shop.sql.gz'],
    ])
      expect(() => dumpReadScript('root', slug!, dump!, false), `${slug} ${dump}`).toThrow();
  });
});
