import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createI18n } from 'vue-i18n';

import { calls } from '#app/shell/__tests__/fixtures/everything';
import { mountTestApp, settle, type TestApp } from '#app/shell/__tests__/harness';
import en from '#app/shell/locales/en.json';
import { SHELL_KEY } from '#app/shell/use-shell';
import EmptyState from '../components/EmptyState.vue';
import EngineIcon from '../components/EngineIcon.vue';
import EnvironmentBadge from '../components/EnvironmentBadge.vue';
import ErrorBlock from '../components/ErrorBlock.vue';
import ErrorDialog from '../components/ErrorDialog.vue';
import ErrorNotice from '../components/ErrorNotice.vue';
import FileInput from '../components/FileInput.vue';

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } });

describe('shared components', () => {
  it('names the environment in text, not only color', () => {
    const wrapper = mount(EnvironmentBadge, {
      props: { environment: 'production' },
      global: { plugins: [i18n] },
    });
    expect(wrapper.text()).toBe('Production');
  });

  it('draws a mark for known engines and a generic icon otherwise', () => {
    expect(
      mount(EngineIcon, { props: { engine: 'postgres' } })
        .find('[data-testid="shared.engineIcon.postgres"]')
        .exists(),
    ).toBe(true);
    const libsql = mount(EngineIcon, { props: { engine: 'libsql' } }).find(
      '[data-testid="shared.engineIcon.libsql"]',
    );
    expect(libsql.text()).toBe('Ls');
    const duckdb = mount(EngineIcon, { props: { engine: 'duckdb' } }).find(
      '[data-testid="shared.engineIcon.duckdb"]',
    );
    expect(duckdb.text()).toBe('Dk');
    // WP 5.6: CockroachDB and Amazon Redshift, profiles of the Postgres driver, get marks of their own; WP 5.5: ClickHouse.
    for (const [engine, label] of [
      ['cockroachdb', 'Cr'],
      ['redshift', 'Rs'],
      ['clickhouse', 'Ch'],
    ] as const)
      expect(
        mount(EngineIcon, { props: { engine } }).find(`[data-testid="shared.engineIcon.${engine}"]`).text(),
      ).toBe(label);
    // ClickHouse's yellow takes dark text, as DuckDB's does.
    expect(
      mount(EngineIcon, { props: { engine: 'clickhouse' } })
        .find('text')
        .attributes('fill'),
    ).toBe('#1f1f1f');
    expect(
      mount(EngineIcon, { props: { engine: 'oracle' } })
        .find('[data-testid="shared.engineIcon.generic"]')
        .exists(),
    ).toBe(true);
  });

  it('shows a SuiteError’s parts and copies them', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    const wrapper = mount(ErrorBlock, {
      props: {
        error: {
          code: 'QUERY_ERROR',
          message: 'relation "x" does not exist',
          detail: 'LINE 1: select * from x',
          hint: 'Check the name.',
          engineCode: '42P01',
          retryable: false,
        },
      },
      global: {
        plugins: [i18n],
        provide: { [SHELL_KEY as symbol]: { platform: { clipboard: { writeText } } } },
      },
    });
    expect(wrapper.get('[data-testid="shared.errorBlock.detail"]').text()).toBe('LINE 1: select * from x');
    expect(wrapper.get('[data-testid="shared.errorBlock.code"]').text()).toBe('QUERY_ERROR · 42P01');
    // v2 (board PatErrors): the database's words in a red mono box, the code in grey mono (calm-UI pass 17: not a
    // chip), no alert box around it.
    expect(wrapper.get('[data-testid="shared.errorBlock.detail"]').classes()).toContain('bg-danger-soft');
    expect(wrapper.get('[data-testid="shared.errorBlock.code"]').attributes('data-slot')).toBeUndefined();
    expect(wrapper.find('[data-slot="alert"]').exists()).toBe(false);
    expect(wrapper.get('[data-testid="shared.errorBlock"]').attributes('role')).toBe('alert');
    await wrapper.get('[data-testid="shared.errorBlock.copy"]').trigger('click');
    expect(writeText).toHaveBeenCalledWith(
      'relation "x" does not exist\nLINE 1: select * from x\nCheck the name.\n(QUERY_ERROR, 42P01)',
    );
  });

  const ERROR = { code: 'INTERNAL', message: 'database is locked', retryable: false } as const;
  const shellStub = { platform: { clipboard: { writeText: () => Promise.resolve() } } };

  // WP 3.6, CONS-16: what failed goes above the database's own words.
  it('puts an optional title above the error message', () => {
    const wrapper = mount(ErrorBlock, {
      props: { error: ERROR, title: "Couldn't load history" },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shellStub } },
    });
    expect(wrapper.get('[data-testid="shared.errorBlock"]').text()).toContain("Couldn't load history");
    expect(wrapper.get('[data-testid="shared.errorBlock.message"]').text()).toBe('database is locked');
  });

  // UI clarity audit, third pass: without the core's hint, the block still says what to do next.
  it('says what to do next when the core gave no hint', () => {
    const wrapper = mount(ErrorBlock, {
      props: { error: { code: 'CONNECTION_REFUSED', message: 'connect ECONNREFUSED', retryable: true } },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shellStub } },
    });
    expect(wrapper.get('[data-testid="shared.errorBlock.nextStep"]').text()).toBe(
      en.shell.error.next.CONNECTION_REFUSED,
    );
    expect(wrapper.find('[data-testid="shared.errorBlock.hint"]').exists()).toBe(false);
  });

  it('leaves the next step to a caller that words its own', () => {
    const wrapper = mount(ErrorBlock, {
      props: { error: ERROR, hideNextStep: true },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shellStub } },
    });
    expect(wrapper.find('[data-testid="shared.errorBlock.nextStep"]').exists()).toBe(false);
  });

  it('offers to sign in to the host an account is missing for', async () => {
    const execute = vi.fn(() => Promise.resolve());
    const shell = { ...shellStub, featureContext: { commands: { execute, exists: () => true } } };
    const wrapper = mount(ErrorBlock, {
      props: {
        error: {
          code: 'ACCOUNT_REQUIRED',
          message: 'Sign in to github.com first',
          retryable: false,
          data: { host: 'github.com' },
        },
      },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shell } },
    });
    const button = wrapper.get('[data-testid="shared.errorBlock.signIn"]');
    expect(button.text()).toBe(en.shell.error.signIn);
    await button.trigger('click');
    expect(execute).toHaveBeenCalledWith('accounts.signIn', { host: 'github.com' });
  });

  it('offers no sign-in when the accounts feature isn’t there', () => {
    const shell = { ...shellStub, featureContext: { commands: { execute: vi.fn(), exists: () => false } } };
    const wrapper = mount(ErrorBlock, {
      props: { error: { code: 'ACCOUNT_REQUIRED', message: 'Sign in first', retryable: false } },
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shell } },
    });
    expect(wrapper.find('[data-testid="shared.errorBlock.signIn"]').exists()).toBe(false);
  });

  // 02 §5.az: a missing tool whose path is a setting (the transfer tools) offers that Settings section.
  it('offers the Settings section that sets a missing tool’s path, and only for such a tool', async () => {
    const execute = vi.fn(() => Promise.resolve());
    const shell = { ...shellStub, featureContext: { commands: { execute, exists: () => true } } };
    const missing = (tool: string) => ({
      code: 'TOOL_NOT_FOUND' as const,
      message: `${tool} was not found`,
      retryable: false,
      data: { tool },
    });
    const block = (tool: string) =>
      mount(ErrorBlock, {
        props: { error: missing(tool) },
        global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shell } },
      });
    const button = block('pg_dump').get('[data-testid="shared.errorBlock.locateTool"]');
    expect(button.text()).toBe(en.shell.error.locateTool);
    await button.trigger('click');
    expect(execute).toHaveBeenCalledWith('settings.open', { section: 'transfer' });
    expect(block('git').find('[data-testid="shared.errorBlock.locateTool"]').exists()).toBe(false);
  });

  // WP 3.6, CONS-16/17: an engine error from an action, in a dialog, with an optional way out.
  function mountErrorDialog() {
    return mount(ErrorDialog, {
      props: { failure: { title: 'Couldn’t reopen', error: ERROR }, actionLabel: 'Reconnect' },
      attachTo: document.body,
      global: { plugins: [i18n], provide: { [SHELL_KEY as symbol]: shellStub } },
    });
  }

  it('shows an error dialog with an optional action', async () => {
    const wrapper = mountErrorDialog();
    await wrapper.vm.$nextTick();
    const dialog = document.querySelector('[data-testid="shared.errorDialog"]');
    expect(dialog?.textContent).toContain('Couldn’t reopen');
    expect(dialog?.querySelector('[data-testid="shared.errorBlock"]')?.textContent).toContain(
      'database is locked',
    );
    (document.querySelector('[data-testid="shared.errorDialog.action"]') as HTMLElement).click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('action')).toHaveLength(1);
    // Taking the way out closes the dialog too.
    expect(wrapper.emitted('update:failure')?.at(-1)).toEqual([null]);
    wrapper.unmount();
  });

  it('closes the error dialog without the action', async () => {
    const wrapper = mountErrorDialog();
    await wrapper.vm.$nextTick();
    (document.querySelector('[data-testid="shared.errorDialog.close"]') as HTMLElement).click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('update:failure')?.at(-1)).toEqual([null]);
    expect(wrapper.emitted('action')).toBeUndefined();
    wrapper.unmount();
  });
});

