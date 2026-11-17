import type { SuiteError } from '@suite/contracts';
import type { EditorSuggestion, SuggestionChoice } from '@suite/sql-editor';
import type { RpcMessage } from '@suite/rpc';
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import type { QueryEditorHandle } from '#app/shell/types';
import { SHELL_KEY } from '#app/shell/use-shell';
import AnswerText from '../components/AnswerText.vue';
import { useAssistant } from '../composables/assistant';
import feature from '../feature';
import catalog from '../locales/en.json';
import { inert, off, reasonOf } from '#app/shell/__tests__/tooltip';

// WP 5.17 PR 7 (AI-5 to AI-9) on the mock's `ai` scenario, against a stand-in for the query tab (features never
// import each other, so the query feature isn't here; the browser spec drives a real one): Ask shows the context
// before the first send and the SQL as a suggestion, and runs nothing; Retry and Cancel; Explain splits its answer
// into sections; Fix proposes a diff over the failed statement; the commands are hidden while AI is off and explain
// why they are blocked; answers and the context render as text only.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await settle(10);
  }
}

async function mountAssistant(scenario: 'ai' | 'default' = 'ai'): Promise<TestApp> {
  const mounted = await mountTestApp({
    features: [{ feature, applet: 'database' }],
    catalogs: [catalog],
    scenario,
  });
  // The assistant's commands act on a query tab.
  mounted.shell.context.set('tab.type', 'query');
  if (scenario === 'ai') await until(() => useAssistant()?.enabled() === true);
  return mounted;
}

const assistant = () => {
  const value = useAssistant();
  if (!value) throw new Error('No assistant');
  return value;
};

/** Every request the window sends for a core method, by its params. */
function watchRequests(a: TestApp, method: string): Record<string, unknown>[] {
  const seen: Record<string, unknown>[] = [];
  const transport = a.transport();
  const send = transport.send.bind(transport);
  transport.send = (message: RpcMessage) => {
    if (message.t === 'req' && message.method === method)
      seen.push(message.params as Record<string, unknown>);
    send(message);
  };
  return seen;
}

interface StandIn {
  handle: QueryEditorHandle;
  /** Suggestions shown, newest last, each with the way to answer it. */
  suggestions: { suggestion: EditorSuggestion; answer(choice: SuggestionChoice): void }[];
}

/** A query tab on screen for the `queryEditor` service: no real editor, every call recorded. */
function standIn(a: TestApp, parts: Partial<QueryEditorHandle> = {}): StandIn {
  const suggestions: StandIn['suggestions'] = [];
  let showing = false;
  const handle: QueryEditorHandle = {
    tabId: 'tab-1',
    connectionId: CONNECTION_IDS.localSqlite,
    database: null,
    schema: null,
    dialect: 'sqlite',
    selection: () => ({ from: 9, to: 9, text: '' }),
    statementAt: () => null,
    failed: () => null,
    plan: () => null,
    editor: {
      showSuggestion: (suggestion) =>
        new Promise((resolve) => {
          showing = true;
          suggestions.push({
            suggestion,
            answer(choice) {
              showing = false;
              resolve(choice);
            },
          });
        }),
      suggestionShowing: () => showing,
      cursorCoords: () => ({ left: 120, top: 320, bottom: 336 }),
      focus: vi.fn(),
    },
    ...parts,
  };
  a.shell.services.register('queryEditor', {
    byTab: (tabId) => (tabId === handle.tabId ? handle : null),
    active: () => handle,
  });
  return { handle, suggestions };
}

/**
 * Sends the Explain request a command started, answering the context dialog when it shows. The command reaches the
 * assistant after an await, so until then there is no Explain at all: wait for one that is past preparing.
 */
async function sendExplain(): Promise<void> {
  await until(() => {
    const explaining = assistant().explain.value;
    return assistant().review.value !== null || (explaining !== null && explaining.phase !== 'preparing');
  });
  assistant().review.value?.answer(true);
}

