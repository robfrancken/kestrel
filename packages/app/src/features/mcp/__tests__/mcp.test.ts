import { withBrand } from '@suite/brand';
import {
  DEFAULT_SAFETY_LADDER,
  MCP_REASONS,
  suiteError,
  type McpAccess,
  type McpActivity,
  type McpStatus,
} from '@suite/contracts';
import { createMockCoreClient } from '@suite/mock-core/testing';
import type { CoreClient } from '@suite/rpc';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effectScope } from 'vue';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  renderBefore,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import ConnectionAccess from '../components/ConnectionAccess.vue';
import { addActivity, ACTIVITY_SHOWN } from '../composables/activity';
import { useAgents } from '../composables/agents';
import { groupConnections, type ConnectionRow } from '../composables/connections';
import catalog from '../locales/en.json';

// Settings → Agents (WP 5.18 plan §3.8, MCP-2, MCP-6, MCP-8): the bridge's switch and clients, the setup snippets,
// each connection's opt-in (typed for a protected one, again once one becomes protected), the readable sources, the
// token, the limits and the activity log, on the mock core.

// The section tests mount every feature there is and load the section lazily: in a busy full run that takes longer
// than Vitest's 5 s default and the harness's 2 s wait (as the Network tests do).
vi.setConfig({ testTimeout: 60_000 });
const WAIT_MS = 20_000;

const AT = '2026-10-29T09:00:00.000Z';
const t = catalog.mcp;

const access = (connectionId: string, extra: Partial<McpAccess> = {}): McpAccess => ({
  connectionId,
  read: true,
  writes: false,
  needsConfirm: false,
  updatedAt: AT,
  ...extra,
});

const connection = (id: string, name: string, environment: 'local' | 'staging' | 'production') => ({
  id,
  name,
  environment,
  preConnect: null,
});

describe('groupConnections', () => {
  const shop = { id: 'p-shop', name: 'shop', environments: [] };
  const blog = { id: 'p-blog', name: 'blog', environments: [] };

  it('groups by Project in the given order, then No Project, names sorted, each with its access', () => {
    const groups = groupConnections({
      connections: [
        connection('c-b', 'b-local', 'local'),
        connection('c-a', 'a-local', 'local'),
        connection('c-x', 'x-alone', 'local'),
        connection('c-blog', 'blog-db', 'local'),
      ],
      projects: [shop, blog],
      links: [
        { projectId: 'p-shop', environmentTag: 'local', protected: false, connectionId: 'c-b' },
        { projectId: 'p-shop', environmentTag: 'local', protected: false, connectionId: 'c-a' },
        { projectId: 'p-blog', environmentTag: 'local', protected: false, connectionId: 'c-blog' },
      ],
      protectedTags: new Set(),
      access: [access('c-a')],
    });
    expect(groups.map((g) => [g.project?.name ?? null, g.rows.map((r) => r.name)])).toEqual([
      ['shop', ['a-local', 'b-local']],
      ['blog', ['blog-db']],
      [null, ['x-alone']],
    ]);
    expect(groups[0]?.rows.map((r) => r.access?.read ?? false)).toEqual([true, false]);
  });

  it('protects a connection by its own tag or by any environment it is linked to', () => {
    const groups = groupConnections({
      connections: [
        connection('c-prod', 'prod', 'production'),
        connection('c-linked', 'linked', 'local'),
        connection('c-free', 'free', 'local'),
      ],
      projects: [shop, blog],
      links: [
        { projectId: 'p-shop', environmentTag: 'local', protected: false, connectionId: 'c-linked' },
        { projectId: 'p-blog', environmentTag: 'staging', protected: false, connectionId: 'c-linked' },
      ],
      protectedTags: new Set(),
      access: [],
    });
    expect(groups.flatMap((g) => g.rows.map((r) => [r.name, r.protected]))).toEqual([
      ['linked', true],
      ['free', false],
      ['prod', true],
    ]);
    // A connection linked to two Projects is listed once, under the first.
    expect(groups.map((g) => g.project?.id ?? null)).toEqual(['p-shop', null]);
  });

  it('protects as the core does: by tag even with production lowered, by its policy, and by a linked policy', () => {
    const groups = groupConnections({
      connections: [
        // Production's execute rung lowered to allow: still protected by its tag (review of #430).
        connection('c-lowered', 'lowered', 'production'),
        // Its own tag's effective policy is protected.
        connection('c-policy', 'policy', 'local'),
        // A linked environment whose effective policy is protected (a team floor, say).
        connection('c-floor', 'floor', 'local'),
        connection('c-staged', 'staged', 'staging'),
      ],
      projects: [shop],
      links: [{ projectId: 'p-shop', environmentTag: 'testing', protected: true, connectionId: 'c-floor' }],
      protectedTags: new Set(['local'] as const),
      access: [],
    }).flatMap((g) => g.rows);
    const byName = Object.fromEntries(groups.map((r) => [r.name, r.protected]));
    expect(byName).toEqual({ lowered: true, policy: true, floor: true, staged: true });

    const plain = groupConnections({
      connections: [connection('c-free', 'free', 'local')],
      projects: [shop],
      links: [{ projectId: 'p-shop', environmentTag: 'testing', protected: false, connectionId: 'c-free' }],
      protectedTags: new Set(['development'] as const),
      access: [],
    });
    expect(plain[0]?.rows[0]?.protected).toBe(false);
  });

  it('notes a pre-connect command', () => {
    const groups = groupConnections({
      connections: [
        {
          ...connection('c-cmd', 'cmd', 'local'),
          preConnect: { command: 'op', args: [], env: {}, cwd: null, output: 'password', timeoutSeconds: 30 },
        },
      ],
      projects: [],
      links: [],
      protectedTags: new Set(),
      access: [],
    });
    expect(groups[0]?.rows[0]?.preConnect).toBe(true);
  });
});

