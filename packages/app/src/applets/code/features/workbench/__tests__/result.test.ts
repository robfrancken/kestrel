import type { CodeRunRecord, CodeValueNode } from '@suite/contracts';
import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { markRaw } from 'vue';

import { createShellI18n } from '#app/i18n';
import { discoverFeatureLocales } from '#app/shell/registry';
import RunHints from '../components/RunHints.vue';
import StatusLine from '../components/StatusLine.vue';
import ValueTree from '../components/ValueTree.vue';
import { tableFromNode } from '../composables/rows';
import { KEY_COLUMN_MAX, TREE_PAGE } from '../composables/values';
import { storedRun, useRunsStore } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import {
  byTestId,
  chooseTarget,
  click,
  editorView,
  mountCode,
  openScratchpad,
  settle,
  shownLevel,
  type TestApp,
  until,
  waitFor,
} from './helpers';

// Run-code C4 task 5, Review Focus 5: the value tree's summaries, big results that stay responsive, View as table for
// lists of rows, and the output tabs after a run. Code C8a task 5: what the safety levels stopped, a Dry run that
// couldn't run, and the value tree's redacted and hidden marks.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

const str = (value: string): CodeValueNode => ({
  type: 'string',
  value,
  length: value.length,
  truncated: false,
});
const int = (value: number): CodeValueNode => ({ type: 'int', value: String(value) });
const model = (key: number, attributes: Record<string, CodeValueNode>): CodeValueNode => ({
  type: 'model',
  class: 'App\\Models\\User',
  id: 1000 + key,
  key,
  exists: true,
  attributes: Object.entries(attributes).map(([k, value]) => ({ key: k, value })),
  relations: [],
  truncated: false,
});
const list = (items: CodeValueNode[]): CodeValueNode => ({
  type: 'array',
  count: items.length,
  list: true,
  items: items.map((value, key) => ({ key, value })),
  truncated: false,
});
const assoc = (fields: Record<string, CodeValueNode>): CodeValueNode => ({
  type: 'array',
  count: Object.keys(fields).length,
  list: false,
  items: Object.entries(fields).map(([key, value]) => ({ key, value })),
  truncated: false,
});
const collection = (items: CodeValueNode[]): Extract<CodeValueNode, { type: 'collection' }> => ({
  type: 'collection',
  class: 'Illuminate\\Database\\Eloquent\\Collection',
  id: 7,
  count: items.length,
  items: items.map((value, key) => ({ key, value })),
  truncated: false,
});

const i18n = createShellI18n(discoverFeatureLocales());
// Run output arrives markRaw (stores/runs.ts), so a test's node does too: a deep proxy would cost what the app never
// pays.
const mountTree = (node: CodeValueNode) =>
  mount(ValueTree, { props: { node: markRaw(node) }, global: { plugins: [i18n] }, attachTo: document.body });

describe('tableFromNode', () => {
  it('makes rows of a list of models, one column per attribute', () => {
    const table = tableFromNode(
      collection([model(1, { id: int(1), name: str('Ada') }), model(2, { id: int(2), name: str('Alan') })]),
    );
    expect(table?.columns).toEqual(['id', 'name']);
    expect(table?.rows).toEqual([
      [1, 'Ada'],
      [2, 'Alan'],
    ]);
  });

  it('makes rows of a list of arrays with the same keys', () => {
    const table = tableFromNode(list([assoc({ a: int(1), b: str('x') }), assoc({ a: int(2), b: str('y') })]));
    expect(table?.columns).toEqual(['a', 'b']);
    expect(table?.rows).toHaveLength(2);
  });

  it('refuses anything else', () => {
    expect(tableFromNode(list([assoc({ a: int(1) }), assoc({ b: int(2) })]))).toBeNull();
    expect(tableFromNode(list([assoc({ a: int(1) }), model(1, { a: int(1) })]))).toBeNull();
    expect(tableFromNode(list([int(1), int(2)]))).toBeNull();
    expect(tableFromNode(list([]))).toBeNull();
    expect(tableFromNode(assoc({ a: assoc({ x: int(1) }) }))).toBeNull();
    expect(tableFromNode(model(1, { id: int(1) }))).toBeNull();
  });
});

