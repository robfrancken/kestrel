import type { Site, SiteState } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { describe, expect, it } from 'vitest';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, HomeToolDefinition } from '#app/shell/types';
import { registerHomeTool } from '../composables/home';

import {
  commandLine,
  defaultSiteId,
  hostsSites,
  linkedSite,
  needsPackages,
  primaryAction,
  processActions,
  processNameKey,
  stateTone,
  uptime,
  validName,
  validPort,
  withPhp,
} from '../composables/view';
import { useSitesStore } from '../stores/sites';

// Local sites design §11.1–§11.2: the state pill per state, the header's one primary action, the per-process actions,
// the sidebar's "This project" first, and the Add site and Settings fields' validation. §10.5 and UI design pass §3:
// Home's row for the sites applet, and the site a palette verb acts on.

const SHOP = 'project-shop';

function site(
  id: string,
  options: { projectId?: string | null; state?: SiteState; url?: string | null; mainSiteId?: string } = {},
): Site {
  return {
    id,
    name: id,
    slug: id,
    rootPath: `/code/${id}`,
    projectId: options.projectId ?? null,
    environmentKey: options.projectId ? 'local' : null,
    kind: 'laravel',
    docroot: 'public',
    php: { setting: '', runtime: null, problem: null },
    node: null,
    processes: [],
    branch: options.mainSiteId
      ? {
          name: id,
          slug: id,
          ref: `refs/heads/${id}`,
          head: { sha: 'a'.repeat(40), subject: '', fetchedAt: null },
          mainSiteId: options.mainSiteId,
          worktreePath: `/code/${id}`,
          database: null,
          run: null,
        }
      : null,
    url: options.url ?? null,
    directUrl: options.url ?? null,
    missing: false,
    runtime: { state: options.state ?? 'stopped', processes: {} },
    recipe: { state: 'absent', approval: 'notNeeded' },
    share: null,
    image: null,
  };
}

describe('the state pill', () => {
  it('is green running, amber on the way, red crashed and neutral stopped', () => {
    expect(stateTone('running')).toBe('success');
    for (const state of ['starting', 'restarting', 'stopping', 'partial'] as const)
      expect(stateTone(state), state).toBe('warning');
    expect(stateTone('crashed')).toBe('danger');
    expect(stateTone('stopped')).toBe('neutral');
  });
});

describe("the header's primary action", () => {
  it('is Start site when stopped or crashed, Open in browser when it serves a URL', () => {
    expect(primaryAction(site('a', { state: 'stopped' }))).toBe('start');
    expect(primaryAction(site('a', { state: 'crashed' }))).toBe('start');
    expect(primaryAction(site('a', { state: 'running', url: 'http://127.0.0.1:8200' }))).toBe('open');
    expect(primaryAction(site('a', { state: 'partial', url: 'http://127.0.0.1:8200' }))).toBe('open');
  });

  it('is Start site for a partial site with no URL, and none while starting or stopping', () => {
    expect(primaryAction(site('a', { state: 'partial' }))).toBe('start');
    expect(primaryAction(site('a', { state: 'running' }))).toBeNull();
    for (const state of ['starting', 'restarting', 'stopping'] as const)
      expect(primaryAction(site('a', { state, url: 'http://127.0.0.1:8200' })), state).toBeNull();
  });
});

describe("a process's actions", () => {
  it('offers Start when stopped, Restart when crashed, Restart and Stop when running, Stop on the way up', () => {
    expect(processActions('stopped')).toEqual(['start']);
    expect(processActions('crashed')).toEqual(['restart']);
    expect(processActions('running')).toEqual(['restart', 'stop']);
    expect(processActions('starting')).toEqual(['stop']);
    expect(processActions('restarting')).toEqual(['stop']);
    expect(processActions('stopping')).toEqual([]);
  });
});

