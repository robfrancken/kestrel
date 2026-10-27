import type { Site, Snapshot } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { databaseModes, stepLabel } from '../composables/branch';
import { branchTarget, ofDatabase } from '../stores/snapshots';
import {
  byTestId,
  click,
  mountSites,
  showSites,
  showTab,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 13.19d (capture and snapshot design §10.1, §16.5 items 2 and 3): copying the main database is offered for MySQL,
// MariaDB and Postgres as well as SQLite, never to someone else's code; the snapshot engine's steps have labels; and a
// branch site's Snapshots tab lists its own database's snapshots, newest first. Restore and Remove show the core's plan
// first, then apply that plan by its id; a restore waits until the site is stopped and goes only into the branch's own
// database. A main site has no Snapshots tab.

const DEV_MARIA = '0191f0a0-0000-7000-8000-000000000003';
const SEEDED = '0191f0a0-0000-7000-8000-00000000f001';
const BEFORE = '0191f0a0-0000-7000-8000-00000000f002';

describe('the rules', () => {
  it('offers to copy the main database for every engine a branch database can be, never to someone else’s code', () => {
    for (const engine of ['sqlite', 'mysql', 'mariadb', 'postgres'])
      expect(databaseModes(engine)).toContain('copy');
    expect(databaseModes('mysql', true)).not.toContain('copy');
    expect(databaseModes(null)).not.toContain('copy');
  });

  it('labels the snapshot engine’s steps', () => {
    for (const id of ['copyDatabase', 'restoreSeeded', 'snapshot', 'removeSnapshots'])
      expect(stepLabel(id, 'resetDatabase')).toEqual({ key: id, n: null });
  });

  it('keeps the snapshots of the branch’s own database, and has no target without its connection', () => {
    const site = {
      branch: { database: { connectionId: 'c1', name: 'shop_feature_x' } },
    } as unknown as Site;
    const of = (connectionId: string, database: string) => ({ connectionId, database }) as Snapshot;
    expect(branchTarget(site)).toEqual({ connectionId: 'c1', database: 'shop_feature_x' });
    expect(
      ofDatabase([of('c1', 'shop_feature_x'), of('c1', 'shop'), of('c2', 'shop_feature_x')], site),
    ).toEqual([of('c1', 'shop_feature_x')]);
    const unlinked = { branch: { database: { connectionId: null, name: 'x' } } } as unknown as Site;
    expect(branchTarget(unlinked)).toBeNull();
    expect(branchTarget({ branch: null } as unknown as Site)).toBeNull();
  });
});

describe('a branch site’s Snapshots', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  async function openFeatureX(): Promise<TestApp> {
    const mounted = await mountSites();
    await showSites(mounted);
    await click(`sites.sidebar.site.${SITE_IDS.featureX}`);
    await showTab('snapshots');
    await waitFor(`sites.snapshots.${SEEDED}`);
    return mounted;
  }

  it('lists its database’s snapshots, newest first, and restores only once the site is stopped', async () => {
    app = await openFeatureX();
    const rows = [...document.querySelectorAll('[data-testid^="sites.snapshots.0191"]')].filter(
      (row) => row.getAttribute('data-testid')?.split('.').length === 3,
    );
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      `sites.snapshots.${BEFORE}`,
      `sites.snapshots.${SEEDED}`,
    ]);
    expect(textOf(`sites.snapshots.${SEEDED}`)).toContain('After seeding');
    expect(textOf(`sites.snapshots.${BEFORE}`)).toContain('Before the refunds migration');
    expect((byTestId(`sites.snapshots.${SEEDED}.restore`) as HTMLButtonElement).disabled).toBe(true);
    expect(byTestId('sites.snapshots.stopFirst')).not.toBeNull();

    await app.shell.featureContext.core.sites.stop({ siteId: SITE_IDS.featureX });
    await until(() => !(byTestId(`sites.snapshots.${SEEDED}.restore`) as HTMLButtonElement).disabled);
  });

  it('shows the restore’s plan into the branch’s own database, then applies that plan by its id', async () => {
    app = await openFeatureX();
    const planned = watchParams(app, 'snapshots.plan');
    const applied = watchParams(app, 'snapshots.apply');
    await app.shell.featureContext.core.sites.stop({ siteId: SITE_IDS.featureX });
    await until(() => !(byTestId(`sites.snapshots.${SEEDED}.restore`) as HTMLButtonElement).disabled);

    await click(`sites.snapshots.${SEEDED}.restore`);
    await waitFor('sites.snapshots.dialog');

    expect(planned).toEqual([
      {
        action: 'restore',
        snapshotId: SEEDED,
        into: { connectionId: DEV_MARIA, database: 'shop_feature_x' },
      },
    ]);
    expect(textOf('sites.snapshots.dialog.target')).toContain('shop_feature_x');
    expect(textOf('sites.snapshots.dialog.step.0')).toContain('shop_feature_x');
    expect(byTestId('sites.snapshots.dialog')?.querySelector('script, a, img')).toBeNull();
    // On a local connection the ladder allows it without asking.
    await click('sites.snapshots.dialog.confirm');
    await until(() => byTestId('sites.snapshots.dialog') === null);
    expect(applied).toHaveLength(1);
    expect((applied[0] as { planId: string }).planId).toMatch(/^snap_plan_/);
  });

  it('removes a snapshot after its plan, and the list follows', async () => {
    app = await openFeatureX();
    await click(`sites.snapshots.${BEFORE}.remove`);
    await waitFor('sites.snapshots.dialog');
    // On a local connection the ladder allows it without asking.
    await click('sites.snapshots.dialog.confirm');
    await until(() => byTestId(`sites.snapshots.${BEFORE}`) === null);
    expect(byTestId(`sites.snapshots.${SEEDED}`)).not.toBeNull();
  });

  it('is a branch site’s tab only', async () => {
    app = await mountSites();
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.shop}`);
    await waitFor('sites.tabs.overview');
    expect(byTestId('sites.tabs.snapshots')).toBeNull();
  });
});