describe('the value tree', () => {
  it('sums up every kind of node on one line', () => {
    const node = assoc({
      model: model(42, { id: int(42) }),
      collection: collection([int(1), int(2), int(3)]),
      string: str('Ada'),
      date: {
        type: 'date',
        class: 'Carbon\\CarbonImmutable',
        iso: '2026-10-13T09:00:00+02:00',
        timezone: 'Europe/Amsterdam',
      },
      enum: { type: 'enum', class: 'App\\Enums\\Status', case: 'Active', value: 'active' },
      null: { type: 'null' },
      bool: { type: 'bool', value: true },
      int: int(7),
      float: { type: 'float', value: 1.5 },
      array: assoc({ a: int(1), b: int(2) }),
      object: { type: 'object', class: 'App\\Support\\Money', id: 3, properties: [], truncated: false },
      resource: { type: 'resource', kind: 'stream' },
      closure: { type: 'closure', file: null, line: null },
      truncated: { type: 'truncated', reason: 'depth', class: 'App\\Models\\Post' },
    });
    const wrapper = mountTree(node);
    const summary = (key: string): string =>
      wrapper.find(`[data-testid="code.value.root.${key}.summary"]`).text();
    expect(summary('model')).toBe('App\\Models\\User #42');
    expect(summary('collection')).toBe('Collection (3)');
    expect(summary('string')).toBe('"Ada"');
    expect(summary('date')).toBe('2026-10-13T09:00:00+02:00 Europe/Amsterdam');
    expect(summary('enum')).toBe('Status::Active');
    expect(summary('null')).toBe('null');
    expect(summary('bool')).toBe('true');
    expect(summary('int')).toBe('7');
    expect(summary('float')).toBe('1.5');
    expect(summary('array')).toBe('array (2)');
    expect(summary('object')).toBe('App\\Support\\Money');
    expect(summary('resource')).toBe('resource (stream)');
    expect(summary('closure')).toBe('Closure');
    expect(summary('truncated')).toContain('App\\Models\\Post');
    wrapper.unmount();
  });

  // Polish pass (2026-12-24): a fixed 80px column cut "created_at" to "created…" in the showcase result.
  it('sizes the key column to the longest key beside it, and truncates only a key past the cap, with its tooltip', () => {
    const width = (wrapper: ReturnType<typeof mountTree>, key: string): string | undefined =>
      (wrapper.find(`[data-testid="code.value.root.${key}.key"]`).element as HTMLElement).style.width;
    const short = mountTree(assoc({ id: int(1), created_at: str('2026-09-30') }));
    expect(width(short, 'id')).toBe(`${'created_at'.length + 1}ch`);
    expect(width(short, 'created_at')).toBe(`${'created_at'.length + 1}ch`);
    short.unmount();
    const long = 'x'.repeat(KEY_COLUMN_MAX + 10);
    const capped = mountTree(assoc({ id: int(1), [long]: int(2) }));
    expect(width(capped, 'id')).toBe(`${KEY_COLUMN_MAX + 1}ch`);
    const key = capped.find(`[data-testid="code.value.root.${long}.key"]`);
    expect(key.classes()).toContain('truncate');
    expect(key.attributes('title')).toBe(long);
    capped.unmount();
  });

  it('says why a list was cut short', () => {
    const wrapper = mountTree({ ...collection([int(1)]), count: 900, truncated: true });
    expect(wrapper.find('[data-testid="code.value.root.truncated"]').text()).toContain('899');
    wrapper.unmount();
  });

  it('renders the first level of a 500-model collection and opens the rest on demand', async () => {
    const big = collection(
      Array.from({ length: 500 }, (_, i) => model(i, { id: int(i), name: str(`User ${i}`) })),
    );
    const wrapper = mountTree(big);
    const rows = (): number =>
      wrapper
        .findAll('[data-testid$=".summary"]')
        .filter((row) => /^code\.value\.root\.\d+\.summary$/.test(row.attributes('data-testid') ?? ''))
        .length;
    expect(rows()).toBe(TREE_PAGE);
    expect(wrapper.find('[data-testid="code.value.root.0.id.summary"]').exists()).toBe(false);
    await wrapper.find('[data-testid="code.value.root.more"]').trigger('click');
    expect(rows()).toBe(2 * TREE_PAGE);
    await wrapper.find('[data-testid="code.value.root.0.toggle"]').trigger('click');
    expect(wrapper.find('[data-testid="code.value.root.0.id.summary"]').text()).toBe('0');
    wrapper.unmount();
  });

  it('renders a 1 MB result in under 200 ms', () => {
    const filler = 'x'.repeat(2000);
    const big = collection(
      Array.from({ length: 500 }, (_, i) =>
        model(i, { id: int(i), bio: str(filler), name: str(`User ${i}`) }),
      ),
    );
    expect(JSON.stringify(big).length).toBeGreaterThan(1_000_000);
    // Once warm, as in the app: the first mount of a file pays for loading its components. Timed in CPU time, best of
    // three, so a busy machine's waiting for a core doesn't count as the tree's cost.
    mountTree(collection([model(1, { id: int(1) })])).unmount();
    const times = [0, 1, 2].map(() => {
      const started = process.cpuUsage();
      const wrapper = mountTree(big);
      const took = process.cpuUsage(started);
      wrapper.unmount();
      return (took.user + took.system) / 1000;
    });
    expect(Math.min(...times)).toBeLessThan(200);
  });

  it('offers View as table only for a list of rows, with a column per key', async () => {
    const wrapper = mountTree(
      assoc({
        users: collection([
          model(1, { id: int(1), name: str('Ada') }),
          model(2, { id: int(2), name: str('Alan') }),
        ]),
        numbers: list([int(1), int(2)]),
      }),
    );
    expect(wrapper.find('[data-testid="code.value.root.users.table"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="code.value.root.numbers.table"]').exists()).toBe(false);
    await wrapper.find('[data-testid="code.value.root.users.table"]').trigger('click');
    await settle();
    const grid = wrapper.find('[data-testid="code.rowsTable"] [data-testid="grid.root"]')
      .element as unknown as {
      __vueParentComponent?: {
        props: { source: { columns: { value: { key: string }[] }; rowCount: { value: number } } };
      };
    };
    const source = grid.__vueParentComponent?.props.source;
    expect(source?.columns.value.map((c) => c.key)).toEqual(['id', 'name']);
    expect(source?.rowCount.value).toBe(2);
    wrapper.unmount();
  });
});