// A process that runs the site's Composer packages can't start without vendor/ (the `sites` scenario's api, 2026-11-18).
describe('a process that runs the Composer packages', () => {
  const site = (binary: string | null): Pick<Site, 'php'> =>
    ({
      php: { setting: '', runtime: binary === null ? null : { binary }, problem: null },
    }) as unknown as Pick<Site, 'php'>;
  const php = site('/opt/homebrew/bin/php');

  it('runs artisan or a vendor/bin program, itself or through PHP', () => {
    expect(needsPackages(php, ['/opt/homebrew/bin/php', 'artisan', 'queue:listen', '--tries=1'])).toBe(true);
    expect(needsPackages(php, ['php', './vendor/bin/reverb', 'start'])).toBe(true);
    expect(needsPackages(php, ['php', 'vendor\\bin\\pest'])).toBe(true);
    expect(needsPackages(php, ['vendor/bin/sail', 'up'])).toBe(true);
    expect(needsPackages(php, ['./artisan', 'horizon'])).toBe(true);
    expect(needsPackages(site(null), ['php', 'artisan', 'schedule:work'])).toBe(true);
  });

  it('leaves any other command alone', () => {
    expect(needsPackages(php, ['npm', 'run', 'dev', '--', '--port', '{port}'])).toBe(false);
    expect(needsPackages(php, ['composer', 'install', '--no-interaction'])).toBe(false);
    expect(needsPackages(php, ['/opt/homebrew/bin/php', 'composer.phar', 'install'])).toBe(false);
    expect(needsPackages(php, ['php', '-S', '127.0.0.1:{port}', '-t', 'public'])).toBe(false);
    expect(needsPackages(php, ['node', 'artisan'])).toBe(false);
    expect(needsPackages(php, [])).toBe(false);
  });
});

describe('the sidebar', () => {
  const sites = [
    site('blog'),
    site('shop', { projectId: SHOP }),
    site('feature-x', { projectId: SHOP, mainSiteId: 'shop' }),
    site('api'),
  ];

  it("shows the active Project's first site, its empty state when it has none, and the list under No project", () => {
    expect(defaultSiteId(sites, SHOP)).toBe('shop');
    expect(defaultSiteId(sites, 'project-other')).toBeNull();
    expect(defaultSiteId(sites, null)).toBeNull();
    expect(defaultSiteId([], null)).toBeNull();
  });
});

