import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { KEY_GENERATE, prepareEnv } from '#core/applets/sites/tasks';

// prepareEnv (sites Phase 3 plan §3.6, Q15): `.env` from `.env.example` exactly as copyEnvExample makes it (exclusive,
// no-follow, user-only), then `php artisan key:generate`, but only on the `.env` this call created. An existing
// `.env` is never touched, and nothing runs.

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function site(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'suite-env-'));
  folders.push(root);
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
  return root;
}

describe('prepareEnv', () => {
  it('copies .env.example and runs key:generate once, on the .env it created', async () => {
    const root = site({ '.env.example': 'APP_NAME=Shop\nAPP_KEY=\n' });
    let runs = 0;

    expect(await prepareEnv(root, () => Promise.resolve(void (runs += 1)))).toBe('created');

    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('APP_NAME=Shop\nAPP_KEY=\n');
    if (process.platform !== 'win32') expect(statSync(path.join(root, '.env')).mode & 0o777).toBe(0o600);
    expect(runs).toBe(1);
  });

  it('with a .env already there, copies nothing and runs nothing', async () => {
    const root = site({ '.env.example': 'APP_KEY=\n', '.env': 'APP_KEY=base64:mine\n' });
    let runs = 0;

    expect(await prepareEnv(root, () => Promise.resolve(void (runs += 1)))).toBe('exists');

    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('APP_KEY=base64:mine\n');
    expect(runs).toBe(0);
  });

  it('refuses a folder with no .env.example, running nothing', async () => {
    let runs = 0;

    await expect(prepareEnv(site({}), () => Promise.resolve(void (runs += 1)))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(runs).toBe(0);
  });

  it('runs artisan key:generate with --force and no prompt, as the site’s PHP', () => {
    expect(KEY_GENERATE).toEqual(['{php}', 'artisan', 'key:generate', '--force', '--no-interaction']);
  });
});
