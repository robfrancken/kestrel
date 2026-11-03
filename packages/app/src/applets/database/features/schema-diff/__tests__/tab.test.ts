import { afterEach, describe, expect, it, vi } from 'vitest';

import { duplicateIds, renderBefore } from '#app/shell/__tests__/harness';
import SchemaDiffTab from '../components/SchemaDiffTab.vue';
import {
  byTestId,
  CONNECTION_IDS,
  compared,
  mountDiff,
  openTab,
  run,
  settle,
  watchRequests,
  type TestApp,
} from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// The diff tree, the DDL view and the script pane (WP 5.12 Task 7.2), on the mock's fixed diff of local.sqlite:
// audit_log added, orders changed (a column, a foreign key and a comment), order_totals changed, legacy_orders removed
// with its foreign key.

vi.setConfig({ testTimeout: 60_000 });

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const row = (id: string) => byTestId(`schemaDiff.tree.row.${id}`);
const checked = (id: string) => row(id)?.getAttribute('aria-checked');
const press = (key: string, extra: KeyboardEventInit = {}) =>
  byTestId('schemaDiff.tree')?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...extra }));

async function ready(
  connectionId = CONNECTION_IDS.localSqlite,
  options: Parameters<typeof mountDiff>[1] = {},
) {
  app = await mountDiff(connectionId, options);
  await openTab(app);
  await compared(app);
  return app;
}

describe('the diff tree', () => {
  it('groups the items by kind, a table’s parts under it, destructive ones unchecked', async () => {
    await ready();
    expect(row('group:table')).not.toBeNull();
    expect(row('group:view')).not.toBeNull();
    expect(row('i2')?.getAttribute('aria-level')).toBe('2');
    expect(row('i3')?.getAttribute('aria-level')).toBe('3');
    expect(checked('i1')).toBe('true');
    expect(checked('i6')).toBe('false');
    expect(checked('group:table')).toBe('mixed');
    expect(row('i6')?.textContent).toMatch(/Destructive/);
  });

  it('moves with the arrows, checks with Space, checks a group with Shift+Space, and opens with Enter', async () => {
    await ready();
    byTestId('schemaDiff.tree')?.focus();
    press('Home');
    await settle();
    // The active descendant names the focused row's element (its id is per tree, WP 5.14).
    const active = () => {
      const id = byTestId('schemaDiff.tree')?.getAttribute('aria-activedescendant') ?? '';
      return document.getElementById(id)?.getAttribute('data-testid');
    };
    expect(active()).toBe('schemaDiff.tree.row.group:table');
    press('ArrowDown');
    await settle();
    expect(active()).toBe('schemaDiff.tree.row.i1');
    press(' ');
    await settle();
    expect(checked('i1')).toBe('false');
    press(' ', { shiftKey: true });
    await settle();
    expect(checked('group:table')).toBe('true');
    press('Enter');
    await settle();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('schemaDiff.ddl');
  });

  it('renders only the rows in view of a diff of 2,000 items', async () => {
    await ready(CONNECTION_IDS.prodEu, { scenario: 'huge' });
    expect(document.querySelectorAll('[role="treeitem"]').length).toBeLessThan(100);
  });

  it('shows the focused item’s DDL on each side', async () => {
    await ready();
    (row('i5') as HTMLElement).click();
    await settle(200);
    expect(byTestId('sql-diff-view')).not.toBeNull();
    // Both sides wrap: a side that scrolled sideways couldn't be scrolled from the keyboard.
    expect(byTestId('sql-diff-view')?.querySelectorAll('.cm-content.cm-lineWrapping')).toHaveLength(2);
  });
});

