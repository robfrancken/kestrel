import { spawn } from 'node:child_process';

import { expect, test } from '@playwright/test';

import { appEnv } from './app-env';
import { freshDataDir, launch, mainEntry, removeDataDir } from './launch';
import { expectCoreReachable } from './renderer-checks';

// CONN-10: `<cli> <url>` while the app runs starts a second instance, which hands its argv to the running app and
// quits. The URL opens a prefilled connection form; nothing connects until the user confirms.

test('a connection URL from the command line opens the prefilled connection form in the running app', async () => {
  test.setTimeout(180_000);
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await expectCoreReachable(page);
    await expect(page.getByTestId('shell.home')).toBeVisible();
    const { default: electronBinary } = (await import('electron')) as unknown as { default: string };
    const exitCode = await new Promise<number | null>((resolve) => {
      const second = spawn(electronBinary, [mainEntry, 'postgres://me@db.example.com:5433/sales'], {
        env: appEnv(dataDir),
        stdio: 'ignore',
      });
      second.on('exit', (code) => resolve(code));
    });
    expect(exitCode).toBe(0);
    await expect(page.getByTestId('connections.form')).toBeVisible();
    await expect(page.getByTestId('connections.form.field.host')).toHaveValue('db.example.com');
    // The port folds under "More" (UI-4a), which a URL's other port opens by itself (#962, hunt 5 design call 10):
    // open it only while it is shut, as the e2e page object does.
    const more = page.getByTestId('connections.form.more.toggle');
    if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByTestId('connections.form.field.port')).toHaveValue('5433');
    await expect(page.getByTestId('connections.form.field.database')).toHaveValue('sales');
    await expect(page.getByTestId('connections.form.field.user')).toHaveValue('me');
    expect(app.windows()).toHaveLength(1);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
