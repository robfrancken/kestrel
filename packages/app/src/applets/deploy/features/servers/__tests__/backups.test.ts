import { brand } from '@suite/brand';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  choose,
  click,
  mountServers,
  openServer,
  SAVED_SERVER_IDS,
  showTab,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// WP 15.25 (deploy Phase 4 plan §3.4, PR 8; DEPLOY-41): the Server page's Backups tab against the mock's `deploy`
// scenario, where shop-staging has a nightly MySQL backup of `shop` keeping seven, with three dumps. The listing is
// text; the form refuses each bad value on its field before anything reaches the core; Review changes, Apply (the
// rung's dialog), Run now and Remove (the install's undo, which keeps the dumps) all go through the change-set sheet.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STAGING = SAVED_SERVER_IDS.shopStaging;
const PROD = SAVED_SERVER_IDS.shopProd;

/** The requests deploy.changes.plan was sent, in order. */
const requests = (sent: unknown[]): unknown[] =>
  sent.map((params) => (params as { request: unknown }).request);

async function backups(serverId = STAGING): Promise<TestApp> {
  const mounted = await mountServers();
  await openServer(mounted, serverId);
  await waitFor('deploy.server.overview.os');
  await showTab('backups');
  return mounted;
}

/** Applies the change set on screen at its rung, and waits for its job to succeed. */
async function applyAndWait(): Promise<void> {
  await click('deploy.changes.apply');
  await click('projects.confirm.run');
  await waitFor('deploy.job');
  await until(() => textOf('deploy.job.state') === 'Succeeded', 20_000);
}

/** Fills the form's text fields. */
async function fill(values: Record<string, string>): Promise<void> {
  for (const [field, value] of Object.entries(values))
    await type(`deploy.server.backups.form.${field}`, value);
}

describe('the listing', () => {
  it('shows each backup’s settings, its runs and its dumps as text', async () => {
    app = await backups();
    await waitFor('deploy.server.backups.shop');
    expect(textOf('deploy.server.backups.shop.title')).toBe('shop');
    const settings = textOf('deploy.server.backups.shop.settings');
    for (const part of ['MySQL', 'shop', 'Daily at 03:15', 'Keeps 7 dumps']) expect(settings).toContain(part);
    expect(textOf('deploy.server.backups.shop.next')).toMatch(/^Next run/);
    expect(textOf('deploy.server.backups.shop.last')).toContain('Succeeded');
    expect(textOf('deploy.server.backups.shop.heartbeat')).toContain('shop');
    const dumps = document.querySelectorAll('[data-testid^="deploy.server.backups.shop.dump."]');
    expect(dumps).toHaveLength(3);
    expect(textOf('deploy.server.backups.shop.dump.0')).toMatch(/^shop-\d{8}-\d{6}\.sql\.gz/);
    expect(textOf('deploy.server.backups.shop.dump.0')).toContain('MB');
  });

  it('without passwordless sudo, says what to add and reads nothing', async () => {
    const mounted = await mountServers();
    app = mounted;
    const listed = watchParams(mounted, 'deploy.backups.list');
    await openServer(mounted, PROD);
    await waitFor('deploy.server.overview.privilege');
    await showTab('backups');
    await waitFor('deploy.server.backups.sudoRequired');
    expect(byTestId('deploy.server.backups.add')).toBeNull();
    expect(listed).toEqual([]);
  });
});

