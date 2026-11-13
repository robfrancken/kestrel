import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { draft, saveConnection } from '../seed/connections';
import { stubFileDialogs, userFolder } from './helpers';

// WP 5.20 PR 9 (plan §3.9, acceptance 1 and 4) against the real core: Settings → Sync turns sync on to a folder chosen
// in main's directory dialog (stubbed, grant `sync`), a saved connection's file appears there without its password,
// and a version another computer wrote that moves the connection to another host waits in the review list until it
// is applied. Two real computers, cloud drives, a git host and a weak keyring are manual checks (manual-checks.yaml).

const CANARY = `sync-canary-${Date.now()}`;

async function openSync(page: Page) {
  const { settings } = pagesFor(page);
  await settings.open();
  return settings.section('sync');
}

/** The sync folder's files, by path relative to it. */
function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name);
      if (entry.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = readFileSync(full, 'utf8');
    }
  };
  walk(dir);
  return out;
}

test(
  'turning sync on to a folder writes a saved connection there without its password, and a host change waits for Apply',
  { tag: ['@SYNC-1', '@SYNC-2', '@SYNC-3', '@SYNC-4', '@SYNC-5', '@SYNC-7', '@SYNC-9'] },
  async ({ app, page, core }) => {
    const folder = path.join(userFolder(), 'Sync');
    mkdirSync(folder);
    const saved = await saveConnection(
      core,
      draft('postgres', {
        name: 'synced-shop',
        host: 'db.example.com',
        port: 5432,
        user: 'shop',
        database: 'shop',
        secrets: { dbPassword: CANARY },
        secretPolicy: { dbPassword: 'store' },
      }),
    );
    await reloadApp(page);

    // Off: no file anywhere, and the choices.
    const section = await openSync(page);
    await expect(section.getByTestId('sync.state')).toHaveText('Off');
    await stubFileDialogs(app, { directory: folder });
    await page.getByTestId('sync.chooseFolder').click();
    await expect(page.getByTestId('sync.target.path')).toHaveText(folder);
    await expect(page.getByTestId('sync.target.sentence')).toContainText(
      'only reads and writes files in this folder',
    );
    await expect(page.getByTestId('sync.state')).toHaveText('Up to date', { timeout: 30_000 });
    // The status bar item isn't checked here: the status bar shows only under an open connection, and Settings is a
    // page that covers it (UI-1, UI-2). The browser spec (packages/app/test/browser/sync-settings.spec.ts) checks it.

    // The connection's file, named by its id, beside the manifest; the password is in no file.
    const file = `connections/${saved.id}.json`;
    await expect.poll(() => Object.keys(files(folder)).sort(), { timeout: 30_000 }).toContain(file);
    expect(existsSync(path.join(folder, 'manifest.json'))).toBe(true);
    const envelope = JSON.parse(files(folder)[file]!) as {
      data: { name: string; host: string };
      modifiedAt: string;
      by: { machine: string; label: string };
    };
    expect(envelope.data).toMatchObject({ name: 'synced-shop', host: 'db.example.com' });
    expect(JSON.stringify(files(folder))).not.toContain(CANARY);

    // Another computer moves the connection to another host: it waits, with its reason, until Apply.
    writeFileSync(
      path.join(folder, file),
      JSON.stringify({
        ...envelope,
        modifiedAt: new Date(Date.now() + 1000).toISOString(),
        by: { machine: '0191f0a0-0000-7000-8000-0000000000aa', label: 'Other computer' },
        data: { ...envelope.data, host: 'db2.example.com' },
      }),
    );
    await page.getByTestId('sync.now').click();
    const row = page.locator('[data-testid^="sync.item."][data-testid$=".row"]');
    await expect(row).toHaveCount(1, { timeout: 30_000 });
    await expect(row).toContainText('Sends a saved password to a new address');
    await expect(row).toContainText('db2.example.com');
    expect((await core.connections.get({ id: saved.id })).host).toBe('db.example.com');
    await page.locator('[data-testid^="sync.item."][data-testid$=".apply"]').click();
    await expect(row).toHaveCount(0);
    await expect
      .poll(async () => (await core.connections.get({ id: saved.id })).host)
      .toBe('db2.example.com');

    // Turning it off leaves the files.
    const before = files(folder);
    await page.getByTestId('sync.turnOff').click();
    await page.getByTestId('shell.dialog.confirm').click();
    await expect(page.getByTestId('sync.state')).toHaveText('Off');
    expect(Object.keys(files(folder))).toEqual(Object.keys(before));
  },
);
