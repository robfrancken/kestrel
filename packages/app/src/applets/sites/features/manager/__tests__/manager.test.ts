import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { manager } from '../composables/context';
import { useSiteLogsStore } from '../stores/logs';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountSites,
  openMenu,
  otherWindow,
  PROJECT_IDS,
  reasonOf,
  settle,
  showSites,
  showTab,
  sidebarIds,
  SITE_IDS,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 13.5 (local sites design §11): the manager against the mock's `sites` scenario. The sidebar's "This project"
// first, the header's state, URL and one primary action, a crashed process with its last lines, Add site from the
// active Project, the hand-offs, the Settings tab's PHP picker, and the Logs tab following a process.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const SITE_FOLDER = '/Users/dev/Code/site';

/** A Project on the mock's Node folder, with a local environment and no site; made the window's active Project. */
async function projectWithoutSite(running: TestApp): Promise<string> {
  const project = await otherWindow(running).projects.create({ rootPath: SITE_FOLDER });
  running.shell.workspace.setActiveProject({ projectId: project.id, environmentKey: 'local' });
  return project.id;
}

describe('the sidebar', () => {
  // UI design pass principle 9 (UI-19): a Project is a workspace, so the sidebar lists only its sites.
  it("lists only the window's Project's sites, its branch site under its main site", async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => sidebarIds('project').length === 2);
    expect(sidebarIds('project')).toEqual([SITE_IDS.shop, SITE_IDS.featureX]);
    expect(byTestId('sites.sidebar.section.other')).toBeNull();
  });

  it('lists only the sites in no Project under No project', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await until(() => sidebarIds('other').length === 2);
    expect(sidebarIds('other')).toEqual([SITE_IDS.api, SITE_IDS.blog]);
    expect(byTestId('sites.sidebar.section.project')).toBeNull();
  });
});