describe('the output tabs', () => {
  // Hunt 7, call 7: the Output tab is marked when the run printed something, as Dumps shows its count.
  it('marks the Output tab when the run printed something, and not when it printed nothing', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    const runCode = async (code: string): Promise<void> => {
      const tab = useWorkbenchTabsStore().active;
      if (tab) useScratchpadsStore().editCode(tab.ref, code);
      const before = useRunsStore().current(tabId)?.runId;
      await click('code.toolbar.run');
      await until(() => useRunsStore().current(tabId)?.runId !== before);
      await until(() => useRunsStore().current(tabId)?.finished != null);
      await settle();
    };
    await runCode("echo 'Loaded 1 user';");
    expect(byTestId('code.output.tab.output.printed')).not.toBeNull();
    expect(byTestId('code.output.tab.output')?.textContent).toContain('has text');
    await runCode('return 1;');
    expect(byTestId('code.output.tab.output.printed')).toBeNull();
  });

  it('shows the result tree, the dumps, the output and the queries with their counts', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await click('code.toolbar.run');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await until(() => useRunsStore().current(tabId)?.finished != null);
    await settle();
    expect(byTestId('code.output.tab.result')?.getAttribute('aria-selected')).toBe('true');
    expect((await waitFor('code.value.root.summary')).textContent).toBe('App\\Models\\User #42');
    expect(byTestId('code.output.tab.queries')?.textContent).toContain('3');
    expect(byTestId('code.output.tab.dumps')?.textContent).toContain('1');
    await click('code.output.tab.output');
    expect((await waitFor('code.output.text')).textContent).toContain('Loaded 1 user');
    await click('code.output.tab.dumps');
    // UI design pass v2, board ComResults: a dump is a card; a list shows its first fields in one line, then Show all
    // (calm-UI pass 14: no chips).
    const dump = await waitFor('code.dumps.0');
    expect(dump.querySelectorAll('[data-slot="meta-line"] > span').length).toBeGreaterThan(1);
    expect(dump.querySelector('[data-slot="chip"]')).toBeNull();
    expect(dump.querySelector('[data-testid="code.result.tree"]')).toBeNull();
    await click('code.dumps.0.showAll');
    expect(dump.querySelector('[data-testid="code.result.tree"]')).not.toBeNull();
    await click('code.output.tab.queries');
    expect((await waitFor('code.queries.1.sql')).textContent).toContain('select * from `posts`');
    expect(byTestId('code.queries.1.bindings')?.textContent).toContain('42');
  });

  it('selects Result with the exception and its trace, vendor frames folded', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const view = await editorView();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: "throw new \\RuntimeException('boom');" },
    });
    await click('code.output.tab.queries');
    await click('code.toolbar.run');
    await waitFor('code.exception');
    expect(byTestId('code.output.tab.result')?.getAttribute('aria-selected')).toBe('true');
    expect(byTestId('code.exception')?.textContent).toContain('RuntimeException');
    expect(byTestId('code.exception')?.textContent).toContain('boom');
    expect(byTestId('code.exception.frame.0')).not.toBeNull();
    expect(byTestId('code.exception.frame.1')).toBeNull();
    await click('code.exception.vendor.1');
    expect(byTestId('code.exception.frame.1')?.textContent).toContain('BoundMethod');
  });

  // UI bug hunt, finding 9: before a run, the status line and the Result tab said the same sentence one above the other.
  it('says before a run, once, how to see what the code returns', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const panel = await waitFor('code.output.panel');
    expect(byTestId('code.result.none')?.textContent?.trim()).toBe('What the code returns shows here.');
    expect(panel.textContent?.split('Run the scratchpad to see what it returns.')).toHaveLength(2);
  });
});