describe('a process line', () => {
  it('shows the argv as text with the port it runs on', () => {
    expect(
      commandLine(['/opt/homebrew/bin/php', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}'], 8201),
    ).toBe('/opt/homebrew/bin/php artisan serve --host=127.0.0.1 --port=8201');
  });

  it('leaves {port} until there is one, and quotes a token with a space', () => {
    expect(commandLine(['npm', 'run', 'dev', '--', '--port', '{port}'], null)).toBe(
      'npm run dev -- --port {port}',
    );
    expect(commandLine(['/Users/dev/My PHP/php', '-S', '127.0.0.1:{port}'], 8200)).toBe(
      '"/Users/dev/My PHP/php" -S 127.0.0.1:8200',
    );
  });

  // Hunt 7 S2: Add a site's preview ran Automatic's PHP whichever PHP was picked.
  it('runs the PHP picked in place of the one the core filled in, and leaves any other program', () => {
    const phps = ['/opt/homebrew/bin/php', '/opt/local/bin/php83'];
    const web = ['/opt/homebrew/bin/php', '-S', '127.0.0.1:{port}', '-t', '.'];
    expect(withPhp(web, '/data/runtimes/php/8.4.23/php', phps)).toEqual([
      '/data/runtimes/php/8.4.23/php',
      '-S',
      '127.0.0.1:{port}',
      '-t',
      '.',
    ]);
    expect(withPhp(['php', 'artisan', 'queue:listen'], '/opt/local/bin/php83', phps)[0]).toBe(
      '/opt/local/bin/php83',
    );
    expect(withPhp(web, '', phps)).toEqual(web);
    expect(withPhp(['npm', 'run', 'dev'], '/opt/local/bin/php83', phps)).toEqual(['npm', 'run', 'dev']);
  });

  it('counts uptime in seconds, minutes, hours and days', () => {
    const now = Date.parse('2026-10-21T12:00:00Z');
    expect(uptime(null, now)).toBeNull();
    expect(uptime('2026-10-21T11:59:15Z', now)).toEqual({ unit: 'seconds', n: 45 });
    expect(uptime('2026-10-21T11:48:00Z', now)).toEqual({ unit: 'minutes', n: 12 });
    expect(uptime('2026-10-21T09:30:00Z', now)).toEqual({ unit: 'hours', n: 2 });
    expect(uptime('2026-10-18T12:00:00Z', now)).toEqual({ unit: 'days', n: 3 });
    expect(uptime('2026-10-21T12:00:05Z', now)).toEqual({ unit: 'seconds', n: 0 });
  });
});

describe('environments', () => {
  it('lets a site belong only to a local, development or testing environment', () => {
    for (const tag of ['local', 'development', 'testing'] as const) expect(hostsSites(tag), tag).toBe(true);
    for (const tag of ['staging', 'production'] as const) expect(hostsSites(tag), tag).toBe(false);
  });
});

describe('field validation', () => {
  it('takes a name of 1 to 200 characters once trimmed', () => {
    expect(validName('shop')).toBe(true);
    expect(validName('  shop  ')).toBe(true);
    expect(validName('   ')).toBe(false);
    expect(validName('x'.repeat(200))).toBe(true);
    expect(validName('x'.repeat(201))).toBe(false);
  });

  it('takes a preferred port from 1024 to 65,535, whole numbers only', () => {
    expect(validPort('8200')).toBe(8200);
    expect(validPort(' 1024 ')).toBe(1024);
    expect(validPort('65535')).toBe(65_535);
    for (const text of ['', '80', '1023', '65536', '8200.5', '8e3', 'abc', '-8200'])
      expect(validPort(text), text).toBeNull();
  });
});

describe('Home and the palette (§10.5)', () => {
  /** Home's row for `sites`, with the window on shop; sentences come back as their keys and values. */
  function homeRow(sites: Site[]): { row: HomeToolDefinition; ran: unknown[] } {
    setActivePinia(createPinia());
    useWorkspaceStore().setActiveProject({ projectId: SHOP, environmentKey: 'local' });
    useSitesStore().sites = sites;
    const ran: unknown[] = [];
    let row: HomeToolDefinition | null = null;
    const ctx = {
      i18n: {
        t: (key: string, params?: Record<string, unknown>) => `${key} ${JSON.stringify(params ?? {})}`,
      },
      commands: { execute: (id: string, args: unknown) => Promise.resolve(void ran.push([id, args])) },
      home: {
        tool: (definition: HomeToolDefinition) => {
          row = definition;
          return () => undefined;
        },
      },
    } as unknown as FeatureContext;
    registerHomeTool(ctx);
    if (!row) throw new Error('no row');
    return { row, ran };
  }

  it("tells Home where the Project's main site runs, in words", () => {
    const { row } = homeRow([
      site('shop', { projectId: SHOP, state: 'running', url: 'http://shop.localhost:8180' }),
      site('feature-x', { projectId: SHOP, state: 'running', mainSiteId: 'shop' }),
      site('blog', { state: 'running' }),
    ]);
    expect(row.state()).toEqual({
      text: 'sites.home.runningAt {"host":"shop.localhost:8180"}',
      tone: 'success',
    });
    expect(row.notice?.()).toBeNull();
    // The stat tile: how many main sites run, and where the first answers.
    expect(row.stat?.()).toEqual({ value: 1, label: 'sites.home.stat {}', fact: 'shop.localhost:8180' });
    expect(homeRow([site('shop', { projectId: SHOP })]).row.stat?.()).toEqual({
      value: 0,
      label: 'sites.home.stat {}',
    });
    expect(homeRow([site('blog', { state: 'running' })]).row.stat?.()).toBeNull();
    expect(homeRow([site('blog', { state: 'running' })]).row.state()?.text).toBe('sites.home.none {}');
    expect(homeRow([site('shop', { projectId: SHOP })]).row.state()).toEqual({
      text: 'sites.home.stopped {"count":1}',
    });
  });

  it('tells Home when a site stopped unexpectedly, with its logs one click away', async () => {
    const { row, ran } = homeRow([site('shop', { projectId: SHOP, state: 'crashed' })]);
    expect(row.state()?.tone).toBe('danger');
    const notice = row.notice?.();
    expect(notice?.tone).toBe('failed');
    expect(notice?.text).toBe('sites.home.crashedNotice {"name":"shop"}');
    await notice?.action.run();
    expect(ran).toEqual([['sites.openSite', { targetId: 'shop', payload: { tab: 'logs' } }]]);
  });

  it('says nothing of its own without a Project', () => {
    const { row } = homeRow([site('shop', { projectId: SHOP, state: 'running' })]);
    useWorkspaceStore().setActiveProject(null);
    expect(row.state()).toBeNull();
    expect(row.stat?.()).toBeNull();
  });

  it('acts on the main site linked to the environment, never a branch site or another Project’s', () => {
    const sites = [
      site('feature-x', { projectId: SHOP, mainSiteId: 'shop' }),
      site('blog'),
      site('shop', { projectId: SHOP }),
    ];
    expect(linkedSite(sites, { projectId: SHOP, environmentKey: 'local' })?.id).toBe('shop');
    expect(linkedSite(sites, { projectId: SHOP, environmentKey: 'staging' })).toBeNull();
    expect(linkedSite(sites, { projectId: 'other', environmentKey: 'local' })).toBeNull();
    expect(linkedSite(sites, {})).toBeNull();
  });
});

describe('the site page in words (UI-6)', () => {
  it('names the processes it knows, and keeps a key it doesn’t', () => {
    expect(processNameKey('web')).toBe('sites.overview.name.web');
    expect(processNameKey('queue')).toBe('sites.overview.name.queue');
    expect(processNameKey('ticker')).toBeNull();
  });
});
