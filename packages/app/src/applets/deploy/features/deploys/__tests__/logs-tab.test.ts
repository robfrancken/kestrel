import { DEPLOY_LOG_FOLLOWS_MAX, suiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { failureText } from '../composables/context';
import en from '../locales/en.json';
import { useTargetsStore } from '../stores/targets';
import {
  byTestId,
  click,
  mountDeploy,
  otherWindow,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  settle,
  showDeploy,
  showTab,
  textOf,
  until,
  waitFor,
  watchParams,
  watchResults,
  type TestApp,
} from './helpers';

// Deploy Phase 4 plan PR 5 (DEPLOY-39): the target's Logs tab against the mock's `deploy` scenario. The environment's
// sources and why one can't be read; the app log read from the end as text, with the deploy that was live when its
// first line was written; other sources merged by time; Follow, the dropped-lines counter, a follow that ran out of
// time, and the follow stopped when the tab closes, but not by a deploy's steps (review of #412). The server views lead
// with a link card into {applet.monitor}'s Logs tab (MON-30).

let app: TestApp | null = null;
// happy-dom has no layout: a box the virtualised view can draw its rows in.
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(2000);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800);
});
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const staging = { projectId: PROJECT_IDS.shop, environmentKey: 'staging' };
const lines = (): string[] =>
  [...document.querySelectorAll('[data-testid="deploy.logs.view"] [data-log-line]')].map(
    (row) => row.textContent ?? '',
  );

async function showLogs(environment = 'staging'): Promise<TestApp> {
  const mounted = await mountDeploy({ environment });
  await showDeploy(mounted, `deploy.target.${environment}`);
  await showTab('logs');
  await waitFor('deploy.logs');
  // UI design pass (board OrbLogs): Deploys first; The app's view holds the app's, PHP-FPM's and the workers' logs.
  await click('deploy.logs.segment.app');
  return mounted;
}

/** Presses Follow and waits for the mock's first followed line; returns the follow's id. */
async function follow(mounted: TestApp): Promise<string> {
  const followed = watchResults(mounted, 'deploy.logs.follow') as { followId: string }[];
  await click('deploy.logs.follow');
  await until(() => lines().some((text) => text.includes('Order 1044 paid')));
  return followed[0]!.followId;
}

const send = (mounted: TestApp, payload: Record<string, unknown>): void =>
  mounted.mock.state.events.toOrigin(mounted.origin(), 'deploy.logs.lines', {
    lines: [],
    dropped: 0,
    ended: null,
    ...payload,
  } as never);

describe('the Logs tab’s Deploys view', () => {
  it('shows the newest deploy step by step, its failed step tinted with its first line, and opens it', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('logs');
    const steps = await waitFor('deploy.logs.deploys.steps');
    const failed = steps.querySelector<HTMLElement>('[data-state="failed"]');
    expect(failed?.className).toContain('bg-danger-soft');
    expect(failed?.querySelector('svg')).not.toBeNull();
    const last = useTargetsStore().target('staging')?.lastRun;
    expect((byTestId('deploy.logs.deploys.pick') as HTMLSelectElement).value).toBe(last?.deployId);
    await click('deploy.logs.deploys.open');
    await waitFor('deploy.run');
  });
});

