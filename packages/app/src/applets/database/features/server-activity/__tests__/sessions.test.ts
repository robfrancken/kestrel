import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId } from '#app/shell/__tests__/harness';
import { ACTIVITY_TAB_TYPE } from '../feature';
import { disposeActivityTabs } from '../stores/activity';
import {
  CONNECTION_IDS,
  mountActivity,
  openActivity,
  rowOf,
  settle,
  until,
  waitFor,
  type ActivityApp,
} from './helpers';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// The Sessions view on the mock's prod-eu (WP 5.10 plan §2.9, ACT-1): session 4102 waits for 4101's open
// transaction; 4103 is idle; 17 is a server worker; the connection's own sessions are idle.

let app: ActivityApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeActivityTabs();
  vi.restoreAllMocks();
});

const ids = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="serverActivity.sessions.row"]')].map(
    (row) => row.dataset['processId'] ?? '',
  );
const tree = (): HTMLElement => byTestId('serverActivity.sessions.tree') as HTMLElement;
const press = async (key: string, init: KeyboardEventInit = {}): Promise<void> => {
  tree().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
  await settle();
};
const check = async (id: string): Promise<void> => {
  (await waitFor(id)).click();
  await settle(20);
};

describe('the Sessions view', () => {
  it('shows the blocked session under its blocker', async () => {
    app = await mountActivity();
    await openActivity(app);
    await until(() => rowOf('4102') !== null);
    expect(rowOf('4101')?.getAttribute('aria-level')).toBe('1');
    expect(rowOf('4102')?.getAttribute('aria-level')).toBe('2');
    expect(rowOf('4101')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('hides idle sessions and server workers until asked', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await until(() => rowOf('4101') !== null);
    expect(ids()).not.toContain('4103');
    expect(ids()).not.toContain('17');
    await check('serverActivity.toolbar.hideIdle');
    await until(() => rowOf('4103') !== null);
    await check('serverActivity.toolbar.hideBackground');
    await until(() => rowOf('17') !== null);
    expect(tab.payload.value).toMatchObject({ hideIdle: false, hideBackground: false });
    expect(app.shell.tabs.active()?.payload).toMatchObject({ hideIdle: false, hideBackground: false });
  });

  it('says a long-running session is long-running, in words', async () => {
    app = await mountActivity();
    await openActivity(app);
    await until(() => rowOf('4101') !== null);
    expect(rowOf('4101')?.textContent).toContain('long-running');
  });

  it('searches the sessions, and offers to clear the search when nothing matches', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await until(() => rowOf('4101') !== null);
    tab.search.value = 'fulfilment';
    await settle();
    expect(ids()).toEqual(['4102']);
    tab.search.value = 'no such session';
    await check('serverActivity.toolbar.hideIdle');
    await waitFor('serverActivity.empty.action');
    expect(byTestId('serverActivity.empty.action')?.textContent?.trim()).toBe('Clear search');
  });

  it("marks the connection's own sessions and refuses to stop them", async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await check('serverActivity.toolbar.hideIdle');
    await until(() => (tab.sessions.value?.items ?? []).some((p) => p.own));
    const own = tab.sessions.value?.items.find((p) => p.own);
    tab.selectedId.value = own?.id ?? null;
    await settle();
    expect(rowOf(own?.id ?? '')?.querySelector('[data-testid="serverActivity.sessions.own"]')).not.toBeNull();
    // Off, each button announces the reason, and drops it for another session.
    for (const id of ['serverActivity.detail.cancelQuery', 'serverActivity.detail.endSession']) {
      expect(inert(id)).toBe(true);
      expect(reasonOf(id)).toContain("this connection's own sessions");
    }
    await until(() => rowOf('4102') !== null);
    tab.selectedId.value = '4102';
    await settle();
    expect(inert('serverActivity.detail.endSession')).toBe(false);
    expect(reasonOf('serverActivity.detail.endSession')).toBeNull();
  });

  it('says in the row menu why an action is disabled, and drops the reason for a session it can act on', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await check('serverActivity.toolbar.hideIdle');
    await until(() => (tab.sessions.value?.items ?? []).some((p) => p.own));
    const own = tab.sessions.value?.items.find((p) => p.own);
    const openMenu = async (id: string): Promise<void> => {
      rowOf(id)?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      );
      await waitFor('serverActivity.menu');
      await settle();
    };
    await openMenu(own?.id ?? '');
    expect(byTestId('serverActivity.menu.endSession.reason')?.textContent).toContain(
      "this connection's own sessions",
    );
    byTestId('serverActivity.menu')?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    );
    await until(() => byTestId('serverActivity.menu') === null);
    await openMenu('4102');
    expect(byTestId('serverActivity.menu.endSession')).not.toBeNull();
    expect(byTestId('serverActivity.menu.endSession.reason')).toBeNull();
  });

  it('moves through the tree with the keyboard, the details following', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await until(() => rowOf('4102') !== null);
    tree().focus();
    await press('ArrowDown');
    expect(tab.selectedId.value).toBe('4101');
    await press('ArrowDown');
    expect(tab.selectedId.value).toBe('4102');
    expect(tree().getAttribute('aria-activedescendant')).toBe(rowOf('4102')?.id);
    expect(byTestId('serverActivity.detail.query')?.textContent).toContain("SET status = 'shipped'");
    // UI-27 (board NebActivity): the detail is a card titled with the session, and the row's doing is a badge.
    expect(byTestId('serverActivity.detail')?.querySelector('h3')?.textContent?.trim()).toBe('Session 4102');
    expect(
      rowOf('4102')?.querySelector('[data-testid="serverActivity.sessions.doing"] [data-slot="badge"]'),
    ).not.toBeNull();
    await press('ArrowLeft');
    expect(tab.selectedId.value).toBe('4101');
    await press('ArrowLeft');
    expect(rowOf('4102')).toBeNull();
    await press('ArrowRight');
    await until(() => rowOf('4102') !== null);
    await press('End');
    expect(tab.selectedId.value).toBe('4102');
    await press('Home');
    expect(tab.selectedId.value).toBe('4101');
  });

  it('copies the selected statement with Mod+C, from the grid only', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await until(() => rowOf('4101') !== null);
    const writes: string[] = [];
    vi.spyOn(app.shell.platform.clipboard, 'writeText').mockImplementation((text) => {
      writes.push(text);
      return Promise.resolve();
    });
    tab.selectedId.value = '4101';
    await settle();
    await press('c', { ctrlKey: true, metaKey: true });
    await until(() => writes.length > 0);
    expect(writes).toEqual(["UPDATE orders SET status = 'paid' WHERE id = 9001"]);
  });

  it('names what limits the list when the account lacks a privilege', async () => {
    app = await mountActivity(CONNECTION_IDS.stagingShop);
    // The mock's MySQL driver doesn't offer the command yet (PR 3); the tab itself works on it.
    app.shell.tabs.open({
      type: ACTIVITY_TAB_TYPE,
      title: 'Server activity',
      connectionId: CONNECTION_IDS.stagingShop,
      pinned: false,
      payload: {},
    });
    const note = await waitFor('serverActivity.sessions.limited', 5000);
    expect(note.textContent).toContain('The account lacks PROCESS.');
  });
});