describe('the activity log’s reasons', () => {
  it('has a label for every MCP refusal reason', () => {
    expect(Object.keys(t.reason).sort()).toEqual([...MCP_REASONS].sort());
  });
});

describe('addActivity', () => {
  const call = (n: number): McpActivity => ({
    id: `a${n}`,
    at: AT,
    agent: 'claude-code',
    projectId: null,
    tool: 'run_query',
    target: 'shop-dev',
    status: 'ok',
    reason: null,
    ms: n,
  });

  it('puts the newest first, keeps the last 100 and ignores a call it already has', () => {
    let list: McpActivity[] = [];
    for (let n = 0; n < ACTIVITY_SHOWN + 5; n++) list = addActivity(list, call(n));
    list = addActivity(list, call(ACTIVITY_SHOWN + 4));
    expect(ACTIVITY_SHOWN).toBe(100);
    expect(list).toHaveLength(100);
    expect(list[0]?.id).toBe(`a${ACTIVITY_SHOWN + 4}`);
    expect(list.at(-1)?.id).toBe('a5');
  });
});

/** `core` with `mcp.snippets` answering as the real core does until WP 5.18 PR 5: UNSUPPORTED. */
function withoutSnippets(core: CoreClient): CoreClient {
  const unsupported = () => Promise.reject(suiteError('UNSUPPORTED', 'Not implemented yet (WP 5.18)'));
  const mcp = new Proxy(core.mcp, {
    get: (target, key): unknown => (key === 'snippets' ? unsupported : Reflect.get(target, key)),
  });
  return new Proxy(core, {
    get: (target, key): unknown => (key === 'mcp' ? mcp : Reflect.get(target, key)),
  });
}

describe('useAgents', () => {
  it('loads against a core that has no snippets yet, with none to show', async () => {
    setActivePinia(createPinia());
    const scope = effectScope();
    const agents = scope.run(() =>
      useAgents(withoutSnippets(createMockCoreClient({ scenario: 'projects' }))),
    )!;
    await agents.load();
    expect(agents.error.value).toBeNull();
    expect(agents.status.value?.enabled).toBe(false);
    expect(agents.snippets.value).toEqual([]);
    expect(agents.groups.value.length).toBeGreaterThan(0);
    scope.stop();
  });
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app?.el.remove();
  app = null;
});

const { prodEu: PROD, stagingShop: STAGING, devMaria: DEV, localSqlite: LOCAL } = CONNECTION_IDS;

async function until(check: () => boolean, what: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < WAIT_MS && !check()) await settle(10);
  expect(check(), what).toBe(true);
}

