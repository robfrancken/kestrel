import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { siteContext, type ContextDeps } from '#core/applets/sites/view';
import type { SiteRecord } from '#core/store/types';

// Hunt 7 S9: the PHP list names each program once, under the first path that leads to it (Homebrew's bin link, not
// the current keg). A site whose setting names the other path keeps that PHP. No PHP runs: the list is given.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function folders() {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-php-setting-')));
  dirs.push(base);
  const cellar = path.join(base, 'Cellar', 'php', '8.5.11_1', 'bin');
  mkdirSync(cellar, { recursive: true });
  writeFileSync(path.join(cellar, 'php'), '');
  for (const link of ['bin', path.join('opt', 'php@8.5', 'bin')]) {
    mkdirSync(path.join(base, link), { recursive: true });
    symlinkSync(path.join(cellar, 'php'), path.join(base, link, 'php'));
  }
  const site = path.join(base, 'site');
  mkdirSync(site);
  writeFileSync(path.join(site, 'index.php'), '<?php echo "ok";');
  return { base, site };
}

const record = (rootPath: string, phpSetting: string): SiteRecord => ({
  id: 's1',
  name: 'site',
  slug: 'site',
  rootPath,
  projectId: null,
  environmentKey: null,
  phpSetting,
  processes: {},
  branch: null,
  createdAt: '2026-11-20T10:00:00.000Z',
  updatedAt: '2026-11-20T10:00:00.000Z',
});

describe("a site's PHP setting", () => {
  it('names a listed PHP by another path to the same program, and nothing else', async () => {
    const { base, site } = folders();
    const listed = { binary: path.join(base, 'bin', 'php'), version: '8.5.11', source: 'homebrew' } as const;
    const deps: ContextDeps = {
      runtimes: () => Promise.resolve({ php: [{ ...listed, wrapper: null, usable: true }], node: [] }),
      picked: () => Promise.resolve(null),
      recipe: () =>
        Promise.resolve({
          read: { state: 'noProject', section: null, error: null },
          key: { name: 'site', program: site, branch: false },
        }),
      approval: () => 'approved',
      platform: process.platform,
    };

    const keg = await siteContext(record(site, path.join(base, 'opt', 'php@8.5', 'bin', 'php')), deps);
    expect(keg.php).toMatchObject({ runtime: { binary: listed.binary, version: '8.5.11' }, problem: null });

    const other = await siteContext(record(site, path.join(base, 'opt', 'php@8.3', 'bin', 'php')), deps);
    expect(other.php).toMatchObject({ runtime: null, problem: 'phpNotFound' });
  });
});