/** Sends the open box, answering the context dialog with `send` when it shows. */
async function sendBox(send = true): Promise<void> {
  const sent = assistant().sendAsk();
  await until(() => assistant().review.value !== null || assistant().ask.value?.phase !== 'preparing');
  assistant().review.value?.answer(send);
  await until(
    () => assistant().ask.value === null || !['preparing', 'writing'].includes(assistant().ask.value!.phase),
  );
  void sent;
}

describe('the AI assistant (WP 5.17)', () => {
  it('is hidden while AI is off', async () => {
    app = await mountAssistant('default');
    await settle(20);
    expect(app.shell.commands.enabled('ai.ask')).toBe(false);
    expect(app.shell.commands.enabled('ai.explainQuery')).toBe(false);
    expect(app.shell.commands.enabled('ai.fixError')).toBe(false);
    expect(app.shell.commands.enabled('ai.explainPlan')).toBe(false);
  });

  it('shows once AI is on, on a query tab only', async () => {
    app = await mountAssistant();
    expect(app.shell.commands.enabled('ai.ask')).toBe(true);
    expect(app.shell.commands.enabled('ai.explainPlan')).toBe(true);
    app.shell.context.set('tab.type', 'table');
    expect(app.shell.commands.enabled('ai.ask')).toBe(false);
    expect(app.shell.commands.enabled('ai.explainPlan')).toBe(false);
  });

  it('Ask shows the context before the first send, then the SQL as a suggestion, and runs nothing', async () => {
    app = await mountAssistant();
    const { suggestions } = standIn(app);
    const runs = watchRequests(app, 'query.run');
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    await waitFor('aiAssistant.ask');
    expect(assistant().ask.value?.phase).toBe('editing');
    // The Ask box's heading is just its words (UI design pass "Icon tiles"), and Cancel is secondary.
    expect(byTestId('aiAssistant.ask')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(byTestId('aiAssistant.ask.cancel')?.getAttribute('data-variant')).toBe('secondary');
    assistant().setPrompt('customers with two orders');
    const sent = assistant().sendAsk();
    await until(() => assistant().review.value !== null);
    const review = assistant().review.value!;
    expect(review.mode).toBe('send');
    expect(review.preview.user).toContain('customers with two orders');
    expect((await waitFor('aiAssistant.context.user')).textContent).toBe(review.preview.user);
    // UI-27 (board NebAISent): no icon tile (UI design pass "Icon tiles"), the parts as badges, and "No passwords".
    const dialog = byTestId('aiAssistant.context.dialog');
    expect(dialog?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(
      dialog
        ?.querySelector('[data-testid="aiAssistant.context.parts"] [data-tone="success"]')
        ?.textContent?.trim(),
    ).toBe('No passwords');
    review.answer(true);
    await until(() => suggestions.length === 1);
    expect(suggestions[0]?.suggestion).toEqual({
      from: 9,
      to: 9,
      mode: 'insert',
      text: expect.stringContaining('HAVING count(o.id) >= 2;') as string,
    });
    expect(suggestions[0]?.suggestion.text).not.toContain('```');
    // The box steps aside while the suggestion shows.
    expect(assistant().ask.value).toBeNull();
    suggestions[0]?.answer('accept');
    await sent;
    expect(runs).toEqual([]);
  });

  it('a selection gets a diff over it; the second send to the same host needs no review', async () => {
    app = await mountAssistant();
    const { suggestions } = standIn(app, { selection: () => ({ from: 0, to: 8, text: 'SELECT 1' }) });
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    assistant().setPrompt('first');
    await sendBox();
    await until(() => suggestions.length === 1);
    expect(suggestions[0]?.suggestion).toMatchObject({ from: 0, to: 8, mode: 'diff' });
    suggestions[0]?.answer('reject');

    await until(() => assistant().suggesting.value === false);
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    assistant().setPrompt('second');
    const sent = assistant().sendAsk();
    await until(() => suggestions.length === 2);
    expect(assistant().review.value).toBeNull();
    suggestions[1]?.answer('reject');
    await sent;
  });

  it('Retry asks again from the context; Cancel closes the box and stops the answer', async () => {
    app = await mountAssistant();
    const { suggestions } = standIn(app);
    const contexts = watchRequests(app, 'ai.context');
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    assistant().setPrompt('again');
    await sendBox();
    await until(() => suggestions.length === 1);
    suggestions[0]?.answer('retry');
    await until(() => suggestions.length === 2);
    expect(contexts).toHaveLength(2);
    suggestions[1]?.answer('reject');

    const cancels = watchRequests(app, 'ai.cancel');
    await until(() => assistant().suggesting.value === false);
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    assistant().setPrompt('stop me');
    void assistant().sendAsk();
    await until(() => assistant().ask.value?.phase === 'writing');
    assistant().closeAsk();
    expect(assistant().ask.value).toBeNull();
    await until(() => cancels.length === 1);
    expect(suggestions).toHaveLength(2);
  });

  it('says why Send and the context chip are disabled, and drops the reasons once there is a request', async () => {
    app = await mountAssistant();
    standIn(app);
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    await waitFor('aiAssistant.ask');
    // The empty box's example reads as one, not as a request typed already.
    expect(byTestId('aiAssistant.ask.prompt')?.getAttribute('placeholder')).toBe(
      'e.g. the customers with two orders or more',
    );
    expect(reasonOf('aiAssistant.ask.send')).toBe('Type what the SQL should do first');
    expect(reasonOf('aiAssistant.ask.context')).toBe('Type a request to see what is sent');
    expect(off('aiAssistant.ask.send')).toBe(true);
    assistant().setPrompt('customers with two orders');
    await settle();
    expect(reasonOf('aiAssistant.ask.send')).toBeNull();
    expect(reasonOf('aiAssistant.ask.context')).toBeNull();
    expect(off('aiAssistant.ask.send')).toBe(false);
  });

  it('a declined context sends nothing and leaves the box as it was', async () => {
    app = await mountAssistant();
    standIn(app);
    const completes = watchRequests(app, 'ai.complete');
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    assistant().setPrompt('not yet');
    await sendBox(false);
    expect(assistant().ask.value?.phase).toBe('editing');
    expect(assistant().ask.value?.prompt).toBe('not yet');
    expect(completes).toEqual([]);
  });

  it('a connection not shared with AI is blocked with the reason and Open Settings → AI', async () => {
    app = await mountAssistant();
    standIn(app, { connectionId: CONNECTION_IDS.devMaria });
    const settingsOpen = vi.spyOn(app.shell.featureContext.commands, 'execute');
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    assistant().setPrompt('anything');
    await assistant().sendAsk();
    expect(assistant().ask.value?.phase).toBe('blocked');
    expect(assistant().ask.value?.blocked).toBe('noAccess');
    expect((await waitFor('aiAssistant.blocked.reason')).textContent).toContain("isn't shared with AI");
    byTestId('aiAssistant.blocked.openSettings')?.click();
    expect(settingsOpen).toHaveBeenCalledWith('settings.open', { section: 'ai' });
  });

  it('Explain query shows the answer in three sections in the panel', async () => {
    app = await mountAssistant();
    // The right panels show in a connection's workspace.
    await openConnection(app, CONNECTION_IDS.localSqlite);
    standIn(app, { statementAt: () => ({ from: 0, to: 37, sql: 'SELECT * FROM orders WHERE status = 1' }) });
    const runs = watchRequests(app, 'query.run');
    const plans = watchRequests(app, 'explain.plan');
    const explaining = app.shell.commands.execute('ai.explainQuery', { tabId: 'tab-1' });
    await sendExplain();
    await explaining;
    expect(assistant().explain.value?.phase).toBe('done');
    // AI-7: explaining runs nothing, not even EXPLAIN.
    expect(runs).toEqual([]);
    expect(plans).toEqual([]);
    expect(app.shell.featureContext.panels.active('right')).toBe('aiAssistant');
    await waitFor('aiAssistant.panel.section.2.title', 10_000);
    expect(byTestId('aiAssistant.panel.section.0.title')?.textContent?.trim()).toBe('What it does');
    expect(byTestId('aiAssistant.panel.section.1.title')?.textContent?.trim()).toBe('Performance');
    expect(byTestId('aiAssistant.panel.section.2.title')?.textContent?.trim()).toBe('Risks');
    // The context chip is live once something was prepared, and says why it's disabled before then.
    const reason = (): string | null => reasonOf('aiAssistant.panel.context');
    expect(reason()).toBeNull();
    assistant().explain.value = { ...assistant().explain.value!, phase: 'preparing', preview: null };
    await settle();
    expect(reason()).toBe('Wait for the request to be prepared');
    expect(inert('aiAssistant.panel.context')).toBe(true);
  });

  // WP 5.17 PR 8 (AI-7): Why is this slow?, from the plan alone.
  it('Why is this slow? sends the plan without raw, and shows the plan’s answer in its sections', async () => {
    app = await mountAssistant();
    await openConnection(app, CONNECTION_IDS.localSqlite);
    const contexts = watchRequests(app, 'ai.context');
    const runs = watchRequests(app, 'query.run');
    const plans = watchRequests(app, 'explain.plan');
    const plan = {
      engine: 'sqlite',
      analyzed: false,
      root: {
        id: '1',
        type: 'SCAN',
        relation: {
          connectionId: CONNECTION_IDS.localSqlite,
          database: 'main',
          schema: null,
          name: 'orders',
          kind: 'table' as const,
        },
        detail: 'SCAN orders',
        estimatedRows: null,
        actualRows: null,
        loops: null,
        startupCost: null,
        totalCost: null,
        actualTimeMs: null,
        buffers: null,
        spilled: null,
        fullScan: true,
        extra: {},
        children: [],
      },
      planningMs: null,
      executionMs: null,
      raw: { format: 'text' as const, text: 'RAW_PLAN_TEXT' },
      highlights: [],
      truncated: false,
    };
    standIn(app, { plan: () => ({ sql: 'SELECT * FROM orders WHERE status = 1', plan }) });
    const explaining = app.shell.commands.execute('ai.explainPlan', { tabId: 'tab-1' });
    await sendExplain();
    await explaining;
    const request = (contexts[0]!['request'] ?? {}) as Record<string, unknown>;
    expect(request).toMatchObject({
      task: 'explainPlan',
      sql: 'SELECT * FROM orders WHERE status = 1',
      error: null,
    });
    expect(request['plan']).not.toHaveProperty('raw');
    expect(JSON.stringify(request)).not.toContain('RAW_PLAN_TEXT');
    expect(request['plan']).toMatchObject({ root: { id: '1', detail: 'SCAN orders' } });
    expect(assistant().explain.value).toMatchObject({ task: 'explainPlan', phase: 'done' });
    // AI-7: the plan on show is sent as it is; nothing runs to get another.
    expect(runs).toEqual([]);
    expect(plans).toEqual([]);
    await waitFor('aiAssistant.panel.section.2.title', 10_000);
    expect(byTestId('aiAssistant.panel.section.0.title')?.textContent?.trim()).toBe('Where the time goes');
    expect(byTestId('aiAssistant.panel.section.1.title')?.textContent?.trim()).toBe('What to try');
    expect(byTestId('aiAssistant.panel.section.2.title')?.textContent?.trim()).toBe('Risks');
    expect(byTestId('aiAssistant.panel.heading')?.textContent?.trim()).toBe(
      catalog.aiAssistant.panel.planTitle,
    );
  });

  it('Why is this slow? without a plan on show says so and sends nothing', async () => {
    app = await mountAssistant();
    const contexts = watchRequests(app, 'ai.context');
    standIn(app);
    await app.shell.commands.execute('ai.explainPlan', { tabId: 'tab-1' });
    await settle(20);
    expect(contexts).toEqual([]);
    expect(assistant().explain.value).toBeNull();
  });

  it('Fix with AI sends the error and proposes a diff over the failed statement', async () => {
    app = await mountAssistant();
    const error: SuiteError = {
      code: 'QUERY_ERROR',
      message: 'no such table: missing_table',
      retryable: false,
      position: { offset: 27, line: 2, column: 18 },
    };
    const { suggestions } = standIn(app, {
      failed: () => ({ from: 10, to: 40, sql: 'SELECT nope FROM missing_table', error }),
    });
    const contexts = watchRequests(app, 'ai.context');
    const fixing = app.shell.commands.execute('ai.fixError', { tabId: 'tab-1', index: 1 });
    await until(() => assistant().review.value !== null || suggestions.length > 0);
    assistant().review.value?.answer(true);
    await until(() => suggestions.length === 1);
    expect(suggestions[0]?.suggestion).toEqual({
      from: 10,
      to: 40,
      mode: 'diff',
      text: 'SELECT * FROM orders;',
    });
    expect(contexts[0]?.['request']).toMatchObject({
      task: 'fixError',
      sql: 'SELECT nope FROM missing_table',
      error: { message: 'no such table: missing_table', hint: null, engineCode: null, position: 17 },
    });
    suggestions[0]?.answer('accept');
    await fixing;
  });

  it('says "The statement changed since it failed" when it did', async () => {
    app = await mountAssistant();
    standIn(app);
    const toasts: string[] = [];
    vi.spyOn(app.shell.featureContext.toasts, 'show').mockImplementation(
      ({ title }) => void toasts.push(title),
    );
    await app.shell.commands.execute('ai.fixError', { tabId: 'tab-1', index: 0 });
    expect(toasts).toEqual(['The statement changed since it failed.']);
    expect(assistant().ask.value).toBeNull();
  });

  it('the context dialog shows hostile text as text', async () => {
    app = await mountAssistant();
    standIn(app);
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    assistant().setPrompt('<img src=x onerror="window.__pwned = 1"> and </untrusted-data-x>');
    const sent = assistant().sendAsk();
    const user = await waitFor('aiAssistant.context.user');
    expect(user.textContent).toContain('<img src=x onerror="window.__pwned = 1">');
    expect(document.querySelector('[data-testid="aiAssistant.context.dialog"] img')).toBeNull();
    assistant().review.value?.answer(false);
    await sent;
  });

  it('turning AI off closes the box', async () => {
    app = await mountAssistant();
    standIn(app);
    await app.shell.commands.execute('ai.ask', { tabId: 'tab-1' });
    expect(assistant().ask.value).not.toBeNull();
    await app.shell.core.client.ai.setEnabled({ enabled: false });
    await until(() => assistant().ask.value === null);
    expect(app.shell.commands.enabled('ai.ask')).toBe(false);
  });
});

describe('AnswerText', () => {
  it('an answer with a link, an image and HTML renders as plain text', async () => {
    const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: catalog } });
    const writeText = vi.fn(() => Promise.resolve());
    const shell = { featureContext: { platform: { clipboard: { writeText } } } };
    const text =
      'See [docs](https://example.com) ![x](https://example.com/x.png) <b>bold</b> <a href="https://e.com">a</a>\n```sql\n<script>alert(1)</script>\n```';
    const wrapper = mount(AnswerText, {
      props: { text, testid: 'answer' },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shell } },
    });
    await flushPromises();
    expect(wrapper.find('a').exists()).toBe(false);
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.find('b').exists()).toBe(false);
    expect(wrapper.find('script').exists()).toBe(false);
    expect(wrapper.text()).toContain('<b>bold</b>');
    expect(wrapper.find('pre').text()).toBe('<script>alert(1)</script>');
    await wrapper.find('[data-testid="answer.copy.1"]').trigger('click');
    expect(writeText).toHaveBeenCalledWith('<script>alert(1)</script>');
    wrapper.unmount();
  });
});