describe('the Logs tab', () => {
  it('reads the app log from the end as text, after the deploy that was live when its first line was written', async () => {
    const reads = watchParams((app = await mountDeploy()), 'deploy.logs.read');
    await showDeploy(app, 'deploy.target.staging');
    await showTab('logs');
    await click('deploy.logs.segment.app');
    await until(() => lines().some((text) => text.includes('Order 1043 paid')));
    expect(reads).toEqual([{ ...staging, source: 'app' }]);
    expect(lines().join('\n')).toContain('DB_PASSWORD=[masked]');
    expect(byTestId('deploy.logs.source.app')?.getAttribute('aria-checked')).toBe('true');
    const { history } = await otherWindow(app).deploy.releases.list(staging);
    const live = history.items[0]!;
    expect(textOf(`deploy.logs.marker.${live.deployId}.finished`)).toContain(live.releaseId ?? '');
    expect(byTestId(`deploy.logs.marker.${live.deployId}.started`)).toBeNull();
    // A line past 4 KiB arrives cut, and says so.
    expect(byTestId('deploy.logs.view')?.querySelector('[data-cut]')).not.toBeNull();
  });

  it('says why each source it can’t read can’t be read', async () => {
    app = await showLogs('production');
    const { sources } = await otherWindow(app).deploy.logs.sources({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'production',
    });
    const unavailable = sources.filter((source) => !source.available);
    expect(unavailable.length).toBeGreaterThan(0);
    for (const source of unavailable) {
      await click(`deploy.logs.segment.${source.kind.startsWith('nginx') ? 'nginx' : 'app'}`);
      await waitFor(`deploy.logs.source.${source.id}`);
      expect(byTestId(`deploy.logs.source.${source.id}`)?.hasAttribute('disabled')).toBe(true);
      expect(textOf(`deploy.logs.reason.${source.id}`)).toBe(en.deploy.logs.unavailable[source.reason!]);
    }
  });

  it('shows another source beside the app log, each line named by its source', async () => {
    app = await showLogs();
    await until(() => lines().length > 0);
    const reads = watchParams(app, 'deploy.logs.read');
    await click('deploy.logs.source.phpFpm');
    await until(() => lines().some((text) => text.includes('pm.max_children')));
    expect(reads).toEqual([{ ...staging, source: 'phpFpm' }]);
    const named = lines().find((text) => text.includes('pm.max_children'));
    expect(named).toContain(en.deploy.logs.source.phpFpm);
    await click('deploy.logs.source.phpFpm');
    await until(() => !lines().some((text) => text.includes('pm.max_children')));
  });

  it('leads its server views with a card into {applet.monitor}’s Logs tab, and keeps them below it', async () => {
    app = await showLogs();
    await waitFor('deploy.logs.monitorLink');
    expect(byTestId('deploy.logs.view')).not.toBeNull();
    const execute = vi.spyOn(app.shell.commands, 'execute').mockResolvedValue(undefined);
    await click('deploy.logs.openMonitor');
    expect(execute).toHaveBeenCalledWith('monitor.openServer', {
      payload: { serverId: expect.any(String) as string, tab: 'logs' },
    });
    await click('deploy.logs.segment.deploys');
    await until(() => byTestId('deploy.logs.monitorLink') === null);
  });

  it('switches to nginx’s logs, hiding the app’s, and lists only nginx’s there', async () => {
    app = await showLogs();
    await until(() => lines().length > 0);
    await click('deploy.logs.segment.nginx');
    await until(() => lines().some((text) => text.includes('POST /checkout')));
    expect(lines().some((text) => text.includes('Order 1043 paid'))).toBe(false);
    expect(byTestId('deploy.logs.source.app')).toBeNull();
    expect(byTestId('deploy.logs.source.nginxError')).not.toBeNull();
  });

  it('follows, appends new lines as text, counts dropped lines, and offers to keep following after 30 minutes', async () => {
    app = await showLogs();
    await until(() => lines().length > 0);
    const followId = await follow(app);
    expect(byTestId('deploy.logs.follow')?.getAttribute('aria-pressed')).toBe('true');

    send(app, {
      followId,
      lines: [{ text: '<img src=x onerror="window.hacked=1"> \u001b[31mred\u001b[0m', cut: false, at: null }],
      dropped: 3,
    });
    await until(() => lines().some((text) => text.includes('<img src=x')));
    expect(byTestId('deploy.logs.view')?.querySelector('img')).toBeNull();
    expect(lines().some((text) => text.includes('<img src=x onerror="window.hacked=1"> red'))).toBe(true);
    expect(textOf('deploy.logs.dropped')).toContain('3');

    const follows = watchParams(app, 'deploy.logs.follow');
    send(app, { followId, ended: 'timeout' });
    await waitFor('deploy.logs.ended.app');
    expect(textOf('deploy.logs.ended.app')).toContain('30 minutes');
    await click('deploy.logs.keepFollowing.app');
    await until(() => follows.length === 1);
    expect(follows[0]).toEqual({ ...staging, source: 'app' });
  });

  it('stops following when the tab closes', async () => {
    app = await showLogs();
    await until(() => lines().length > 0);
    const followId = await follow(app);
    const unfollows = watchParams(app, 'deploy.logs.unfollow');
    await showTab('releases');
    await until(() => unfollows.length === 1);
    expect(unfollows).toEqual([{ followId }]);
  });

  it('stops following a source the user hides, and words a refused follow', async () => {
    app = await showLogs();
    await until(() => lines().length > 0);
    const followId = await follow(app);
    const unfollows = watchParams(app, 'deploy.logs.unfollow');
    await click('deploy.logs.source.app');
    await until(() => unfollows.length === 1);
    expect(unfollows).toEqual([{ followId }]);

    // The window's other follows use up the limit: the next is refused, in words.
    for (let n = 0; n < DEPLOY_LOG_FOLLOWS_MAX; n++)
      await app.shell.core.client.deploy.logs.follow({ ...staging, source: 'app' });
    await click('deploy.logs.source.phpFpm');
    await until(() => textOf('deploy.logs.failure') === en.deploy.reason.followLimit);
  });

  it('keeps following through a deploy: each step that changes the target reloads nothing', async () => {
    // Review of #412, item 1: every deploy.run.changed gave the target a new object, and the view reloaded.
    app = await showLogs();
    await until(() => lines().length > 0);
    await follow(app);
    const unfollows = watchParams(app, 'deploy.logs.unfollow');
    const reads = watchParams(app, 'deploy.logs.read');
    const { runs } = await otherWindow(app).deploy.runs.list({ ...staging, limit: 1 });
    const targets = useTargetsStore();
    const shown = () => targets.targets.find((target) => target.environmentKey === 'staging');
    for (const state of ['running', 'succeeded'] as const) {
      const before = shown();
      app.mock.state.events.broadcast('deploy.run.changed', { run: { ...runs[0]!, state } });
      await until(() => shown() !== before);
    }
    await settle(100);
    expect(unfollows).toEqual([]);
    expect(reads).toEqual([]);
    expect(byTestId('deploy.logs.follow')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('holds one follow a source when Follow is pressed off and on before it answers, and hiding stops it', async () => {
    // Review of #412, item 2.
    app = await showLogs();
    await until(() => lines().length > 0);
    const followed = watchResults(app, 'deploy.logs.follow') as { followId: string }[];
    const unfollows = watchParams(app, 'deploy.logs.unfollow');
    const button = await waitFor('deploy.logs.follow');
    button.click();
    button.click();
    button.click();
    await until(() => followed.length === 2 && unfollows.length === 1);
    await until(() => lines().some((text) => text.includes('Order 1044 paid')));
    await settle(200);
    expect(unfollows).toEqual([{ followId: followed[1]!.followId }]);
    expect(lines().filter((text) => text.includes('Order 1044 paid'))).toHaveLength(1);
    await click('deploy.logs.source.app');
    await until(() => unfollows.length === 2);
    expect(unfollows[1]).toEqual({ followId: followed[0]!.followId });
  });

  it('reads one Server of several at a time: the migrate one first, then the one the picker chooses', async () => {
    // The picker the Environment tab shares (ServerPicker.vue, review of #412).
    const sources = watchParams((app = await mountDeploy({ environment: 'fleet' })), 'deploy.logs.sources');
    await showDeploy(app, 'deploy.target.fleet');
    await showTab('logs');
    await click('deploy.logs.segment.app');
    const select = (await waitFor('deploy.logs.server')) as HTMLSelectElement;
    const fleet = { projectId: PROJECT_IDS.shop, environmentKey: 'fleet' };
    await until(() => sources.length > 0);
    expect(sources).toEqual([{ ...fleet, serverId: SAVED_SERVER_IDS.web1 }]);
    expect([...select.options].map((option) => option.textContent?.trim())).toEqual([
      'web-1 (migrates)',
      'web-2',
    ]);
    select.value = SAVED_SERVER_IDS.web2;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => sources.length > 1);
    expect(sources.at(-1)).toEqual({ ...fleet, serverId: SAVED_SERVER_IDS.web2 });
  });

  it('shows no picker for an environment with one Server', async () => {
    app = await showLogs();
    expect(byTestId('deploy.logs.server')).toBeNull();
  });

  it('words a Server that isn’t linked, and gives the core’s words for a reason it has none for', async () => {
    // Review of #412, item 4.
    app = await mountDeploy();
    const { global } = app.shell.i18n;
    const i18n = { t: (key: string, values?: Record<string, unknown>) => global.t(key, values ?? {}) };
    const refused = (reason: string) =>
      failureText(suiteError('NOT_FOUND', 'The core’s own words.', { data: { reason } }), i18n);
    expect(refused('notLinked')).toBe(en.deploy.reason.notLinked);
    expect(refused('unsupportedOs')).toBe('The core’s own words.');
  });
});