// Design language D3 (§3 item 7): an empty state says what belongs there in one sentence and offers the single best
// next action as the primary button, with its shortcut.
describe('EmptyState', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });

  async function empty(action?: { label: string; commandId: string }) {
    app = await mountTestApp();
    const wrapper = mount(EmptyState, {
      props: { title: 'Nothing here.', ...(action ? { action } : {}) },
      global: { plugins: [app.shell.i18n], provide: { [SHELL_KEY as symbol]: app.shell } },
    });
    return wrapper;
  }

  it('runs its action, a primary button followed by the shortcut', async () => {
    const wrapper = await empty({ label: 'Say hello', commandId: 'fixture.hello' });
    const button = wrapper.get('[data-testid="shared.emptyState.action"]');
    expect(button.text()).toBe('Say hello');
    expect(button.attributes('data-variant') ?? 'default').toBe('default');
    expect(wrapper.find('[data-testid="shared.shortcut.fixture.hello"]').text()).toBe('Ctrl+Alt+H');
    calls.length = 0;
    await button.trigger('click');
    await settle();
    expect(calls.map((c) => c.command)).toEqual(['fixture.hello']);
    wrapper.unmount();
  });

  it('hides the action for a command that is not there', async () => {
    const wrapper = await empty({ label: 'Nope', commandId: 'nobody.home' });
    expect(wrapper.find('[data-testid="shared.emptyState.action"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('offers Clear filters on a filtered-out list', async () => {
    app = await mountTestApp();
    const clear = vi.fn();
    const wrapper = mount(EmptyState, {
      props: { title: 'No matches.', clear },
      global: { plugins: [app.shell.i18n], provide: { [SHELL_KEY as symbol]: app.shell } },
    });
    const button = wrapper.get('[data-testid="shared.emptyState.clearFilters"]');
    expect(button.text()).toBe('Clear filters');
    await button.trigger('click');
    expect(clear).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it('shows the error and a Retry when the list could not load', async () => {
    app = await mountTestApp();
    const retry = vi.fn();
    const wrapper = mount(EmptyState, {
      props: {
        title: "Couldn't load the list.",
        error: { code: 'INTERNAL', message: 'The core stopped.', retryable: true },
        retry,
        action: { label: 'Say hello', commandId: 'fixture.hello' },
      },
      global: { plugins: [app.shell.i18n], provide: { [SHELL_KEY as symbol]: app.shell } },
    });
    // One notice for one problem (UI-14, board "Errors"): what failed and why in one sentence, with no heading over it.
    expect(wrapper.get('[data-testid="shared.errorNotice"]').text()).toContain(
      "Couldn't load the list. The core stopped.",
    );
    expect(wrapper.find('h3').exists()).toBe(false);
    // Retry is the one next step: the action that makes sense for an empty list stays hidden.
    expect(wrapper.find('[data-testid="shared.emptyState.action"]').exists()).toBe(false);
    await wrapper.get('[data-testid="shared.emptyState.retry"]').trigger('click');
    expect(retry).toHaveBeenCalledOnce();
    wrapper.unmount();
  });

  it('says what belongs there under a short heading, then its actions (UI-14, board "Empty states")', async () => {
    app = await mountTestApp();
    const wrapper = mount(EmptyState, {
      props: {
        title: 'No snippets yet',
        description: 'Save a piece of SQL to type it again with its prefix.',
        action: { label: 'Say hello', commandId: 'fixture.hello' },
      },
      global: { plugins: [app.shell.i18n], provide: { [SHELL_KEY as symbol]: app.shell } },
    });
    expect(wrapper.get('h3').text()).toBe('No snippets yet');
    expect(wrapper.get('[data-slot="empty-state-description"]').text()).toBe(
      'Save a piece of SQL to type it again with its prefix.',
    );
    expect(wrapper.get('[data-slot="empty-state-actions"]').text()).toContain('Say hello');
    wrapper.unmount();
  });

  it('keeps older callers’ slot content as its actions', async () => {
    app = await mountTestApp();
    const wrapper = mount(EmptyState, {
      props: { title: 'No sites yet' },
      slots: { default: '<button data-testid="x.add">Add a site</button>' },
      global: { plugins: [app.shell.i18n], provide: { [SHELL_KEY as symbol]: app.shell } },
    });
    expect(wrapper.get('[data-slot="empty-state-actions"] [data-testid="x.add"]').text()).toBe('Add a site');
    wrapper.unmount();
  });

  it("shows the user's own shortcut for the action", async () => {
    const wrapper = await empty({ label: 'Say hello', commandId: 'fixture.hello' });
    await app?.shell.settings.set('keymap.overrides', { 'fixture.hello': { key: 'Mod+Alt+Y' } });
    await settle();
    expect(wrapper.find('[data-testid="shared.shortcut.fixture.hello"]').text()).toBe('Ctrl+Alt+Y');
    wrapper.unmount();
  });
});

// ROB-121: each picker tells main what the pick is for, and main grants the core that use of the path.
describe('FileInput', () => {
  function fileInput(props: Record<string, unknown>) {
    const openFile = vi.fn<(options: object) => Promise<string[] | null>>(() =>
      Promise.resolve(['/keys/id_work']),
    );
    const saveFile = vi.fn(() => Promise.resolve<string | null>('/data/new.sqlite'));
    const wrapper = mount(FileInput, {
      props: { id: 'f', testId: 'x.file', modelValue: null, ...props },
      global: {
        plugins: [i18n],
        provide: { [SHELL_KEY as symbol]: { featureContext: { platform: { openFile, saveFile } } } },
      },
    });
    return { wrapper, openFile, saveFile };
  }

  it('passes its grant to openFile and shows the pick', async () => {
    const { wrapper, openFile } = fileInput({ grant: 'key' });
    await wrapper.get('[data-testid="x.file.browse"]').trigger('click');
    await settle();
    expect(openFile).toHaveBeenCalledWith({ title: 'Choose a file', grant: 'key' });
    expect(wrapper.emitted('update:modelValue')).toEqual([['/keys/id_work']]);
    wrapper.unmount();
  });

  it('passes no grant when it has none', async () => {
    const { wrapper, openFile } = fileInput({});
    await wrapper.get('[data-testid="x.file.browse"]').trigger('click');
    await settle();
    expect(openFile.mock.calls[0]?.[0]).not.toHaveProperty('grant');
    wrapper.unmount();
  });

  it('newFile adds New… that calls saveFile with the grant', async () => {
    const { wrapper, saveFile } = fileInput({ grant: 'database', newFile: true });
    await wrapper.get('[data-testid="x.file.new"]').trigger('click');
    await settle();
    expect(saveFile).toHaveBeenCalledWith({ title: 'Choose a file', grant: 'database' });
    expect(wrapper.emitted('update:modelValue')).toEqual([['/data/new.sqlite']]);
    expect(wrapper.emitted('created')).toHaveLength(1);
    wrapper.unmount();
  });

  it('has no New… unless newFile is set', () => {
    const { wrapper } = fileInput({ grant: 'database' });
    expect(wrapper.find('[data-testid="x.file.new"]').exists()).toBe(false);
    wrapper.unmount();
  });
});

// UI-14, board "Errors": one notice per problem, in words, with its one action; "Show the details" folds the code and
// the full message.
describe('ErrorNotice', () => {
  let app: TestApp | null = null;
  afterEach(() => {
    app?.unmount();
    app = null;
  });
  const error = {
    code: 'CONNECTION_REFUSED',
    message: 'The database refused the connection.',
    detail: 'FATAL: password authentication failed',
    retryable: true,
  } as const;

  async function notice(props: Record<string, unknown>, slots: Record<string, string> = {}) {
    app = await mountTestApp();
    return mount(ErrorNotice, {
      props: { error, ...props },
      slots,
      global: { plugins: [app.shell.i18n], provide: { [SHELL_KEY as symbol]: app.shell } },
      attachTo: document.body,
    });
  }

  it('says what failed and why in one red notice, with its one action', async () => {
    const wrapper = await notice(
      { title: "Couldn't reach staging-db." },
      { action: '<button data-testid="x.retry">Try again</button>' },
    );
    const box = wrapper.get('[data-slot="notice"]');
    expect(box.attributes('data-tone')).toBe('failed');
    expect(box.get('[data-slot="notice-text"]').text()).toBe(
      "Couldn't reach staging-db. The database refused the connection.",
    );
    expect(box.get('[data-slot="notice-action"]').text()).toBe('Try again');
    expect(wrapper.findAll('[data-slot="notice"]')).toHaveLength(1);
    wrapper.unmount();
  });

  it('folds the code and the full message under "Show the details"', async () => {
    const wrapper = await notice({});
    expect(wrapper.find('[data-testid="shared.errorBlock.code"]').exists()).toBe(false);
    const toggle = wrapper.get('[data-testid="shared.errorNotice.details.toggle"]');
    expect(toggle.text()).toBe('Show the details');
    await toggle.trigger('click');
    await settle();
    expect(wrapper.get('[data-testid="shared.errorBlock.code"]').text()).toContain('CONNECTION_REFUSED');
    expect(wrapper.get('[data-testid="shared.errorBlock.detail"]').text()).toContain(
      'password authentication',
    );
    wrapper.unmount();
  });
});