describe('the form', () => {
  it('refuses each bad value on its field, and plans nothing until every one is right', async () => {
    app = await backups();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.backups.add');
    await waitFor('deploy.server.backups.form');
    // Untouched fields say nothing yet.
    expect(byTestId('deploy.server.backups.form.slug.error')).toBeNull();
    await fill({ slug: 'Nightly', time: '25:00', keep: '91' });
    for (const field of ['slug', 'time', 'keep']) {
      expect(byTestId(`deploy.server.backups.form.${field}.error`)).not.toBeNull();
      expect(byTestId(`deploy.server.backups.form.${field}`)?.getAttribute('aria-invalid')).toBe('true');
    }
    expect(textOf('deploy.server.backups.form.keep.error')).toBe('Keep from 1 to 90 dumps.');
    // Review marks the fields not yet typed in, and plans nothing.
    await click('deploy.server.backups.form.review');
    expect(textOf('deploy.server.backups.form.database.error')).toBe(
      'Use letters, digits and _, at most 64.',
    );
    expect(planned).toEqual([]);
    // A name the Server already has is refused too: Edit changes that one.
    await fill({ slug: 'shop' });
    expect(textOf('deploy.server.backups.form.slug.error')).toContain('Edit');
    await fill({ slug: 'nightly', database: 'shop', time: '04:30', keep: '14' });
    for (const field of ['slug', 'database', 'time', 'keep'])
      expect(byTestId(`deploy.server.backups.form.${field}.error`)).toBeNull();
    await click('deploy.server.backups.form.cancel');
    expect(byTestId('deploy.server.backups.form')).toBeNull();
    expect(planned).toEqual([]);
  });

  it('hides the time for hourly and daily, and plans the engine and schedule chosen', async () => {
    app = await backups();
    const planned = watchParams(app, 'deploy.changes.plan');
    const toasts = watchToasts(app);
    await click('deploy.server.backups.add');
    await choose('deploy.server.backups.form.schedule', 'hourly');
    expect(byTestId('deploy.server.backups.form.time')).toBeNull();
    await fill({ slug: 'hourly', database: 'shop' });
    await click('deploy.server.backups.form.review');
    await waitFor('deploy.changes');
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    // shop-staging runs MySQL only, so the core refuses PostgreSQL in its own words: an engine installed but stopped
    // says to start it, which no general wording could (review of #410).
    await choose('deploy.server.backups.form.schedule', 'daily');
    await choose('deploy.server.backups.form.engine', 'postgresql');
    await click('deploy.server.backups.form.review');
    await until(() => toasts.length > 0);
    expect(toasts[0]?.reason).toBe('PostgreSQL isn’t installed on this server');
    const install = { area: 'backup', action: 'install', slug: 'hourly', database: 'shop', keep: 7 };
    expect(requests(planned)).toEqual([
      { ...install, engine: 'mysql', schedule: 'hourly' },
      { ...install, engine: 'postgresql', schedule: 'daily' },
    ]);
  });

  it('a refusal from the core is worded from the locale', async () => {
    app = await backups();
    const toasts = watchToasts(app);
    await click('deploy.server.backups.add');
    await fill({ slug: 'gone', database: 'missing' });
    await click('deploy.server.backups.form.review');
    await until(() => toasts.length > 0);
    expect(toasts[0]?.reason).toBe('That database doesn’t exist on the server.');
    expect(byTestId('deploy.changes')).toBeNull();
    // The form keeps its values, to fix.
    expect((byTestId('deploy.server.backups.form.database') as HTMLInputElement).value).toBe('missing');
  });
});

describe('through the change set', () => {
  it('plans a new backup, applies it at its rung, and lists it once the job ends', async () => {
    app = await backups();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.backups.add');
    await fill({ slug: 'nightly', database: 'shop', time: '04:30', keep: '14' });
    await click('deploy.server.backups.form.review');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([
      {
        area: 'backup',
        action: 'install',
        slug: 'nightly',
        engine: 'mysql',
        database: 'shop',
        schedule: 'daily at 04:30',
        keep: 14,
      },
    ]);
    expect(textOf('deploy.changes.request')).toBe('Backup · install · nightly');
    await applyAndWait();
    await showTab('backups');
    await waitFor('deploy.server.backups.nightly');
    expect(textOf('deploy.server.backups.nightly.settings')).toContain('Daily at 04:30');
    expect(textOf('deploy.server.backups.nightly.noDumps')).toBe('No dumps yet.');
  });

  it('Edit plans the same backup with new values; its name stays', async () => {
    app = await backups();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.backups.shop.edit');
    await waitFor('deploy.server.backups.form');
    const slug = byTestId('deploy.server.backups.form.slug') as HTMLInputElement;
    expect(slug.value).toBe('shop');
    expect(slug.disabled).toBe(true);
    expect((byTestId('deploy.server.backups.form.time') as HTMLInputElement).value).toBe('03:15');
    await fill({ keep: '30' });
    await click('deploy.server.backups.form.review');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([
      {
        area: 'backup',
        action: 'install',
        slug: 'shop',
        engine: 'mysql',
        database: 'shop',
        schedule: 'daily at 03:15',
        keep: 30,
      },
    ]);
  });

  it('Run now is a change set too, and its dump is listed once the job ends', async () => {
    app = await backups();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.backups.shop.start');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([{ area: 'backup', action: 'start', slug: 'shop' }]);
    await applyAndWait();
    await showTab('backups');
    await until(
      () => document.querySelectorAll('[data-testid^="deploy.server.backups.shop.dump."]').length === 4,
    );
  });

  it('Remove undoes the install and keeps the dumps; Remove with dumps plans the purge at the destructive rung', async () => {
    app = await backups();
    const planned = watchParams(app, 'deploy.changes.plan');
    // The purge looks as dangerous as it is (review of #410); Remove alone doesn't.
    expect(byTestId('deploy.server.backups.shop.purge')?.className).toContain('text-danger');
    expect(byTestId('deploy.server.backups.shop.remove')?.className).not.toContain('text-danger');
    await click('deploy.server.backups.shop.purge');
    await waitFor('deploy.changes');
    const purgeRung = textOf('deploy.changes.rung');
    expect(purgeRung).toBe('Changes here: type to confirm (default)');
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    await click('deploy.server.backups.shop.remove');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([
      { area: 'backup', action: 'remove', slug: 'shop', purge: true },
      { area: 'backup', action: 'remove', slug: 'shop', purge: false },
    ]);
    expect(textOf('deploy.changes.warning.dataStays')).toContain('dumps');
    expect(textOf('deploy.changes.rung')).not.toBe(purgeRung);
    await applyAndWait();
    await showTab('backups');
    await waitFor('deploy.server.backups.empty');
    expect(byTestId('deploy.server.backups.shop')).toBeNull();
  });

  it('after a plain Remove, offers Delete the dumps at the destructive rung until they are gone', async () => {
    app = await backups();
    const planned = watchParams(app, 'deploy.changes.plan');
    await waitFor('deploy.server.backups.shop');
    expect(byTestId('deploy.server.backups.keptDumps')).toBeNull();
    await click('deploy.server.backups.shop.remove');
    await waitFor('deploy.changes');
    await applyAndWait();
    await showTab('backups');
    await waitFor('deploy.server.backups.keptDumps.shop');
    expect(textOf('deploy.server.backups.keptDumps.shop')).toContain(
      `/var/backups/${brand.executableName}/shop`,
    );
    expect(byTestId('deploy.server.backups.keptDumps.shop.purge')?.className).toContain('text-danger');
    await click('deploy.server.backups.keptDumps.shop.purge');
    await waitFor('deploy.changes');
    expect(requests(planned).at(-1)).toEqual({ area: 'backup', action: 'remove', slug: 'shop', purge: true });
    expect(textOf('deploy.changes.rung')).toBe('Changes here: type to confirm (default)');
    await click('deploy.changes.apply');
    await type('projects.confirm.typed', 'shop-staging');
    await click('projects.confirm.run');
    await waitFor('deploy.job');
    await until(() => textOf('deploy.job.state') === 'Succeeded', 20_000);
    await showTab('backups');
    await waitFor('deploy.server.backups.empty');
    await until(() => byTestId('deploy.server.backups.keptDumps') === null);
  });
});

