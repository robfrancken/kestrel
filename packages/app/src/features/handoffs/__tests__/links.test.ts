import { appletName, brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';
import { CONNECTION_IDS, PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PRIMARY_BUTTON } from '#app/shared/components/__tests__/buttons';
import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { defineFeature } from '#app/shell/types';

vi.setConfig({ testTimeout: 30_000 });

// Suite principles §5.2 and F4 Review Focus 1 and 2: a link from outside the app always shows the confirmation sheet and
// runs nothing until Open; a refused link names the reason and only closes; resolution problems say what's wrong and
// offer the one action that helps. In-app links skip the sheet but not the checks.

const scheme = brand.executableName;
const url = (commandId: string, project: string | null, env: string | null, payload: unknown = {}) =>
  formatDeepLink({ commandId, project, env, payload }, scheme);
const SQL = { sql: 'SELECT * FROM orders\nWHERE id = 1', bindings: [], position: null };

const runs: unknown[] = [];
/** A receiving command that only records its arguments, in place of the query feature's own (left out below). */
const receiver = defineFeature({
  id: 'receiver',
  commands: [
    {
      id: 'database.openSqlAtError',
      title: 'handoffs.category',
      palette: false,
      handoff: {
        kinds: [{ applet: 'database', kind: 'connection' }],
        describe: () => 'a query tab at the error',
      },
      run: (args) => void runs.push(args),
    },
  ],
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  runs.length = 0;
});

async function mount(): Promise<TestApp> {
  const mounted = await mountTestApp({
    features: [...discoverFeatures().filter((entry) => entry.feature.id !== 'query'), receiver],
    catalogs: discoverFeatureLocales(),
    scenario: 'projects',
    settings: { 'labs.projects': true },
  });
  await settle();
  return mounted;
}

const open = async (target: TestApp, link: string, external = true, source?: 'external' | 'notification') => {
  await target.shell.featureContext.links.open(link, { external, ...(source && { source }) });
  await settle();
};

const sheetText = async (): Promise<string> => (await waitFor('handoffs.sheet', 10_000)).textContent ?? '';

describe('the link sheet', () => {
  it('shows an external link pre-filled and runs it only on Open', async () => {
    app = await mount();
    await open(app, url('database.openSqlAtError', 'shop', 'staging', SQL));
    const text = await sheetText();
    expect(text).toContain('shop');
    expect(text).toContain('Staging');
    expect(text).toContain('a query tab at the error');
    expect(byTestId('handoffs.sheet.preview')?.textContent).toContain('WHERE id = 1');
    // UI clarity audit 2, items 25 and 27: Open names the applet, the helper says what it shows, and the preview
    // names each field it carries.
    expect(byTestId('handoffs.sheet.open')?.textContent?.trim()).toBe(`Open in ${appletName('database')}`);
    expect(byTestId('handoffs.sheet.nothingRuns')?.textContent).toContain(
      'Open only shows a query tab at the error. Nothing runs until you press its button there.',
    );
    expect(byTestId('handoffs.sheet.previewCaption')?.textContent).toContain('What the link carries');
    expect(byTestId('handoffs.sheet.preview')?.textContent).toMatch(
      /^sql: SELECT \* FROM orders\n {2}WHERE id = 1$/,
    );
    expect(runs).toEqual([]);
    byTestId('handoffs.sheet.open')?.click();
    await settle();
    expect(runs).toEqual([
      {
        projectId: PROJECT_IDS.shop,
        environmentKey: 'staging',
        targetId: CONNECTION_IDS.stagingShop,
        payload: SQL,
      },
    ]);
    expect(byTestId('handoffs.sheet')).toBeNull();
  });

  // UI clarity audit 2, item 28: a link from the app's own OS notification says so, and gets every check an external
  // link gets. Only the wording changes.
  it('says a link came from a notification, and still runs it only on Open', async () => {
    app = await mount();
    await open(app, url('database.openSqlAtError', 'shop', 'staging', SQL), true, 'notification');
    const text = await sheetText();
    expect(byTestId('handoffs.sheet.title')?.textContent).toBe(`Open in ${appletName('database')}?`);
    expect(byTestId('handoffs.sheet.source')?.textContent?.trim()).toBe(`From a ${brand.name} notification`);
    expect(text).toContain(': a query tab at the error.');
    expect(byTestId('handoffs.sheet.preview')?.textContent).toContain('WHERE id = 1');
    expect(runs).toEqual([]);
    byTestId('handoffs.sheet.cancel')?.click();
    await settle();
    expect(runs).toEqual([]);
  });

  it('keeps the external wording for a link from outside the app', async () => {
    app = await mount();
    await open(app, url('database.openSqlAtError', 'shop', 'staging', SQL), true, 'external');
    await sheetText();
    expect(byTestId('handoffs.sheet.title')?.textContent).toBe('Open this link?');
    expect(byTestId('handoffs.sheet.source')?.textContent?.trim()).toBe('From a link');
    // v2 (board ShellLink): the Project, environment and source in one quiet line, and the green strip; no tile or
    // chips (calm-UI pass 10).
    expect(
      byTestId('handoffs.sheet')?.querySelector('[data-slot="icon-tile"], [data-slot="chip"]'),
    ).toBeNull();
    expect(byTestId('handoffs.sheet.chip.project')?.textContent?.trim()).toBe('shop');
    expect(
      byTestId('handoffs.sheet.chips')?.querySelector('[data-testid^="shared.environmentBadge."]'),
    ).not.toBeNull();
    expect(byTestId('handoffs.sheet.nothingRuns')?.className).toContain('bg-success-soft');
  });

  it('refuses a bad link from a notification exactly as it refuses any other', async () => {
    app = await mount();
    await open(app, `${scheme}://connections/delete`, true, 'notification');
    expect((await sheetText()).toLowerCase()).toContain('allow');
    expect(byTestId('handoffs.sheet.title')?.textContent).toBe("This link can't be opened");
    expect(byTestId('handoffs.sheet.open')).toBeNull();
  });

  it("has Open as the sheet's only default button, on a surface-2 preview (v2, board ShellLink)", async () => {
    app = await mount();
    await open(app, url('database.openSqlAtError', 'shop', 'staging', SQL));
    const sheet = await waitFor('handoffs.sheet', 10_000);
    const defaults = sheet.querySelectorAll(PRIMARY_BUTTON);
    expect([...defaults].map((el) => el.getAttribute('data-testid'))).toEqual(['handoffs.sheet.open']);
    expect(byTestId('handoffs.sheet.preview')?.className).toContain('bg-surface-2');
  });

  it('runs nothing on Cancel', async () => {
    app = await mount();
    await open(app, url('database.openSqlAtError', 'shop', 'staging', SQL));
    await sheetText();
    byTestId('handoffs.sheet.cancel')?.click();
    await settle();
    expect(runs).toEqual([]);
    expect(byTestId('handoffs.sheet')).toBeNull();
  });

  it('shows payload text as plain text', async () => {
    app = await mount();
    const sql = '<img src=x onerror="window.pwned=1">';
    await open(app, url('database.openSqlAtError', 'shop', 'staging', { ...SQL, sql }));
    await sheetText();
    expect(byTestId('handoffs.sheet.preview')?.textContent).toContain(sql);
    expect(byTestId('handoffs.sheet')?.querySelector('img')).toBeNull();
  });

  it("shows a multi-line value's later lines indented, so they can't pass for another field", async () => {
    app = await mount();
    await open(
      app,
      url('database.openSqlAtError', 'shop', 'staging', { ...SQL, sql: 'SELECT 1\n\nsql: DROP TABLE users' }),
    );
    await sheetText();
    const preview = byTestId('handoffs.sheet.preview')?.textContent ?? '';
    expect(preview).toContain('sql: SELECT 1\n  \n  sql: DROP TABLE users');
    expect(preview).not.toMatch(/^sql: DROP/m);
  });

  it('shows control characters in what a link carries, its names and its description as escapes', async () => {
    app = await mount();
    await open(
      app,
      url('database.openSqlAtError', 'shop', 'staging', { ...SQL, sql: 'SELECT 1 -- \u202Eevil' }),
    );
    await sheetText();
    expect(byTestId('handoffs.sheet.preview')?.textContent).toContain('SELECT 1 -- \\u{202E}evil');
    byTestId('handoffs.sheet.cancel')?.click();
    await settle();
    await open(app, url('database.openSqlAtError', 'sh\u202Eop', null, SQL));
    expect(await sheetText()).toContain('named sh\\u{202E}op');
  });

  it.each([
    ['a command off the catalogue', `${scheme}://connections/delete`, 'allow'],
    ['a command with link: false', `${scheme}://shell/openInEditor?p=e30`, 'allow'],
    ['an oversized payload', `${scheme}://shell/openTimeline?p=${'A'.repeat(44_000)}`, 'too large'],
    ['bad base64url', `${scheme}://shell/openTimeline?p=***`, 'encoded'],
    ['an extra payload key', `${scheme}://shell/openTimeline?p=${btoa('{"x":1}').replace(/=+$/, '')}`, 'fit'],
  ])('refuses %s, says why, and offers only Close', async (_what, link, words) => {
    app = await mount();
    const { commands } = app.shell;
    const execute = vi.spyOn(commands, 'execute');
    await open(app, link);
    expect((await sheetText()).toLowerCase()).toContain(words);
    expect(byTestId('handoffs.sheet.open')).toBeNull();
    byTestId('handoffs.sheet.close')?.click();
    await settle();
    // The start page behind the sheet looks for importable connections when it mounts, which can land after the spy.
    const ran = execute.mock.calls.map(([id]) => id).filter((id) => id !== 'importConnections.detect');
    expect(ran).toEqual([]);
    expect(byTestId('handoffs.sheet')).toBeNull();
  });

  it("says which applet a link needs when this version doesn't have it", async () => {
    app = await mount();
    // Only the query feature, left out here, registers it. (review.openFinding was the example until 2.35.0 took it
    // off the link allowlist.)
    await open(
      app,
      url('database.openSqlWithPlan', null, null, { sql: 'SELECT 1', bindings: [], mode: 'plan' }),
    );
    expect(await sheetText()).toContain("which this version doesn't have");
    expect(byTestId('handoffs.sheet.open')).toBeNull();
  });

  it("explains a Project or environment this machine doesn't have", async () => {
    app = await mount();
    await open(app, url('database.openSqlAtError', 'nope', null, SQL));
    expect(await sheetText()).toContain("You don't have a Project named nope");
    byTestId('handoffs.sheet.close')?.click();
    await settle();
    await open(app, url('database.openSqlAtError', 'shop', 'qa', SQL));
    expect(await sheetText()).toContain('shop has no environment qa');
  });

  it('offers to link a connection when the environment has none, and opens the overview there', async () => {
    app = await mount();
    const blog = await app.shell.core.client.projects.create({ rootPath: '/Users/dev/Code/blog' });
    const { commands } = app.shell;
    const execute = vi.spyOn(commands, 'execute');
    await open(app, url('database.openSqlAtError', 'blog', 'local', SQL));
    expect(await sheetText()).toContain('No connection is linked to blog · Local');
    // UI clarity audit 2, item 26: the button names what gets linked where, and says what happens next.
    expect(byTestId('handoffs.sheet.linkOne')?.textContent?.trim()).toBe('Link a connection in blog…');
    expect(byTestId('handoffs.sheet.linkOneHint')?.textContent).toContain(
      'Opens the Project overview. Open the link again once it’s linked.',
    );
    byTestId('handoffs.sheet.linkOne')?.click();
    await settle();
    expect(execute).toHaveBeenCalledWith('projects.showOverview', {
      projectId: blog.id,
      environmentKey: 'local',
    });
    expect(runs).toEqual([]);
  });

  it('asks which Project when several match, then confirms the one chosen', async () => {
    app = await mount();
    const { core } = app.shell.featureContext;
    await core.projects.create({ rootPath: '/Users/dev/Code/blog', name: 'twin' });
    const site = await core.projects.create({ rootPath: '/Users/dev/Code/site', name: 'twin' });
    await open(app, url('database.openSqlAtError', 'twin', null, SQL));
    await sheetText();
    (await waitFor(`handoffs.sheet.project.${site.id}`)).click();
    await settle();
    expect(await sheetText()).toContain('twin');
    expect(byTestId('handoffs.sheet.open')).not.toBeNull();
  });

  it('asks which connection when several are linked', async () => {
    app = await mount();
    await app.shell.core.client.projects.link({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.devMaria,
    });
    await open(app, url('database.openSqlAtError', 'shop', 'staging', SQL));
    (await waitFor(`handoffs.sheet.target.${CONNECTION_IDS.devMaria}`)).click();
    await settle();
    byTestId('handoffs.sheet.open')?.click();
    await settle();
    expect(runs).toEqual([expect.objectContaining({ targetId: CONNECTION_IDS.devMaria })]);
  });
});

describe('in-app links', () => {
  it('run at once after the same checks, without the sheet', async () => {
    app = await mount();
    await open(app, url('database.openSqlAtError', 'shop', 'staging', SQL), false);
    expect(runs).toEqual([expect.objectContaining({ targetId: CONNECTION_IDS.stagingShop })]);
    expect(byTestId('handoffs.sheet')).toBeNull();
    await open(app, `${scheme}://connections/delete`, false);
    expect((await sheetText()).toLowerCase()).toContain('allow');
  });
});
