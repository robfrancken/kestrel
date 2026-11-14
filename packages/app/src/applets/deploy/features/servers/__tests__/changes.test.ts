import { brand } from '@suite/brand';
import { SERVER_CHANGE_WARNINGS } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import catalog from '../locales/en.json';
import { useChangesStore } from '../stores/changes';
import {
  byTestId,
  click,
  mountServers,
  openServer,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 15.15a (deploy Phase 2 plan §3.1, §3.2, PR 14; DEPLOY-22): Review changes against the mock. The sheet shows the
// change set exactly: each file with its owner, mode, drift and diff, each command as the argv it runs, the packages
// and their sources, the warnings, the hosts the Server will reach and the rung. Apply sends the hash the user saw and
// opens the job, whose steps stream; Discard and closing the sheet drop the change set; a change set the core no
// longer holds swaps Apply for Review again.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STAGING = SAVED_SERVER_IDS.shopStaging;
const NGINX = `/etc/nginx/sites-available/${brand.executableName}-var-www-shop-staging.conf`;
const SITE = {
  area: 'site',
  projectId: PROJECT_IDS.shop,
  environmentKey: 'staging',
  action: 'apply',
} as const;

async function review(request: Parameters<ReturnType<typeof useChangesStore>['review']>[1]): Promise<void> {
  await useChangesStore().review(STAGING, request);
  await waitFor('deploy.changes');
}

describe('the change set', () => {
  it('has words for every warning a change set can carry', () => {
    expect(Object.keys(catalog.deploy.changes.warning).sort()).toEqual([...SERVER_CHANGE_WARNINGS].sort());
  });

  it('warns when the backup folder’s disk is short of twice the last dump (§3.4, 2.38.0)', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await review({
      area: 'backup',
      action: 'install',
      slug: 'huge',
      engine: 'mysql',
      database: 'huge',
      schedule: 'daily',
      keep: 7,
    });
    expect(textOf('deploy.changes.warning.backupDiskLow')).toContain('twice the last dump');
  });

  it('shows each file with its drift and diff, each command as it runs, and the warnings', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await review(SITE);
    expect(textOf('deploy.changes.title')).toBe('Review changes to shop-staging');
    expect(textOf('deploy.changes.request')).toContain('Site · apply');
    expect(textOf('deploy.changes.request')).toContain('staging');
    expect(textOf('deploy.changes.warning.handEditedOverwritten')).toContain('edited on the server');
    expect(textOf('deploy.changes.warning.appUserSudo')).toContain('can run commands as root');

    const nginx = textOf('deploy.changes.operation.0');
    expect(nginx).toContain(NGINX);
    expect(nginx).toContain('root:root 0644');
    expect(nginx).toContain('Edited on the server');
    expect(byTestId('deploy.changes.diff')).toBeNull();
    await click('deploy.changes.operation.0');
    expect(textOf('deploy.changes.diff')).toContain('-    add_header X-Debug 1;');
    expect(byTestId('deploy.changes.operation.0')?.getAttribute('aria-expanded')).toBe('true');

    const commands = [...document.querySelectorAll('[data-testid^="deploy.changes.operation."]')].map(
      (op) => op.textContent ?? '',
    );
    expect(commands.some((text) => text.includes('sudo -n -- nginx -t') && text.includes('Validate'))).toBe(
      true,
    );
    expect(commands.some((text) => text.includes('sudo -n -- systemctl reload nginx'))).toBe(true);
  });

  it('lists packages with their sources and the hosts the Server will reach', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await review({ area: 'php', version: '8.4', action: 'install' });
    expect(textOf('deploy.changes.operation.0')).toContain('php8.4-fpm');
    expect(textOf('deploy.changes.operation.0')).toContain('ppa:ondrej/php');
    expect(textOf('deploy.changes.reaches')).toContain('ppa.launchpadcontent.net');
    expect(textOf('deploy.changes.warning.packagesStay')).toContain('never uninstalls');
  });

  it('names the rung the change set walks, and where it comes from', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await review(SITE);
    expect(textOf('deploy.changes.rung')).toBe('Changes here: confirm (default)');
  });
});

describe('applying it', () => {
  it('sends the hash the user saw, then opens the job, whose steps stream to the end', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await review(SITE);
    const shown = useChangesStore().changeSet;
    const applied = watchParams(app, 'deploy.changes.apply');
    await click('deploy.changes.apply');
    await click('projects.confirm.run');
    await waitFor('deploy.job');
    expect(applied).toEqual([{ changeSetId: shown?.changeSetId, hash: shown?.hash }]);
    expect(byTestId('deploy.changes')).toBeNull();
    expect(byTestId('deploy.server.tabs.activity')?.getAttribute('data-state')).toBe('active');
    await until(() => textOf('deploy.job.state') === 'Succeeded', 20_000);
    for (const step of ['lock', 'verify', 'files', 'validate', 'commands', 'reload', 'unlock'])
      expect(byTestId(`deploy.job.step.${step}`)?.getAttribute('data-state')).toBe('ok');
    expect(textOf('deploy.job.log')).toContain(`Wrote ${NGINX}`);
    // What the job changed stays readable from it.
    expect(textOf('deploy.job.operation.0')).toContain(NGINX);
  });

  it('Discard drops the change set on the core and closes the sheet', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await review(SITE);
    const changeSetId = useChangesStore().changeSet?.changeSetId;
    const discarded = watchParams(app, 'deploy.changes.discard');
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    expect(discarded).toEqual([{ changeSetId }]);
    expect(useChangesStore().changeSet).toBeNull();
  });

  it('a change set the core no longer holds swaps Apply for Review again, which plans afresh', async () => {
    app = await mountServers();
    await openServer(app, STAGING);
    await review(SITE);
    const first = useChangesStore().changeSet;
    await app.mock.createClient().deploy.changes.discard({ changeSetId: first?.changeSetId ?? '' });
    await click('deploy.changes.apply');
    await waitFor('deploy.changes.stale');
    expect(byTestId('deploy.changes.apply')).toBeNull();
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.changes.again');
    await until(() => byTestId('deploy.changes.apply') !== null);
    expect(planned).toEqual([{ serverId: STAGING, request: SITE }]);
    expect(useChangesStore().changeSet?.changeSetId).not.toBe(first?.changeSetId);
  });
});