/** Settings → Agents on the `projects` scenario: shop links local.sqlite, staging-shop and prod-eu; dev-maria is free. */
async function openAgents(): Promise<TestApp> {
  app = await mountTestApp({
    scenario: 'projects',
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
  });
  await app.shell.commands.execute('settings.open', { section: 'mcp' });
  await waitFor('mcp.section', WAIT_MS);
  await until(() => byTestId(`mcp.connection.${DEV}`) !== null, 'the connections load');
  return app;
}

const text = (id: string): string => byTestId(id)?.textContent ?? '';
const click = async (id: string): Promise<void> => {
  const el = byTestId(id);
  expect(el, id).not.toBeNull();
  el!.click();
  await settle(20);
};
const type = async (id: string, value: string): Promise<void> => {
  const input = byTestId(id) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(20);
};
const disabled = (id: string): boolean => byTestId(id)?.hasAttribute('disabled') === true;
const accessOf = async (id: string): Promise<McpAccess | undefined> =>
  (await app!.mock.createClient().mcp.access.list()).find((a) => a.connectionId === id);

describe('Settings → Agents', () => {
  it('turns the bridge on and off, saying whether it listens', async () => {
    const opened = await openAgents();
    expect(text('mcp.bridge.status')).toContain(t.bridge.off);
    await click('mcp.bridge.switch');
    await until(() => text('mcp.bridge.status').includes(t.bridge.listening), 'listening');
    expect((await opened.mock.createClient().mcp.status()).enabled).toBe(true);
    await click('mcp.bridge.switch');
    await until(() => text('mcp.bridge.status').includes(t.bridge.off), 'off again');
  });

  it('says Not running while the switch is on and the bridge isn’t listening', async () => {
    const opened = await openAgents();
    const status = await opened.mock.createClient().mcp.status();
    opened.mock.state.events.broadcast('mcp.changed', {
      ...status,
      enabled: true,
      listening: false,
    } satisfies McpStatus);
    await until(() => text('mcp.bridge.status').includes(t.bridge.notRunning), 'Not running');
  });

  it('offers Rotate token only while the bridge listens', async () => {
    await openAgents();
    expect(disabled('mcp.rotate')).toBe(true);
    await click('mcp.bridge.switch');
    await until(() => text('mcp.bridge.status').includes(t.bridge.listening), 'listening');
    expect(disabled('mcp.rotate')).toBe(false);
  });

  it('protects a connection whose own policy is protected, as the core does', async () => {
    app = await mountTestApp({
      scenario: 'projects',
      features: discoverFeatures(),
      catalogs: discoverFeatureLocales(),
      settings: {
        'safety.ladder': {
          ...DEFAULT_SAFETY_LADDER,
          development: { ...DEFAULT_SAFETY_LADDER.development, execute: 'confirm' },
        },
      },
    });
    await app.shell.commands.execute('settings.open', { section: 'mcp' });
    await until(() => byTestId(`mcp.connection.${DEV}`) !== null, 'the connections load');
    expect(disabled(`mcp.connection.${DEV}.writes`)).toBe(true);
    expect(text(`mcp.connection.${DEV}.writesReason`)).toBe(t.connections.writesProtected);
  });

  it('reads the connections again when one is saved or the bridge changes', async () => {
    const opened = await openAgents();
    const dev = opened.mock.state.connections.get(DEV)!;
    dev.name = 'dev-maria-renamed';
    opened.shell.connections.upsert({ ...dev });
    await until(() => text(`mcp.connection.${DEV}`).includes('dev-maria-renamed'), 'the new name');

    dev.name = 'dev-maria-again';
    const status = await opened.mock.createClient().mcp.status();
    opened.mock.state.events.broadcast('mcp.changed', status);
    await until(() => text(`mcp.connection.${DEV}`).includes('dev-maria-again'), 'read again on mcp.changed');
  });

  it('groups connections by Project, and disables Writes on staging and production with the reason', async () => {
    await openAgents();
    const groups = [...document.querySelectorAll<HTMLElement>('[data-testid^="mcp.connections.group."]')];
    expect(groups.map((g) => g.querySelector('h5')?.textContent?.trim())).toEqual(
      expect.arrayContaining(['shop', t.connections.noProject]),
    );
    for (const id of [PROD, STAGING]) {
      expect(disabled(`mcp.connection.${id}.writes`), id).toBe(true);
      expect(text(`mcp.connection.${id}.writesReason`)).toBe(t.connections.writesProtected);
    }
    // Writes need Read first; no reason beside it.
    expect(disabled(`mcp.connection.${LOCAL}.writes`)).toBe(true);
    expect(byTestId(`mcp.connection.${LOCAL}.writesReason`)).toBeNull();
  });

  it('opts in a local connection through the dialog, which says where the data goes, then allows Writes', async () => {
    await openAgents();
    await click(`mcp.connection.${DEV}.read`);
    await waitFor('mcp.optIn.dialog', WAIT_MS);
    expect(text('mcp.optIn.provider')).toContain(t.provider);
    expect(byTestId('mcp.optIn.typedName')).toBeNull();
    expect(byTestId('mcp.optIn.trifecta')).toBeNull();
    await click('mcp.optIn.confirm');
    await until(() => byTestId('mcp.optIn.dialog') === null, 'the dialog closes');
    expect(await accessOf(DEV)).toMatchObject({ read: true, writes: false });
    await until(() => !disabled(`mcp.connection.${DEV}.writes`), 'Writes can be turned on');
    await click(`mcp.connection.${DEV}.writes`);
    await until(() => byTestId(`mcp.connection.${DEV}.writes`)?.getAttribute('data-state') === 'checked', '');
    expect(await accessOf(DEV)).toMatchObject({ read: true, writes: true });
  });

  it('asks for a protected connection’s name, refusing a wrong one, with the trifecta warning', async () => {
    await openAgents();
    await click(`mcp.connection.${PROD}.read`);
    await waitFor('mcp.optIn.dialog', WAIT_MS);
    expect(text('mcp.optIn.provider')).toContain(t.provider);
    expect(text('mcp.optIn.trifecta')).toBe(t.optIn.trifecta);
    expect(text('mcp.optIn.readOnlyUser')).toBe(t.optIn.readOnlyUser);
    expect(disabled('mcp.optIn.confirm')).toBe(true);
    await type('mcp.optIn.typedName', 'prod-e');
    expect(disabled('mcp.optIn.confirm')).toBe(true);
    await click('mcp.optIn.confirm');
    expect(await accessOf(PROD)).toBeUndefined();
    await type('mcp.optIn.typedName', 'prod-eu');
    expect(disabled('mcp.optIn.confirm')).toBe(false);
    await click('mcp.optIn.confirm');
    await until(() => byTestId('mcp.optIn.dialog') === null, 'the dialog closes');
    expect(await accessOf(PROD)).toMatchObject({ read: true, writes: false, needsConfirm: false });
  });

  it('cancelling the dialog leaves the connection off', async () => {
    await openAgents();
    await click(`mcp.connection.${DEV}.read`);
    await waitFor('mcp.optIn.dialog', WAIT_MS);
    await click('mcp.optIn.cancel');
    await until(() => byTestId('mcp.optIn.dialog') === null, 'the dialog closes');
    expect(await accessOf(DEV)).toBeUndefined();
    expect(byTestId(`mcp.connection.${DEV}.read`)?.getAttribute('data-state')).toBe('unchecked');
  });

  it('shows the pre-connect note when the connection runs a command first', async () => {
    const opened = await openAgents();
    opened.mock.state.connections.get(DEV)!.preConnect = {
      command: 'op',
      args: ['read'],
      env: {},
      cwd: null,
      output: 'password',
      timeoutSeconds: 30,
    };
    // The list is read again when a Project changes.
    const shop = (await opened.mock.createClient().projects.list()).find((p) => p.name === 'shop');
    opened.mock.state.events.broadcast('projects.changed', { projectId: shop!.id, reason: 'record' });
    await settle(50);
    await click(`mcp.connection.${DEV}.read`);
    await waitFor('mcp.optIn.dialog', WAIT_MS);
    expect(text('mcp.optIn.preConnect')).toBe(withBrand(t.optIn.preConnect));
  });

  it('shows Confirm again once an opted-in connection becomes protected, and confirms it with the name', async () => {
    const opened = await openAgents();
    const client = opened.mock.createClient();
    await client.mcp.access.set({ connectionId: DEV, read: true, writes: false });
    const shop = (await client.projects.list()).find((p) => p.name === 'shop');
    await client.projects.link({
      projectId: shop!.id,
      environmentKey: 'production',
      applet: 'database',
      kind: 'connection',
      targetId: DEV,
    });
    await until(() => byTestId(`mcp.connection.${DEV}.confirmAgain`) !== null, 'Confirm again shows');
    expect(byTestId(`mcp.connection.${DEV}.read`)).toBeNull();
    await click(`mcp.connection.${DEV}.confirmAgain`);
    await waitFor('mcp.optIn.dialog', WAIT_MS);
    expect(text('mcp.optIn.again')).toContain('dev-maria');
    await type('mcp.optIn.typedName', 'dev-maria');
    await click('mcp.optIn.confirm');
    await until(() => byTestId(`mcp.connection.${DEV}.read`) !== null, 'the switches are back');
    expect(await accessOf(DEV)).toMatchObject({ read: true, needsConfirm: false });
  });

  it('always asks for the name to confirm again, even where the list sees no protection', async () => {
    app = await mountTestApp({ features: discoverFeatures(), catalogs: discoverFeatureLocales() });
    const setAccess = vi.fn().mockResolvedValue(undefined);
    const row: ConnectionRow = {
      id: 'c-again',
      name: 'dev-db',
      environment: 'local',
      protected: false,
      preConnect: false,
      access: access('c-again', { needsConfirm: true }),
    };
    const off = renderBefore(app, ConnectionAccess, { groups: [{ project: null, rows: [row] }], setAccess });
    try {
      await click('mcp.connection.c-again.confirmAgain');
      await waitFor('mcp.optIn.dialog', WAIT_MS);
      expect(byTestId('mcp.optIn.typedName')).not.toBeNull();
      expect(disabled('mcp.optIn.confirm')).toBe(true);
      await type('mcp.optIn.typedName', 'dev-db');
      await click('mcp.optIn.confirm');
      expect(setAccess).toHaveBeenCalledWith({
        connectionId: 'c-again',
        read: true,
        writes: false,
        confirmName: 'dev-db',
      });
    } finally {
      off();
    }
  });

  it('says on each source what it exposes and where the data goes, and turns it on', async () => {
    const opened = await openAgents();
    for (const source of ['findings', 'requests', 'deploys'] as const) {
      const description = text(`mcp.source.${source}.description`);
      expect(description, source).toContain(t.provider);
      expect(description.includes(t.sources.notOptedIn), source).toBe(source !== 'deploys');
      expect(byTestId(`mcp.source.${source}`)?.getAttribute('data-state')).toBe('unchecked');
    }
    await click('mcp.source.findings');
    await until(() => byTestId('mcp.source.findings')?.getAttribute('data-state') === 'checked', '');
    expect((await opened.mock.createClient().mcp.status()).sources).toEqual({
      findings: true,
      requests: false,
      deploys: false,
    });
  });

  it('copies a snippet, which holds no token, and says to move a temporary copy first', async () => {
    const opened = await openAgents();
    const writeText = vi
      .spyOn(opened.shell.featureContext.platform.clipboard, 'writeText')
      .mockResolvedValue(undefined);
    const [claude] = await opened.mock.createClient().mcp.snippets();
    expect(text('mcp.snippets.text.claudeCode')).toBe(claude!.text);
    await click('mcp.snippets.copy.claudeCode');
    expect(writeText).toHaveBeenCalledWith(claude!.text);
    expect(claude!.text).not.toMatch(/token|bridge\.json/i);
    if (opened.shell.featureContext.platform.platform !== 'win32')
      expect(text('mcp.snippets.hint.claudeCode')).toBe(t.snippets.command);

    const status = await opened.mock.createClient().mcp.status();
    opened.mock.state.events.broadcast('mcp.changed', {
      ...status,
      launcher: { ...status.launcher!, temporary: true },
    } satisfies McpStatus);
    await until(() => byTestId('mcp.snippets.temporary') !== null, 'the temporary note');
    expect(text('mcp.snippets.temporary')).toBe(withBrand(t.snippets.temporary));
    expect(byTestId('mcp.snippets.copy.claudeCode')).toBeNull();
  });

  // Review of #434, item 2: on Windows the core writes the command for PowerShell, and the hint says so.
  it('says where to run the command: PowerShell on Windows', async () => {
    app = await mountTestApp({
      scenario: 'projects',
      features: discoverFeatures(),
      catalogs: discoverFeatureLocales(),
    });
    app.shell.featureContext.platform.platform = 'win32';
    await app.shell.commands.execute('settings.open', { section: 'mcp' });
    await until(() => byTestId('mcp.snippets.hint.claudeCode') !== null, 'the snippets');
    expect(text('mcp.snippets.hint.claudeCode')).toBe(t.snippets.powershell);
  });

  it('lists connected agents and follows the activity, as text', async () => {
    const opened = await openAgents();
    expect(byTestId('mcp.activity.empty')).not.toBeNull();
    const status = await opened.mock.createClient().mcp.status();
    opened.mock.state.events.broadcast('mcp.changed', {
      ...status,
      enabled: true,
      listening: true,
      clients: [
        {
          name: '<img src=x>',
          version: '1.0',
          project: { id: 'p', name: 'shop' },
          connectedAt: AT,
        },
      ],
    } satisfies McpStatus);
    await until(() => byTestId('mcp.client') !== null, 'the client shows');
    expect(text('mcp.client')).toContain('<img src=x>');
    expect(text('mcp.client')).toContain('shop');
    expect(byTestId('mcp.client')?.querySelector('img')).toBeNull();

    const call = (id: string, extra: Partial<McpActivity>): McpActivity => ({
      id,
      at: AT,
      agent: 'claude-code',
      projectId: null,
      tool: 'run_query',
      target: 'local.sqlite',
      status: 'ok',
      reason: null,
      ms: 12,
      ...extra,
    });
    opened.mock.state.events.broadcast('mcp.activity', call('a1', {}));
    opened.mock.state.events.broadcast(
      'mcp.activity',
      call('a2', { tool: 'run_write', status: 'refused', reason: 'protectedEnvironment', target: 'prod-eu' }),
    );
    await until(() => document.querySelectorAll('[data-testid="mcp.activity.row"]').length === 2, 'two rows');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-testid="mcp.activity.row"]')];
    expect(rows[0]?.textContent).toContain('run_write');
    expect(rows[0]?.textContent).toContain('prod-eu');
    expect(rows[0]?.textContent).toContain(t.status.refused);
    expect(rows[0]?.textContent).toContain(t.reason.protectedEnvironment);
    expect(rows[1]?.textContent).toContain('run_query');
    expect(rows[1]?.textContent).toContain(t.status.ok);
  });

  it('rotates the token and edits the limits', async () => {
    const opened = await openAgents();
    await click('mcp.bridge.switch');
    await until(() => !disabled('mcp.rotate'), 'Rotate token while listening');
    await click('mcp.rotate');
    await until(() => document.body.textContent?.includes(t.rotated) === true, 'the toast');
    const rows = byTestId('mcp.limits.maxRows') as HTMLInputElement;
    expect(rows.closest('[data-setting-key="mcp.maxRows"]')).not.toBeNull();
    expect(
      byTestId('mcp.limits.timeoutSeconds')?.closest('[data-setting-key="mcp.timeoutSeconds"]'),
    ).not.toBeNull();
    rows.value = '250';
    rows.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => opened.shell.settings.settings['mcp.maxRows'] === 250, 'the setting changes');
    rows.value = '9000';
    rows.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => byTestId('mcp.limits.maxRows.error') !== null, 'an inline error');
    expect(opened.shell.settings.settings['mcp.maxRows']).toBe(250);
    // #448 (2.42.0): the most rows one agent write may change.
    const writes = byTestId('mcp.limits.writeRowsMax') as HTMLInputElement;
    expect(writes.closest('[data-setting-key="mcp.writeRowsMax"]')).not.toBeNull();
    expect(writes.value).toBe('1000');
    writes.value = '50';
    writes.dispatchEvent(new Event('change', { bubbles: true }));
    await until(() => opened.shell.settings.settings['mcp.writeRowsMax'] === 50, 'the write cap changes');
  });
});
