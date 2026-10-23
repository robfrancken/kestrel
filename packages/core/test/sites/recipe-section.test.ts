import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { docrootInside, readSitesSection } from '#core/applets/sites/recipe/section';

// Local sites design §4.3 (WP 13.8): the project file's `sites` section as the core reads it. The file is committed, so
// an invalid section names its first problem and the site falls back to what detection and the user's own settings
// give; a docroot must stay inside the site folder after links are followed.

const file = (sites?: unknown) => ({
  version: 1 as const,
  environments: [],
  ...(sites === undefined ? {} : { sites }),
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('the sites section', () => {
  it('is absent without a project file or a sites key', () => {
    expect(readSitesSection(null)).toEqual({ state: 'absent', section: null, error: null });
    expect(readSitesSection(file())).toEqual({ state: 'absent', section: null, error: null });
  });

  it('reads a valid section, keeping keys this version doesn’t know', () => {
    const sites = { php: '^8.3', processes: { horizon: { run: ['{php}', 'artisan', 'horizon'] } }, later: 1 };
    expect(readSitesSection(file(sites))).toEqual({ state: 'ok', section: sites, error: null });
  });

  it('names the first problem of an invalid section by its path in the file', () => {
    const read = readSitesSection(file({ processes: { web: { run: ['-x'] } } }));
    expect(read).toMatchObject({ state: 'invalid', section: null });
    expect(read.error?.path).toBe('sites.processes.web.run');
    expect(read.error?.message).toMatch(/program/);
    expect(readSitesSection(file('nope')).error?.path).toBe('sites');
  });
});

describe('a recipe docroot', () => {
  it('stays inside the site folder after links are followed', async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-docroot-')));
    const outside = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-docroot-out-')));
    dirs.push(root, outside);
    mkdirSync(path.join(root, 'web', 'public'), { recursive: true });
    symlinkSync(outside, path.join(root, 'out'));
    expect(await docrootInside(root, 'web/public')).toBe(true);
    expect(await docrootInside(root, 'out')).toBe(false);
    expect(await docrootInside(root, '../x')).toBe(false);
    expect(await docrootInside(root, 'missing')).toBe(false);
  });
});