describe('the script pane', () => {
  it('scripts again once per pause in checking', async () => {
    await ready();
    const scripted = watchRequests(app!, 'diff.script');
    for (const id of ['i1', 'i3', 'i5']) (byTestId(`schemaDiff.tree.check.${id}`) as HTMLElement).click();
    await settle(400);
    expect(scripted).toHaveLength(1);
    expect(scripted[0]?.['selection']).not.toContain('i1');
  });

  it('switches to the Laravel migration, which can’t open in a query tab', async () => {
    const opened: unknown[] = [];
    await ready(CONNECTION_IDS.localSqlite, {
      stubs: [{ id: 'query.newTab', title: 'stub', run: (args) => void opened.push(args) }],
    });
    const open = () => byTestId('schemaDiff.script.openInQuery') as HTMLButtonElement;
    expect(inert('schemaDiff.script.openInQuery')).toBe(false);
    open().click();
    await settle();
    expect(opened).toEqual([
      { sql: expect.stringContaining('CREATE TABLE') as unknown, connectionId: CONNECTION_IDS.localSqlite },
    ]);
    (byTestId('schemaDiff.script.format.laravel') as HTMLElement).click();
    await settle(300);
    expect(byTestId('schemaDiff.script')?.textContent).toMatch(/DB::unprepared/);
    expect(inert('schemaDiff.script.openInQuery')).toBe(true);
  });

  it('says why the script’s actions are disabled, and that Open in query tab needs SQL', async () => {
    await ready(CONNECTION_IDS.localSqlite, {
      stubs: [{ id: 'query.newTab', title: 'stub', run: () => undefined }],
    });
    const reason = (action: string): string | null => reasonOf(`schemaDiff.script.${action}`);
    expect(reason('copy')).toBeNull();
    expect(reason('openInQuery')).toBeNull();
    (byTestId('schemaDiff.tree.selectNone') as HTMLElement).click();
    await settle(400);
    for (const action of ['copy', 'save', 'openInQuery', 'apply'])
      expect(reason(action)).toBe('Check at least one difference first');
    expect(inert('schemaDiff.script.apply')).toBe(true);
    (byTestId('schemaDiff.tree.selectAll') as HTMLElement).click();
    await settle(400);
    expect(reason('apply')).toBeNull();
    (byTestId('schemaDiff.script.format.laravel') as HTMLElement).click();
    await settle(300);
    expect(reason('openInQuery')).toBe('Switch the script format to SQL first');
    expect(reason('copy')).toBeNull();
  });

  it('says why the target connection can’t be changed, and lets the source change', async () => {
    await ready();
    expect(byTestId('schemaDiff.target.connection.reason')?.getAttribute('title')).toBe(
      'The target is this tab’s connection: use Swap source and target to compare the other way',
    );
    expect(byTestId('schemaDiff.source.connection.reason')?.hasAttribute('title')).toBe(false);
    expect((byTestId('schemaDiff.source.connection') as HTMLSelectElement).disabled).toBe(false);
  });

  it('scrolls the script in a box the keyboard can reach', async () => {
    await ready();
    // The read-only editor's own scroller can't take the focus (axe scrollable-region-focusable).
    const box = byTestId('schemaDiff.script.text.scroll');
    expect(box?.getAttribute('tabindex')).toBe('0');
    expect(box?.getAttribute('aria-label')).toBe('Script');
    expect(box?.contains(byTestId('schemaDiff.script.text'))).toBe(true);
  });

  it('copies the script', async () => {
    await ready();
    const writeText = vi.spyOn(app!.shell.featureContext.platform.clipboard, 'writeText').mockResolvedValue();
    await run(app!, 'schemaDiff.copyScript');
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('CREATE TABLE'));
  });

  it('saves the script where the user says, as a new file in the browser', async () => {
    await ready();
    const ctx = app!.shell.featureContext;
    vi.spyOn(ctx.dialogs, 'prompt').mockResolvedValue('/mock/project/queries/diff.sql');
    const writes = watchRequests(app!, 'sqlFiles.write');
    await run(app!, 'schemaDiff.saveScript');
    await settle(50);
    expect(writes).toEqual([
      expect.objectContaining({ path: '/mock/project/queries/diff.sql', expect: 'new', encoding: 'utf8' }),
    ]);
  });

  it('saves through the save dialog in the desktop app, which asked about replacing already', async () => {
    await ready();
    const ctx = app!.shell.featureContext;
    Object.defineProperty(ctx.platform, 'isElectron', { value: true, configurable: true });
    const saveFile = vi.spyOn(ctx.platform, 'saveFile').mockResolvedValue('/mock/project/queries/diff.sql');
    const writes = watchRequests(app!, 'sqlFiles.write');
    await run(app!, 'schemaDiff.saveScript');
    await settle(50);
    expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'schema-diff.sql' }));
    expect(writes).toEqual([expect.objectContaining({ expect: 'any' })]);
  });
});

// WP 5.14 (plan §2.4): two diff tabs on screen at once, as split panes show them.
describe('two diff tabs on screen', () => {
  it('share no element id, and Enter in one tree focuses its own definitions', async () => {
    const opened = await ready();
    const tab = opened.shell.tabs.active();
    const off = renderBefore(opened, SchemaDiffTab, { tab });
    await settle(50);
    expect(duplicateIds()).toEqual([]);
    // The app's own tree comes second in the document; its Enter must not focus the first copy's definitions.
    const trees = document.querySelectorAll<HTMLElement>('[data-testid="schemaDiff.tree"]');
    expect(trees).toHaveLength(2);
    const mine = trees[1] as HTMLElement;
    mine.focus();
    for (const key of ['Home', 'ArrowDown', 'Enter']) {
      mine.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      await settle();
    }
    expect(document.activeElement?.getAttribute('data-testid')).toBe('schemaDiff.ddl');
    expect(opened.el.contains(document.activeElement)).toBe(true);
    off();
  });
});
