import { afterEach, describe, expect, it, vi } from 'vitest';

import { ref } from 'vue';

import queryFeature from '#app/applets/database/features/query/feature';
import { byTestId, mountTestApp, type TestApp } from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import type { QueryTab } from '#app/applets/database/features/query/composables/tab-controller';
import catalog from '#app/applets/database/features/query/locales/en.json';
import {
  CONNECTION_IDS,
  mountQuery,
  newTab,
  openAccepting,
  settle,
  until,
  waitFor,
} from '#app/applets/database/features/query/__tests__/helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// WP 5.9 plan Task F1b: the Plan sub-tab on the mock core. Its summary, the ANALYZE button, copy and export, the
// layout settings, the details of the selected step, the raw text and the truncation notice.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

/** A query tab on `connectionId` with its plan on show. */
async function planned(connectionId: string, analyze = false): Promise<QueryTab> {
  // happy-dom lays nothing out: the tree's virtualiser reads its scroller's size from offsetHeight.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  app = await mountQuery({ connectionId });
  app.shell.services.register('executionConfirm', { confirm: () => Promise.resolve(true) });
  const tab = await newTab(app, { sql: 'SELECT * FROM orders ORDER BY id' });
  expect(await tab.planFlow.explain({ analyze })).toBe('done');
  await waitFor('query.plan.root');
  return tab;
}

/** Opens a Reka dropdown menu: they open on pointerdown, not click. */
async function openMenu(testId: string): Promise<void> {
  const trigger = await waitFor(testId);
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  trigger.click();
  await settle(10);
}

/** The mounted app. */
function mounted(): TestApp {
  if (!app) throw new Error('No app');
  return app;
}

