import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// The security review of #834: on a root login, a lockfile is read only when no one but root can have planted a link
// on its way (monitor.sh's root_safe, the shared safe-read check's rule). monitor.sh's own function runs here in this
// machine's bash, with stand-ins for `id`, `stat` and the kernel's protected_hardlinks.

const LIBRARY = readFileSync(
  fileURLToPath(new URL('../../src/applets/monitor/remote/monitor.sh', import.meta.url)),
  'utf8',
);
const FILE = '/var/www/shop/current/composer.lock';
const FOLDERS = ['/var/www/shop/current', '/var/www/shop', '/var/www', '/var', '/'];

describe.runIf(process.platform !== 'win32')('a root login’s lockfile read', () => {
  let stubs = '';
  const key = (format: string, file: string) => `${format}|${file}`.replace(/[/ %|]/g, '_');
  const stub = (name: string, body: string) => {
    writeFileSync(path.join(stubs, name), `#!/bin/sh\n${body}\n`);
    chmodSync(path.join(stubs, name), 0o755);
  };

  /** Whether root_safe allows FILE, with each folder's `owner mode` and the file's links. */
  function safe(options: {
    uid?: string;
    hardlinks?: string;
    folders?: Record<string, string>;
    links?: string;
  }) {
    for (const folder of FOLDERS)
      writeFileSync(
        path.join(stubs, 'stat.d', key('%U %a %F', folder)),
        `${options.folders?.[folder] ?? 'root 755'} directory\n`,
      );
    writeFileSync(path.join(stubs, 'stat.d', key('%h %F', FILE)), `${options.links ?? '1'} regular file\n`);
    writeFileSync(path.join(stubs, 'hardlinks'), `${options.hardlinks ?? '1'}\n`);
    stub('id', `echo ${options.uid ?? '0'}`);
    const run = spawnSync('bash', ['-s', FILE], {
      input: `${LIBRARY}\nroot_safe "$1" && echo safe || echo unsafe\n`,
      env: { PATH: `${stubs}:/usr/bin:/bin`, STUBS: stubs },
      encoding: 'utf8',
    });
    return run.stdout.trim().split('\n').at(-1);
  }

  beforeEach(() => {
    stubs = mkdtempSync(path.join(tmpdir(), 'suite-root-safe-'));
    mkdirSync(path.join(stubs, 'stat.d'));
    // stat -c <format> -- <path>: the answer written for that format and path, or a failure.
    stub('stat', `cat "$STUBS/stat.d/$(printf '%s|%s' "$2" "$4" | tr '/ %|' '____')" 2>/dev/null || exit 1`);
    stub(
      'head',
      'for a in "$@"; do last=$a; done\n' +
        'if [ "$last" = /proc/sys/fs/protected_hardlinks ]; then cat "$STUBS/hardlinks"; else exec /usr/bin/head "$@"; fi',
    );
  });
  afterEach(() => rmSync(stubs, { recursive: true, force: true }));

  it('reads a file whose every folder is root’s alone, with one link, the kernel protecting hard links', () => {
    expect(safe({})).toBe('safe');
  });

  it('never reads one an app’s user could have linked elsewhere', () => {
    expect(safe({ folders: { '/var/www/shop': 'deploy 755' } })).toBe('unsafe');
    expect(safe({ folders: { '/var/www': 'root 775' } })).toBe('unsafe');
    expect(safe({ folders: { '/var/www/shop/current': 'root 2777' } })).toBe('unsafe');
    expect(safe({ links: '2' })).toBe('unsafe');
    expect(safe({ hardlinks: '0' })).toBe('unsafe');
  });

  it('leaves any other login to read as itself', () => {
    expect(safe({ uid: '1000', folders: { '/var/www/shop': 'deploy 755' } })).toBe('safe');
  });
});