describe('the status line', () => {
  // Hunt 7, call 3: a run that ended with a non-zero exit status says so beside Finished, and in History.
  it('shows a non-zero exit status beside Finished and in History, and none for a normal end', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    const runCode = async (code: string): Promise<string> => {
      const tab = useWorkbenchTabsStore().active;
      if (tab) useScratchpadsStore().editCode(tab.ref, code);
      const before = useRunsStore().current(tabId)?.runId;
      await click('code.toolbar.run');
      await until(() => useRunsStore().current(tabId)?.runId !== before);
      await until(() => useRunsStore().current(tabId)?.finished != null);
      await settle();
      return useRunsStore().current(tabId)?.runId ?? '';
    };
    const exited = await runCode("echo 'bye';\nexit(3);");
    expect(byTestId('code.status.outcome')?.textContent).toBe('Finished');
    expect(byTestId('code.status.exitCode')?.textContent?.trim()).toBe('exit status 3');
    await click('code.output.history');
    expect((await waitFor(`code.history.run.${exited}.exitCode`)).textContent?.trim()).toBe('exit status 3');
    await click('code.history.close');
    const normal = await runCode('return 1;');
    expect(byTestId('code.status.exitCode')).toBeNull();
    await click('code.output.history');
    await waitFor(`code.history.run.${normal}`);
    expect(byTestId(`code.history.run.${normal}.exitCode`)).toBeNull();
  });

  it('shows a stored run’s exit status, as a restored tab shows its last run', () => {
    const stored: CodeRunRecord = {
      runId: 'r1',
      startedAt: new Date().toISOString(),
      durationMs: 12,
      outcome: 'ok',
      level: 'write',
      php: '8.4.23',
      projectId: null,
      environment: null,
      target: 'local',
      queries: { count: 0, totalMs: 0, truncated: false },
      writes: null,
      applyOf: null,
      valuesKept: true,
      codeSha256: 'a'.repeat(64),
      exitCode: 3,
      code: 'exit(3);',
      events: [{ type: 'status', code: 'complete' }],
      snapshotTruncated: false,
    };
    const wrapper = mount(StatusLine, {
      props: { record: storedRun(stored), starting: false },
      global: { plugins: [i18n], provide: {} },
      attachTo: document.body,
    });
    expect(wrapper.find('[data-testid="code.status.exitCode"]').text()).toBe('exit status 3');
    wrapper.unmount();
  });

  it('keeps the ticking elapsed time out of the live region', () => {
    const record = {
      runId: 'r1',
      startedAt: Date.now(),
      events: [],
      finished: null,
      finishedAt: null,
      target: { kind: 'none' as const },
      level: 'write' as const,
      applyOf: null,
      expectWrites: null,
      scratchpad: 'personal:a',
      output: {
        result: null,
        dumps: [],
        output: [],
        queries: [],
        exception: null,
        statuses: [],
        php: null,
        rolledBack: false,
        applied: false,
        writes: null,
      },
    };
    const wrapper = mount(StatusLine, {
      props: { record, starting: false, targetLabel: '' },
      global: { plugins: [i18n], provide: {} },
      attachTo: document.body,
    });
    const elapsed = wrapper.find('[data-testid="code.status.elapsed"]').element;
    expect(elapsed.closest('[role="status"], [aria-live]')).toBeNull();
    // The spinner is a status of its own, hidden from assistive technology.
    const live = wrapper.findAll('[role="status"]').filter((el) => el.attributes('aria-hidden') !== 'true');
    expect(live.map((el) => el.text())).toEqual(['Running']);
    wrapper.unmount();
  });
});