describe('restores and downloads (WP 15.28)', () => {
  it('restores the newest dump into the app the Server serves, reviewed with what it loses', async () => {
    app = await backups();
    await waitFor('deploy.server.backups.shop.dumps');
    const sent = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.backups.shop.restore.dump.0');
    expect(textOf('deploy.server.backups.restore.intro')).toContain('dumped as it is now first');
    // staging is the one environment shop-staging serves: it is chosen already, and no newer dump asks for a tick.
    expect(byTestId('deploy.server.backups.restore.older')).toBeNull();
    await click('deploy.server.backups.restore.review');
    await waitFor('deploy.changes.warning.restoreLosesChanges');
    expect(requests(sent)).toEqual([
      expect.objectContaining({
        area: 'backup',
        action: 'restore',
        slug: 'shop',
        environmentKey: 'staging',
        beforeRestore: false,
        olderAnyway: false,
      }),
    ]);
    expect(textOf('deploy.changes.warning.restoreAppDown')).toContain('maintenance page');
  });

  it('restores an older dump only once the user ticks that they mean it', async () => {
    app = await backups();
    await waitFor('deploy.server.backups.shop.dumps');
    const sent = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.backups.shop.restore.dump.2');
    expect(textOf('deploy.server.backups.restore.older')).toContain('A newer dump is on the server');
    expect(byTestId('deploy.server.backups.restore.review')?.getAttribute('aria-disabled')).toBe('true');
    await click('deploy.server.backups.restore.olderAnyway');
    await click('deploy.server.backups.restore.review');
    await waitFor('deploy.changes.warning.restoreOlderDump');
    expect(requests(sent)).toEqual([expect.objectContaining({ action: 'restore', olderAnyway: true })]);
  });

  it('downloads a dump to the file the user picks, and says what it saved', async () => {
    app = await backups();
    await waitFor('deploy.server.backups.shop.dumps');
    const toasts = watchToasts(app);
    const saveFile = vi.spyOn(app.shell.platform, 'saveFile').mockResolvedValue('/tmp/shop.sql.gz');
    const sent = watchParams(app, 'deploy.backups.download');
    await click('deploy.server.backups.shop.download.dump.0');
    await until(() => toasts.length > 0);
    const [options] = saveFile.mock.calls[0] ?? [];
    expect(options?.defaultPath).toMatch(/^shop-.*\.sql\.gz$/);
    expect(options?.grant).toBe(true);
    expect(sent).toEqual([
      expect.objectContaining({ slug: 'shop', beforeRestore: false, path: '/tmp/shop.sql.gz' }),
    ]);
    // The whole toast, so a failure shows its reason.
    expect(toasts).toEqual([{ kind: 'success', title: toasts[0]?.title ?? '' }]);
    expect(toasts[0]?.title).toMatch(/^Saved shop-/);
  });

  it('copies nothing when the user cancels the dialog', async () => {
    app = await backups();
    await waitFor('deploy.server.backups.shop.dumps');
    vi.spyOn(app.shell.platform, 'saveFile').mockResolvedValue(null);
    const sent = watchParams(app, 'deploy.backups.download');
    await click('deploy.server.backups.shop.download.dump.0');
    expect(sent).toEqual([]);
  });
});