describe('the site view', () => {
  it("shows the active Project's site running, with its URL, PHP and Open in browser", async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.header.state') === 'Running');
    expect(textOf('sites.header.name')).toBe('shop');
    // The router's name for it (local sites design §7.2, 2.28.0).
    expect(textOf('sites.header.url')).toBe('http://shop.localhost:8180');
    // Automatic: the managed PHP 8.4.23 ties with Homebrew's 8.4.3 on the mock's line, and a tie goes to it (hunt 7).
    expect(textOf('sites.header.php')).toContain('8.4.23');
    const open = vi.spyOn(app.shell.platform, 'openExternal').mockResolvedValue();
    await click('sites.header.open');
    expect(open).toHaveBeenCalledWith('http://shop.localhost:8180');
    expect(byTestId('sites.header.start')).toBeNull();
  });

  it('starts a stopped site, which gets a URL, and stops it again', async () => {
    // The site is in no Project, so it shows under No project (UI-19).
    app = await mountSites({ project: null });
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.blog}`);
    await until(() => textOf('sites.header.name') === 'blog');
    expect(textOf('sites.header.state')).toBe('Stopped');
    expect(byTestId('sites.header.url')).toBeNull();
    await click('sites.header.start');
    await until(() => textOf('sites.header.state') === 'Running');
    expect(textOf('sites.header.url')).toBe('http://blog.localhost:8180');
    await click('sites.header.stop');
    await until(() => textOf('sites.header.state') === 'Stopped');
  });

  // Hunt 7 S7: a start refused for a deleted folder left "5 checks pass · Folder found" until another site was shown.
  it('shows a folder deleted since, once a start says so: the notice, and the ladder read again', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.blog}`)!.click();
    await until(() => textOf('sites.header.name') === 'blog');
    await until(() => /^\d+ checks pass$/.test(textOf('sites.overview.checks')));
    // The mock's folders are fixtures: this one is gone as the core would say it is, behind the manager's own client.
    const ctx = manager() as { core: FeatureContext['core'] };
    const real = ctx.core;
    const site = await real.sites.get({ siteId: SITE_IDS.blog });
    const checks = await real.sites.checks({ siteId: SITE_IDS.blog });
    const gone = Object.assign(new Error('The folder of blog is gone'), {
      code: 'IO_ERROR',
      data: { reason: 'folderMissing' },
    });
    const stubs: Record<string, unknown> = {
      start: () => Promise.reject(gone),
      get: () => Promise.resolve({ ...site, missing: true }),
      checks: () =>
        Promise.resolve(
          checks.map((check) =>
            check.id === 'folder' ? { ...check, state: 'problem', problem: 'folderMissing' } : check,
          ),
        ),
    };
    const sites = new Proxy(real.sites, {
      get: (target, key): unknown =>
        typeof key === 'string' && key in stubs ? stubs[key] : (Reflect.get(target, key) as unknown),
    });
    ctx.core = new Proxy(real, {
      get: (target, key): unknown => (key === 'sites' ? sites : (Reflect.get(target, key) as unknown)),
    });

    await useSitesStore().start(SITE_IDS.blog);
    await waitFor('sites.header.missing');
    await until(() => / of \d+ checks pass$/.test(textOf('sites.overview.checks')));
  });

  it("shows a crashed process's last lines with Restart", async () => {
    // The site is in no Project, so it shows under No project (UI-19).
    app = await mountSites({ project: null });
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.api}`);
    await until(() => textOf('sites.process.web.state') === 'Crashed', 15_000);
    expect(textOf('sites.process.web')).toContain('Keeps crashing');
    // UI-12 item 7: the last lines wait under the row's Details.
    expect(byTestId('sites.process.web.lastLines')).toBeNull();
    await click('sites.process.web.details.toggle');
    await until(() => textOf('sites.process.web.lastLines').includes('Fatal error'));
    expect(byTestId('sites.process.web.restart')).not.toBeNull();
  });

  it('lists the checks that apply, APP_URL among them', async () => {
    app = await mountSites();
    await showSites(app);
    // UI-6: the ladder shows under the footer's "N checks pass".
    await click('sites.overview.checks');
    await waitFor('sites.health.php');
    expect(textOf('sites.health.php')).toContain('8.4.23');
    expect(textOf('sites.health.appUrl')).toContain('https://shop.test');
    expect(byTestId('sites.health.port.web')).not.toBeNull();
  });
});

describe('empty states and Add site', () => {
  it('offers to add the active Project as a site, and links the site to it', async () => {
    app = await mountSites();
    const projectId = await projectWithoutSite(app);
    await showSites(app);
    await waitFor('sites.empty.addProject');
    expect(textOf('sites.empty.project')).toContain('site has no site yet');
    await click('sites.empty.addProject');
    await until(() => (byTestId('sites.add.folder') as HTMLInputElement | null)?.value === SITE_FOLDER);
    await waitFor('sites.add.process.dev');
    expect(textOf('sites.add.kind')).toContain('Node');
    await click('sites.add.submit');
    await until(() => sidebarIds('project').length === 1);
    const [site] = await otherWindow(app).sites.list({ projectId });
    expect(site).toMatchObject({ rootPath: SITE_FOLDER, projectId, environmentKey: 'local' });
    await until(() => textOf('sites.header.name') === 'site');
  });

  it('detects the folder again each time the dialog opens, and starts the form afresh', async () => {
    app = await mountSites();
    // The site header detects its own folder too ("Also served by"): only the dialog's folder counts here.
    const sent = watchParams(app, 'sites.detect');
    const detects = () =>
      sent.filter((params) => (params as { rootPath: string }).rootPath === SITE_FOLDER).length;
    await app.shell.commands.execute('sites.openProject', { payload: { rootPath: SITE_FOLDER } });
    await waitFor('sites.add.process.dev');
    expect(detects()).toBe(1);
    await type('sites.add.name', 'renamed');
    await click('sites.add.cancel');
    await app.shell.commands.execute('sites.openProject', { payload: { rootPath: SITE_FOLDER } });
    await until(() => detects() === 2);
    await until(() => (byTestId('sites.add.name') as HTMLInputElement | null)?.value === 'site');
  });

  it('names the PHP composer.json asks for in its own card, apart from the kind', async () => {
    app = await mountSites();
    await app.shell.commands.execute('sites.openProject', { payload: { rootPath: '/Users/dev/Code/blog' } });
    await waitFor('sites.add.found.php');
    expect(textOf('sites.add.found.kind')).toContain('PHP');
    expect(textOf('sites.add.found.php')).toContain('PHP >=8.1');
    expect(textOf('sites.add.found.php')).toContain('from composer.json');
  });

  it("joins a Project's first environment that can hold a site when the window's can't", async () => {
    app = await mountSites();
    const other = otherWindow(app);
    const project = await other.projects.create({ rootPath: SITE_FOLDER });
    await other.projects.update({
      projectId: project.id,
      patch: {
        environments: [
          { key: 'production', name: 'Production', tag: 'production' },
          { key: 'dev', name: 'Dev', tag: 'development' },
        ],
      },
    });
    // The window's Projects list learns the new environments first, or it drops an environment it doesn't know.
    await settle(300);
    app.shell.workspace.setActiveProject({ projectId: project.id, environmentKey: 'production' });
    await showSites(app);
    await click('sites.empty.addProject');
    await waitFor('sites.add.process.dev');
    await click('sites.add.submit');
    await until(() => sidebarIds('project').length === 1);
    const [site] = await other.sites.list({ projectId: project.id });
    expect(site).toMatchObject({ projectId: project.id, environmentKey: 'dev' });
  });

  it('says what belongs here with no sites at all', async () => {
    app = await mountSites({ project: null, scenario: 'projects' });
    await showSites(app);
    await waitFor('sites.empty.add');
    expect(textOf('sites.empty.none')).toContain('No sites yet');
    // The applet's first screen (board PatEmpty): its icon over the heading, and no sentence. The title bar names the
    // applet, so the empty state doesn't (calm-UI pass 10).
    expect(byTestId('sites.empty.none')?.querySelector('[data-slot="empty-state-icon"]')).not.toBeNull();
    expect(byTestId('sites.empty.none')?.querySelector('[data-slot="empty-state-description"]')).toBeNull();
    // Without a Project there's no "This project" group, so the sidebar doesn't speak of other sites.
    expect(textOf('sites.sidebar.section.other')).toBe('No sites yet');
    // The hunt of 2026-11-18: the empty state's button and the side panel's say the same, the panel's outlined.
    expect(textOf('sites.empty.add')).toBe('Add a site');
    expect(textOf('sites.sidebar.add')).toBe('Add a site');
    expect(byTestId('sites.sidebar.add')?.querySelector('svg')).not.toBeNull();
    await click('sites.empty.add');
    await waitFor('sites.add.dialog');
  });
});

describe('hand-offs', () => {
  it('sites.openSite shows the site in the sites applet', async () => {
    // The site is in no Project, so it shows under No project (UI-19).
    app = await mountSites({ project: null });
    await app.shell.commands.execute('sites.openSite', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      targetId: SITE_IDS.blog,
      payload: {},
    });
    await until(() => textOf('sites.header.name') === 'blog');
    expect(app.shell.workspace.activeApplet).toBe('sites');
  });

  it("sites.openSite opens the payload's site of the envelope's environment at its tab (02 §5.bb)", async () => {
    app = await mountSites();
    await app.shell.commands.execute('sites.openSite', {
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      targetId: SITE_IDS.shop,
      payload: { siteId: SITE_IDS.featureX, tab: 'logs' },
    });
    await until(() => textOf('sites.header.name') === 'feature-x');
    expect(useManagerUiStore().tab).toBe('logs');
  });

  it('sites.openSite tells the link sheet which site and tab it opens', async () => {
    app = await mountSites();
    const handoff = app.shell.registry.commands.get('sites.openSite')?.handoff;
    const t = (key: string, params?: Record<string, unknown>) =>
      app?.shell.i18n.global.t(key, params ?? {}) ?? '';
    expect(handoff?.describe?.({}, t)).toBe('the site');
    expect(handoff?.describe?.({ tab: 'logs' }, t)).toBe('the site’s Logs tab');
    expect(handoff?.describe?.({ siteId: SITE_IDS.featureX }, t)).toBe('a specific site in this environment');
    expect(handoff?.describe?.({ siteId: SITE_IDS.featureX, tab: 'logs' }, t)).toBe(
      'the Logs tab of a specific site in this environment',
    );
  });

  it('sites.openSite refuses a site outside the envelope’s environment, like an unknown one', async () => {
    app = await mountSites();
    const toast = vi.spyOn(app.shell.toasts, 'show');
    const envelope = { projectId: PROJECT_IDS.shop, environmentKey: 'local', targetId: SITE_IDS.shop };
    for (const payload of [
      { siteId: SITE_IDS.blog },
      { siteId: 'no-such-site' },
      { siteId: SITE_IDS.featureX, tab: 'logs' as const },
    ]) {
      const other = payload.siteId === SITE_IDS.featureX ? { environmentKey: 'production' } : {};
      await app.shell.commands.execute('sites.openSite', { ...envelope, ...other, payload });
    }
    await app.shell.commands.execute('sites.openSite', { payload: { siteId: SITE_IDS.blog } });
    expect(toast).toHaveBeenCalledTimes(4);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Site not found' }));
    expect(useManagerUiStore().tab).toBe('overview');
    expect(textOf('sites.header.name')).not.toBe('blog');
  });

  // Hunt 7 S2: the command line under "Starts with the site" ran Automatic's PHP whichever PHP was picked.
  it('shows the PHP picked in the command each process runs', async () => {
    app = await mountSites({ project: null });
    await app.shell.core.client.sites.remove({ siteId: SITE_IDS.blog });
    await app.shell.commands.execute('sites.openProject', { payload: { rootPath: '/Users/dev/Code/blog' } });
    // Automatic is the managed PHP 8.4.23, which ties with Homebrew's 8.4.3 and wins the tie (hunt 7), as above.
    const automatic = '/mock/runtimes/php/8.4.23/bin/php -S';
    await until(() => textOf('sites.add.process.web.command').startsWith(automatic));
    const php = byTestId('sites.add.php') as HTMLSelectElement;
    php.value = '/opt/local/bin/php83';
    php.dispatchEvent(new Event('change'));
    await until(() => textOf('sites.add.process.web.command').startsWith('/opt/local/bin/php83 -S'));
    php.value = '';
    php.dispatchEvent(new Event('change'));
    await until(() => textOf('sites.add.process.web.command').startsWith(automatic));
  });

  // Hunt 7 S8: a folder that's already a site was refused only after Add site, with "Check the values you entered".
  it('says at once that a site serves the folder already, offers to open it, and adds nothing', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await app.shell.commands.execute('sites.openProject', { payload: { rootPath: '/Users/dev/Code/blog/' } });
    expect((await waitFor('sites.add.existing')).textContent).toContain(
      'blog serves this folder already. A folder has one site.',
    );
    await until(() => reasonOf('sites.add.submit') === 'blog serves this folder already.');
    await click('sites.add.existing.open');
    await until(() => byTestId('sites.add.dialog') === null);
    await until(() => textOf('sites.header.name') === 'blog');
  });

  it('sites.openProject opens Add site with the folder', async () => {
    app = await mountSites();
    await app.shell.commands.execute('sites.openProject', { payload: { rootPath: SITE_FOLDER } });
    await until(() => (byTestId('sites.add.folder') as HTMLInputElement | null)?.value === SITE_FOLDER);
    expect(app.shell.workspace.activeApplet).toBe('sites');
  });
});

describe('the Settings tab', () => {
  it("lists the detected PHPs, with Lerd's wrapper shown but disabled", async () => {
    app = await mountSites();
    await showSites(app);
    await showTab('settings');
    const select = (await waitFor('sites.settings.php')) as HTMLSelectElement;
    // Automatic, the managed PHP 8.4 the runtimes panel installed (sites Phase 3 plan §3.1.3), listed first (hunt 7),
    // and the host's three.
    await until(() => select.options.length === 5);
    expect(select.options[0]?.textContent).toBe('Automatic (PHP 8.4.23)');
    expect(select.options[1]?.value).toBe('/mock/runtimes/php/8.4.23/bin/php');
    expect(select.options[2]?.value).toBe('/opt/homebrew/bin/php');
    const lerd = [...select.options].find((option) => option.value.includes('lerd'));
    expect(lerd?.disabled).toBe(true);
    expect(lerd?.textContent).toContain('can’t serve here');
    expect(select.value).toBe('');
  });
});

describe('the Logs tab', () => {
  // Hunt 7: Wrap lines is the user's choice, kept in uiState like other view toggles, so the next Logs tab, in any
  // window, opens with it.
  it('remembers Wrap lines for the user', async () => {
    app = await mountSites();
    await otherWindow(app).uiState.set({ key: 'sites.logs.wrap', value: true });
    await showSites(app);
    await showTab('logs');
    const wrap = await waitFor('sites.logs.wrap');
    expect(wrap.textContent?.trim()).toBe('Wrap lines');
    await until(() => wrap.getAttribute('aria-pressed') === 'true');
    expect(byTestId('sites.logs.view')?.dataset['wrap']).toBe('true');

    const sent = watchParams(app, 'uiState.set');
    await click('sites.logs.wrap');
    await until(() => wrap.getAttribute('aria-pressed') === 'false');
    expect(sent).toEqual([{ key: 'sites.logs.wrap', value: false }]);
    expect((await otherWindow(app).uiState.get({ key: 'sites.logs.wrap' })).value).toBe(false);
  });

  // happy-dom has no layout, so the virtualised rows don't render here; the browser spec checks them on screen.
  it("follows the web process's requests, and Clear empties it", async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.header.state') === 'Running');
    await app.shell.commands.execute('sites.showLogs');
    await waitFor('sites.logs.view');
    const logs = useSiteLogsStore();
    const texts = (): string[] => logs.view.lines.map((line) => line.text);
    expect(logs.target).toEqual({ siteId: SITE_IDS.shop, process: 'web' });
    await until(() => texts().some((text) => text.includes('GET /')));
    const before = texts().length;
    await until(() => texts().length > before);
    expect(texts()[0]).toMatch(/^— started/);
    // UI clarity audit item 46: it asks first, naming the process, and Cancel keeps the log.
    expect(byTestId('sites.logs.clear')?.getAttribute('aria-label')).toBe('Delete log…');
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValueOnce(false);
    await click('sites.logs.clear');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Delete the log of web?',
        confirmLabel: 'Delete log',
        destructive: true,
      }),
    );
    await settle(50);
    expect(texts()[0]).toMatch(/^— started/);
    confirm.mockResolvedValueOnce(true);
    await click('sites.logs.clear');
    await until(() => logs.ready && !texts().some((text) => text.startsWith('— started')));
    await showTab('overview');
    await until(() => logs.target === null);
  });
});

describe('commands', () => {
  it('sites.toggle stops the shown site and starts it again', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.header.state') === 'Running');
    await app.shell.commands.execute('sites.toggle');
    await until(() => textOf('sites.header.state') === 'Stopped');
    await app.shell.commands.execute('sites.toggle');
    await until(() => textOf('sites.header.state') === 'Running');
  });

  it('titles the toggle by what it does now, offers Restart only while the site runs, and shows the shortcuts (UI clarity audit 2, item 40)', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.header.state') === 'Running');
    const shell = app.shell;
    const title = (id: string): string => shell.i18n.global.t(shell.commands.get(id)?.title ?? id);
    expect(title('sites.toggle')).toBe('Stop site');
    expect(shell.commands.enabled('sites.restart')).toBe(true);
    expect(
      byTestId('sites.header.stop')?.querySelector('[data-testid="shared.shortcut.sites.toggle"]'),
    ).not.toBeNull();
    await openMenu();
    expect(
      byTestId('sites.header.restart')?.querySelector('[data-testid="shared.shortcut.sites.restart"]'),
    ).not.toBeNull();
    await shell.commands.execute('sites.toggle');
    await until(() => textOf('sites.header.state') === 'Stopped');
    expect(title('sites.toggle')).toBe('Start site');
    expect(shell.commands.enabled('sites.restart')).toBe(false);
    expect(
      byTestId('sites.header.start')?.querySelector('[data-testid="shared.shortcut.sites.toggle"]'),
    ).not.toBeNull();
  });
});
