import type { Site, SiteBranch } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { openDatabaseHandoff, runsHandoff, tinkerHandoff } from '../composables/handoffs';
import { useSitesStore } from '../stores/sites';
import {
  byTestId,
  click,
  mountSites,
  menuItem,
  PROJECT_IDS,
  settle,
  showSites,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 13.12d (local sites design §4.6, §10.5, §11.1): the site view's hand-offs to other applets, each guarded by the
// command existing (Open database, Tinker here, the branch's runs on the timeline), and the palette verbs "start site",
// "open site" and "run branch <name>", which act on the main site linked to the window's environment.

const SHOP = 'project-shop';

const BRANCH: SiteBranch = {
  name: 'feature-x',
  slug: 'feature-x',
  ref: 'refs/heads/feature-x',
  head: { sha: 'a'.repeat(40), subject: '', fetchedAt: null },
  mainSiteId: 'shop',
  worktreePath: '/code/shop.worktrees/feature-x',
  database: {
    engine: 'mysql',
    name: 'shop_feature_x',
    connectionId: 'conn-1',
    file: null,
    createdBy: 'sites',
  },
  run: null,
};

function site(overrides: Partial<Site> = {}): Site {
  return {
    id: 'site-1',
    name: 'shop',
    slug: 'shop',
    rootPath: '/code/shop',
    projectId: SHOP,
    environmentKey: 'local',
    kind: 'laravel',
    docroot: 'public',
    php: { setting: '', runtime: null, problem: null },
    node: null,
    processes: [],
    branch: null,
    url: null,
    directUrl: null,
    missing: false,
    runtime: { state: 'stopped', processes: {} },
    recipe: { state: 'absent', approval: 'notNeeded' },
    share: null,
    image: null,
    ...overrides,
  };
}

describe('Open database', () => {
  it('opens a branch’s server database on its connection, by name', () => {
    expect(openDatabaseHandoff(site({ branch: BRANCH }))).toEqual({
      command: 'database.openConnection',
      args: {
        projectId: SHOP,
        environmentKey: 'local',
        targetId: 'conn-1',
        payload: { database: 'shop_feature_x' },
      },
    });
  });

  it('lets the environment’s link pick the connection when the branch kept none', () => {
    const branch = { ...BRANCH, database: { ...BRANCH.database!, connectionId: null } };
    expect(openDatabaseHandoff(site({ branch }))).toEqual({
      command: 'database.openConnection',
      args: { projectId: SHOP, environmentKey: 'local', payload: { database: 'shop_feature_x' } },
    });
  });

  it('opens a SQLite branch’s file in Quick connect', () => {
    const database = {
      ...BRANCH.database!,
      engine: 'sqlite',
      connectionId: null,
      file: '/code/wt/database.sqlite',
    };
    expect(openDatabaseHandoff(site({ branch: { ...BRANCH, database } }))).toEqual({
      command: 'connections.quickConnect',
      args: { url: '/code/wt/database.sqlite' },
    });
  });

  it('opens a main site’s environment connection, and has nothing for a branch without a database or a loose site', () => {
    expect(openDatabaseHandoff(site())).toEqual({
      command: 'database.openEnvironmentConnection',
      args: { projectId: SHOP, environmentKey: 'local', payload: {} },
    });
    expect(openDatabaseHandoff(site({ branch: { ...BRANCH, database: null } }))).toBeNull();
    expect(openDatabaseHandoff(site({ projectId: null, environmentKey: null }))).toBeNull();
  });
});

describe('Tinker here', () => {
  it('sends a branch site’s id and the scratchpad’s name, and a main site’s environment', () => {
    expect(tinkerHandoff(site({ id: 'branch-1', branch: BRANCH }), 'Tinker: feature-x')).toEqual({
      command: 'code.newScratchpad',
      args: {
        projectId: SHOP,
        environmentKey: 'local',
        payload: { siteId: 'branch-1', name: 'Tinker: feature-x' },
      },
    });
    expect(tinkerHandoff(site(), 'unused')).toEqual({
      command: 'code.newScratchpad',
      args: { projectId: SHOP, environmentKey: 'local', payload: {} },
    });
  });

  it('is only for PHP sites of a Project', () => {
    expect(tinkerHandoff(site({ kind: 'node' }), 'x')).toBeNull();
    expect(tinkerHandoff(site({ projectId: null, environmentKey: null }), 'x')).toBeNull();
  });
});

describe('the branch’s runs', () => {
  it('opens the Project’s timeline on branch runs in the environment', () => {
    expect(runsHandoff(site({ branch: BRANCH }))).toEqual({
      command: 'shell.openTimeline',
      args: {
        projectId: SHOP,
        environmentKey: 'local',
        payload: { filter: { applet: 'sites', kind: 'branchRun', environmentKey: 'local' } },
      },
    });
    expect(runsHandoff(site())).toBeNull();
  });
});

describe('in the app', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
    vi.restoreAllMocks();
  });

  /** Makes `present` the only hand-offs that exist, and records what runs instead of running it. */
  function fakeCommands(running: TestApp, present: readonly string[]): { id: string; args: unknown }[] {
    const ran: { id: string; args: unknown }[] = [];
    const commands = running.shell.featureContext.commands;
    const exists = commands.exists.bind(commands);
    const execute = commands.execute.bind(commands);
    const faked = new Set([
      'database.openConnection',
      'database.openEnvironmentConnection',
      'connections.quickConnect',
    ]);
    vi.spyOn(commands, 'exists').mockImplementation((id) =>
      faked.has(id) ? present.includes(id) : exists(id),
    );
    vi.spyOn(commands, 'execute').mockImplementation(async (id, args) => {
      if (faked.has(id) || id === 'code.newScratchpad' || id === 'shell.openTimeline') {
        ran.push({ id, args });
        return undefined;
      }
      return execute(id, args);
    });
    return ran;
  }

  async function showSite(running: TestApp, siteId: string): Promise<void> {
    await showSites(running);
    await click(`sites.sidebar.site.${siteId}`);
    await waitFor(`sites.site.${siteId}`);
  }

  it('Open database sends the branch’s database to database.openConnection', async () => {
    app = await mountSites();
    const ran = fakeCommands(app, ['database.openConnection']);
    await showSite(app, SITE_IDS.featureX);
    await click('sites.header.openDatabase');
    expect(ran).toEqual([
      {
        id: 'database.openConnection',
        args: {
          projectId: PROJECT_IDS.shop,
          environmentKey: 'local',
          // The connection the branch's database was made on (dev-maria in the mock).
          targetId: '0191f0a0-0000-7000-8000-000000000003',
          payload: { database: 'shop_feature_x' },
        },
      },
    ]);
  });

  it('hides Open database when the database applet has no command for it', async () => {
    app = await mountSites();
    fakeCommands(app, []);
    await showSite(app, SITE_IDS.featureX);
    await settle(50);
    expect(byTestId('sites.header.openDatabase')).toBeNull();
    await click(`sites.sidebar.site.${SITE_IDS.shop}`);
    await waitFor(`sites.site.${SITE_IDS.shop}`);
    expect(byTestId('sites.header.openDatabase')).toBeNull();
  });

  it('Tinker here sends the branch site’s id; the branch line opens its runs on the timeline', async () => {
    app = await mountSites();
    const ran = fakeCommands(app, []);
    await showSite(app, SITE_IDS.featureX);
    await menuItem('sites.header.tinker');
    await click('sites.branch.line.timeline');
    expect(ran).toEqual([
      {
        id: 'code.newScratchpad',
        args: {
          projectId: PROJECT_IDS.shop,
          environmentKey: 'local',
          payload: { siteId: SITE_IDS.featureX, name: 'Tinker: feature-x' },
        },
      },
      {
        id: 'shell.openTimeline',
        args: {
          projectId: PROJECT_IDS.shop,
          environmentKey: 'local',
          payload: { filter: { applet: 'sites', kind: 'branchRun', environmentKey: 'local' } },
        },
      },
    ]);
  });

  it('"run branch <name>" opens the dialog pre-filled through the ref rules, and runs nothing', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.branches.apply');
    const envelope = { projectId: PROJECT_IDS.shop, environmentKey: 'local', payload: {} };
    await app.shell.commands.execute('sites.runBranchNamed', { ...envelope, query: 'origin/feature-y' });
    const field = (await waitFor('sites.branch.branch')) as HTMLInputElement;
    expect(field.value).toBe('feature-y');
    await waitFor('sites.branch.opensAt');
    expect(applied).toEqual([]);
  });

  it('"run branch" with a name that is no branch shows the dialog’s own error', async () => {
    app = await mountSites();
    const envelope = { projectId: PROJECT_IDS.shop, environmentKey: 'local', payload: {} };
    await app.shell.commands.execute('sites.runBranchNamed', { ...envelope, query: 'bad..name' });
    const field = (await waitFor('sites.branch.branch')) as HTMLInputElement;
    expect(field.value).toBe('bad..name');
    await until(() => byTestId('sites.branch.hint')?.className.includes('text-danger') === true);
    expect(textOf('sites.branch.hint')).not.toBe('');
  });

  it('"start site" starts the environment’s site and shows it; "open site" opens its URL', async () => {
    app = await mountSites();
    const running = app;
    const envelope = { projectId: PROJECT_IDS.shop, environmentKey: 'local', payload: {} };
    await running.shell.featureContext.core.sites.stop({ siteId: SITE_IDS.shop });
    await running.shell.commands.execute('sites.startSite', envelope);
    await waitFor(`sites.site.${SITE_IDS.shop}`);
    await until(() => textOf('sites.header.state') === 'Running');
    const open = vi.spyOn(running.shell.platform, 'openExternal').mockResolvedValue();
    await running.shell.commands.execute('sites.openSiteUrl', envelope);
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/shop\.localhost:\d+$/));
  });

  it('"open site" on a stopped site says so in one line, with Start as its action (UI-14)', async () => {
    app = await mountSites();
    const envelope = { projectId: PROJECT_IDS.shop, environmentKey: 'local', payload: {} };
    await app.shell.featureContext.core.sites.stop({ siteId: SITE_IDS.shop });
    const shop = () => useSitesStore().sites.find((site) => site.id === SITE_IDS.shop);
    await until(() => shop()?.url === null);
    const show = vi.spyOn(app.shell.toasts, 'show');
    await app.shell.commands.execute('sites.openSiteUrl', envelope);
    const toast = show.mock.calls[0]?.[0];
    expect(toast).toMatchObject({
      kind: 'info',
      title: `${shop()?.name} isn’t running`,
      action: { label: 'Start' },
    });
    expect(toast).not.toHaveProperty('reason');
    toast?.action?.run();
    await until(() => shop()?.url !== null);
  });
});