const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('the Plan sub-tab', () => {
  it('says in words how long it took, and where the time goes (UI-15)', async () => {
    await planned(CONNECTION_IDS.prodEu, true);
    expect(text('query.plan.summary')).toBe('Measured: 61.5 ms in total · 4 steps');
    expect(text('query.plan.notice')).toMatch(/^Most of the time \(\d+%\) goes to /);
    expect(document.querySelectorAll('[data-hottest="true"]')).toHaveLength(1);
  });

  it('says a plan without ANALYZE is an estimate, and names the full scan that costs most', async () => {
    await planned(CONNECTION_IDS.localSqlite);
    expect(text('query.plan.summary')).toContain(catalog.query.plan.summary.planned);
    expect(text('query.plan.notice')).toMatch(/reading every row of/);
  });

  it('offers ANALYZE only where the driver has it, and runs it on the shown statement', async () => {
    const tab = await planned(CONNECTION_IDS.prodEu);
    tab.setCursor({ offset: 0, selection: null });
    tab.setText('SELECT 1;\nSELECT * FROM orders ORDER BY id');
    (await waitFor('query.plan.toolbar.analyze')).click();
    await until(() => tab.plan.value?.status === 'done' && tab.plan.value.analyze);
    expect(tab.plan.value?.sql).toBe('SELECT * FROM orders ORDER BY id');
    app?.unmount();

    await planned(CONNECTION_IDS.localSqlite);
    expect(byTestId('query.plan.toolbar.analyze')).toBeNull();
  });

  it('says why ANALYZE is disabled while the tab runs a query, and drops the reason after', async () => {
    const tab = await planned(CONNECTION_IDS.prodEu);
    const reason = (): string | null => reasonOf('query.plan.toolbar.analyze');
    await waitFor('query.plan.toolbar.analyze');
    expect(reason()).toBeNull();
    tab.setText('-- mock:delay=5000\nSELECT 1 AS a;');
    void tab.flow.runAll();
    await until(() => tab.running.value);
    tab.flow.select('plan');
    await until(() => reason() === 'Wait for the query to finish');
    expect(inert('query.plan.toolbar.analyze')).toBe(true);
    await mounted().shell.commands.execute('query.cancel', { tabId: tab.id });
    await until(() => !tab.running.value);
    tab.flow.select('plan');
    await waitFor('query.plan.toolbar.analyze');
    expect(reason()).toBeNull();
    expect(inert('query.plan.toolbar.analyze')).toBe(false);
  });

  it('copies the plan as JSON', async () => {
    const tab = await planned(CONNECTION_IDS.localSqlite);
    const copied: string[] = [];
    vi.spyOn(mounted().shell.platform.clipboard, 'writeText').mockImplementation((value) => {
      copied.push(value);
      return Promise.resolve();
    });
    await openMenu('query.plan.toolbar.more');
    (await waitFor('query.plan.copy.json')).click();
    await until(() => copied.length === 1);
    expect(JSON.parse(copied[0] ?? '')).toEqual(tab.plan.value?.plan);
  });

  it('exports the plan as JSON through explain.export, to the path the save dialog gave', async () => {
    const tab = await planned(CONNECTION_IDS.localSqlite);
    const saveFile = vi.spyOn(mounted().shell.platform, 'saveFile').mockResolvedValue('/home/me/plan.json');
    await openMenu('query.plan.toolbar.more');
    (await waitFor('query.plan.export.json')).click();
    await until(() => app?.mock.state.files.has('/home/me/plan.json') === true);
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ grant: true }));
    expect(JSON.parse(app?.mock.state.files.get('/home/me/plan.json') ?? '')).toEqual(tab.plan.value?.plan);
  });

  it('writes the layout and width settings from its ··· menu', async () => {
    await planned(CONNECTION_IDS.localSqlite);
    await openMenu('query.plan.toolbar.more');
    (await waitFor('query.plan.toolbar.layout.flame')).click();
    await until(() => app?.shell.settings.get('explain.layout') === 'flame');
    await openMenu('query.plan.toolbar.more');
    (await waitFor('query.plan.toolbar.widthBy.cost')).click();
    await until(() => app?.shell.settings.get('explain.widthBy') === 'cost');
  });

  it('shows the selected step’s details, and the raw plan', async () => {
    const tab = await planned(CONNECTION_IDS.localSqlite);
    expect(text('query.plan.details')).toContain(tab.plan.value?.plan?.root.type ?? '?');
    (await waitFor('query.plan.row.n3')).click();
    await until(() => text('query.plan.details').includes('orders'));
    expect(byTestId('query.plan.details.highlight.seqScanLarge')).not.toBeNull();

    (await waitFor('query.plan.details.collapse')).click();
    await until(() => byTestId('query.plan.details') === null);
    (await waitFor('query.plan.details.expand')).click();
    await waitFor('query.plan.details');

    (await waitFor('query.plan.view.raw')).click();
    expect((await waitFor('query.plan.raw')).textContent).toContain('SCAN');
  });

  it('draws the flame graph in the flame layout, and selecting a rect shows its details', async () => {
    await planned(CONNECTION_IDS.localSqlite);
    expect(byTestId('query.plan.flame')).toBeNull();
    await openMenu('query.plan.toolbar.more');
    (await waitFor('query.plan.toolbar.layout.flame')).click();
    await waitFor('query.plan.flame');
    expect(byTestId('query.plan.tree')).toBeNull();
    (await waitFor('query.plan.flame.n3')).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await until(() => text('query.plan.details').includes('orders'));
  });

  it('shows statistics by step type and by table', async () => {
    await planned(CONNECTION_IDS.localSqlite);
    await openMenu('query.plan.toolbar.more');
    (await waitFor('query.plan.view.byType')).click();
    await waitFor('query.plan.stats.byType');
    expect(text('query.plan.stats.byType')).toContain('SEARCH');
    expect(byTestId('query.plan.toolbar.layout')).toBeNull();
    await openMenu('query.plan.toolbar.more');
    (await waitFor('query.plan.view.byTable')).click();
    await waitFor('query.plan.stats.byTable');
    const byTableText = text('query.plan.stats.byTable');
    expect(byTableText).toContain('orders');
    expect(byTableText).toContain('customers');
  });

  it('shows a notice for a truncated plan', async () => {
    const tab = await planned(CONNECTION_IDS.localSqlite);
    expect(byTestId('query.plan.truncated')).toBeNull();
    const state = tab.plan.value;
    if (!state?.plan) throw new Error('no plan');
    tab.plan.value = { ...state, plan: { ...state.plan, truncated: true } };
    expect((await waitFor('query.plan.truncated')).textContent).toContain(catalog.query.plan.truncated);
  });

  it('says why a plan failed, and that one was cancelled', async () => {
    const tab = await planned(CONNECTION_IDS.localSqlite);
    tab.plan.value = {
      status: 'failed',
      sql: 'SELECT 1',
      sqlOffset: 0,
      analyze: false,
      plan: null,
      error: { code: 'QUERY_ERROR', message: 'syntax error', retryable: false },
    };
    expect((await waitFor('query.plan.error')).textContent).toContain('syntax error');
    tab.plan.value = { ...tab.plan.value, status: 'cancelled', error: null };
    expect((await waitFor('query.plan.cancelled')).textContent).toContain(catalog.query.plan.cancelled);
  });
});

// WP 5.17 PR 8 (AI-7): the plan toolbar's Why is this slow? runs the assistant's command, and shows only while the
// command is enabled (never while AI is off). The assistant is a stand-in here: features never import each other.
describe('Why is this slow?', () => {
  it('shows only while ai.explainPlan is enabled, and runs it', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    const aiOn = ref(false);
    const run = vi.fn();
    const standIn = defineFeature({
      id: 'ai-stand-in',
      commands: [{ id: 'ai.explainPlan', title: 'query.plan.toolbar.whySlow', when: () => aiOn.value, run }],
    });
    app = await mountTestApp({
      features: [
        { feature: queryFeature, applet: 'database' },
        { feature: standIn, applet: 'database' },
      ],
      catalogs: [catalog],
    });
    await openAccepting(app, CONNECTION_IDS.localSqlite);
    app.shell.services.register('executionConfirm', { confirm: () => Promise.resolve(true) });
    const tab = await newTab(app, { sql: 'SELECT * FROM orders ORDER BY id' });
    expect(await tab.planFlow.explain({ analyze: false })).toBe('done');
    await waitFor('query.plan.root');
    expect(byTestId('query.plan.toolbar.whySlow')).toBeNull();
    aiOn.value = true;
    const button = await waitFor('query.plan.toolbar.whySlow');
    expect(button.textContent).toContain(catalog.query.plan.toolbar.whySlow);
    button.click();
    await until(() => run.mock.calls.length === 1);
    aiOn.value = false;
    await settle(20);
    expect(byTestId('query.plan.toolbar.whySlow')).toBeNull();
  });
});