describe('marks in the value tree', () => {
  it('shows a redacted value as a muted pill that says why', () => {
    const wrapper = mountTree(assoc({ password: { type: 'redacted', reason: 'key' } }));
    const pill = wrapper.find('[data-testid="code.value.root.password.redacted"]');
    expect(pill.text()).toBe('redacted');
    expect(pill.attributes('title')).toBe('Redacted: its key looks like a secret');
    expect(wrapper.find('[data-testid="code.value.root.password.summary"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("marks a model's attributes that Laravel hides", () => {
    const user = { ...model(1, { name: str('Ada'), remember_token: str('x') }), hidden: ['remember_token'] };
    const wrapper = mountTree(user);
    expect(wrapper.find('[data-testid="code.value.root.remember_token.note"]').text()).toBe('hidden');
    expect(wrapper.find('[data-testid="code.value.root.name.note"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

describe('what the safety levels stopped', () => {
  it('says why each status stopped the run, naming the statement or the connection', () => {
    const wrapper = mount(RunHints, {
      props: {
        statuses: [
          { type: 'status', code: 'readOnlyBlocked', detail: 'mysql' },
          { type: 'status', code: 'statementBlocked', detail: 'COMMIT' },
          { type: 'status', code: 'protectionLost', detail: 'second' },
          { type: 'status', code: 'rolledBack' },
        ],
        target: { kind: 'none' },
      },
      global: { plugins: [i18n] },
      attachTo: document.body,
    });
    expect(wrapper.find('[data-testid="code.hint.readOnlyBlocked"]').text()).toContain(
      'The database refused a write because this run is read-only. Use Dry run to see what it would change.',
    );
    expect(wrapper.find('[data-testid="code.hint.statementBlocked"]').text()).toContain(
      'The run refused COMMIT',
    );
    expect(wrapper.find('[data-testid="code.hint.protectionLost"]').text()).toContain(
      'The connection second left its transaction',
    );
    expect(wrapper.find('[data-testid="code.hint.protectionLost"]').text()).toContain(
      'nothing ran unprotected',
    );
    expect(wrapper.findAll('[data-testid^="code.hint."]')).toHaveLength(3);
    wrapper.unmount();
  });

  it('offers Dry run after a read-only run hit a write, which switches the level and runs', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly');
    const view = await editorView();
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: "User::where('email', 'linus@example.test')->delete();",
      },
    });
    await click('code.toolbar.run');
    await click('projects.confirm.run');
    await until(() => useRunsStore().current(tabId)?.finished != null);
    await waitFor('code.hint.readOnlyBlocked');
    expect(byTestId('code.exception')).not.toBeNull();
    await click('code.hint.readOnlyBlocked.dryRun');
    await until(() => shownLevel() === 'dryRun');
    await click('projects.confirm.run');
    await until(() => useRunsStore().current(tabId)?.level === 'dryRun');
  });

  it('offers that Dry run only while the chip is still where the run ran', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly');
    const view = await editorView();
    view.dispatch({
      changes: {
        from: 0,
        to: view.state.doc.length,
        insert: "User::where('email', 'linus@example.test')->delete();",
      },
    });
    await click('code.toolbar.run');
    await click('projects.confirm.run');
    await until(() => useRunsStore().current(tabId)?.finished != null);
    await waitFor('code.hint.readOnlyBlocked.dryRun');
    await chooseTarget('code.target.environment.local');
    await until(() => byTestId('code.hint.readOnlyBlocked.dryRun') === null);
    expect(byTestId('code.hint.readOnlyBlocked')).not.toBeNull();
  });

  it('says a Dry run without Laravel’s database layer stopped before the code ran', async () => {
    // scratch is in no Project, so it shows under No project (UI-19).
    app = await mountCode({ project: null });
    await openScratchpad(app, 'scratch');
    const tabId = useWorkbenchTabsStore().activeId ?? '';
    // The control offers only Write here; any other caller can still ask the core for a Dry run.
    await useRunsStore().run(
      tabId,
      { code: 'return 1;', level: 'dryRun' },
      { scratchpad: 'personal:x', target: { kind: 'none' } },
    );
    await until(() => useRunsStore().current(tabId)?.finished != null);
    expect(useRunsStore().current(tabId)?.finished?.outcome).toBe('failed');
    expect((await waitFor('code.result.failure')).textContent).toContain('Nothing ran: a dry run needs');
    expect(byTestId('code.value.root.summary')).toBeNull();
  });
});
