import { WorkspaceStateSchema, type TabState } from '@suite/contracts';
import { FileText } from '@lucide/vue';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildRegistry } from '#app/shell/registry';
import { panes } from '#app/shell/split/model';
import { DATABASE_APPLET, useWorkspaceStore } from '#app/shell/stores/workspace';
import { createTabService, type ShellTabs } from '../service';

let tabs: ShellTabs;
let workspace: ReturnType<typeof useWorkspaceStore>;
const closedLog: string[] = [];

beforeEach(() => {
  setActivePinia(createPinia());
  workspace = useWorkspaceStore();
  closedLog.length = 0;
  const registry = buildRegistry([
    {
      id: 'notes',
      tabTypes: [
        {
          type: 'note',
          component: () => Promise.resolve({}),
          icon: FileText,
          title: (tab) => tab.title,
          canClose: (tab) => !(tab.payload as { locked?: boolean }).locked,
          onClose: (tab) => void closedLog.push(tab.id),
        },
      ],
    },
  ]);
  tabs = createTabService(workspace, registry);
  workspace.setActiveConnection('c1');
});

const open = (title: string, extra: Partial<TabState> = {}): string =>
  tabs.open({ type: 'note', title, connectionId: 'c1', pinned: false, payload: {}, ...extra });
const titles = (): string[] => workspace.tabs.map((t) => t.title);

describe('tabs', () => {
  it('opens, activates, replaces and finds tabs', () => {
    const a = open('a');
    const b = open('b', { id: 'fixed' });
    expect(b).toBe('fixed');
    expect(tabs.active()?.id).toBe('fixed');
    open('c', { id: 'bg' });
    tabs.activate(a);
    open('a2', { id: 'a2' });
    const z = tabs.open(
      { type: 'note', title: 'z', connectionId: 'c1', pinned: false, payload: {} },
      { replaceId: 'a2', activate: false },
    );
    expect(titles()).toEqual(['a', 'b', 'c', 'z']);
    expect(tabs.active()?.id).toBe(z);
    expect(tabs.find((t) => t.title === 'c')?.id).toBe('bg');
  });

  it('refuses to open a tab without an active connection', () => {
    workspace.setActiveConnection(null);
    expect(() => open('x')).toThrow(/Open a connection/);
  });

  it('closes with the canClose and onClose hooks, activating a neighbour', async () => {
    const a = open('a');
    const b = open('b', { payload: { locked: true } });
    const c = open('c');
    tabs.activate(a);
    expect(await tabs.close(b)).toBe(false);
    expect(await tabs.close(a)).toBe(true);
    expect(closedLog).toEqual([a]);
    expect(tabs.active()?.id).toBe(b);
    expect(await tabs.close(c)).toBe(true);
    expect(titles()).toEqual(['b']);
  });

  it('keeps pinned tabs first, and skips them when closing others or to the right', async () => {
    const a = open('a');
    const b = open('b');
    const c = open('c');
    tabs.update(c, { pinned: true });
    expect(titles()).toEqual(['c', 'a', 'b']);
    tabs.move(b, 0);
    expect(titles()).toEqual(['c', 'b', 'a']);
    await tabs.closeOthers(a);
    expect(titles()).toEqual(['c', 'a']);
    open('d');
    await tabs.closeToRight(c);
    expect(titles()).toEqual(['c']);
    void b;
  });

  it('closes nothing to the right of a tab it does not know', async () => {
    open('a');
    open('b');
    await tabs.closeToRight('no-such-tab');
    expect(titles()).toEqual(['a', 'b']);
  });

  it('asks canClose once when the same tab is closed twice at the same time', async () => {
    let asked = 0;
    let answer: (ok: boolean) => void = () => undefined;
    const registry = buildRegistry([
      {
        id: 'slow',
        tabTypes: [
          {
            type: 'slow',
            component: () => Promise.resolve({}),
            icon: FileText,
            title: (tab) => tab.title,
            canClose: () => {
              asked++;
              return new Promise<boolean>((resolve) => (answer = resolve));
            },
          },
        ],
      },
    ]);
    const slowTabs = createTabService(workspace, registry);
    const id = slowTabs.open({ type: 'slow', title: 's', connectionId: 'c1', pinned: false, payload: {} });
    const first = slowTabs.close(id);
    const second = slowTabs.close(id);
    answer(true);
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(asked).toBe(1);
    expect(titles()).toEqual([]);
  });

  it('reopens closed tabs, newest first, keeping at most 20', async () => {
    for (let i = 0; i < 22; i++) open(`t${i}`);
    for (const tab of [...workspace.tabs]) await tabs.close(tab.id);
    expect(tabs.reopenClosed()).not.toBeNull();
    expect(titles()).toEqual(['t21']);
    let reopened = 1;
    while (tabs.reopenClosed()) reopened++;
    expect(reopened).toBe(20);
  });

  it('keeps the closed tab when the applet on screen has no shell tabs (UI clarity audit 2, item 2)', async () => {
    const a = open('a');
    await tabs.close(a);
    expect(tabs.canReopen()).toBe(true);
    workspace.setActiveApplet('sites');
    expect(tabs.canReopen()).toBe(false);
    expect(() => tabs.reopenClosed()).toThrow(/no shell tabs/);
    workspace.setActiveApplet(DATABASE_APPLET);
    expect(tabs.reopenClosed()).toBe(a);
    expect(tabs.canReopen()).toBe(false);
  });

  it('cycles with next and previous', () => {
    const a = open('a');
    open('b');
    const c = open('c');
    tabs.next();
    expect(tabs.active()?.id).toBe(a);
    tabs.previous();
    expect(tabs.active()?.id).toBe(c);
  });

  it('keeps each connection’s tabs', () => {
    open('a');
    workspace.setActiveConnection('c2');
    tabs.open({ type: 'note', title: 'b', connectionId: 'c2', pinned: false, payload: {} });
    expect(titles()).toEqual(['b']);
    workspace.setActiveConnection('c1');
    expect(titles()).toEqual(['a']);
  });
});

// WP 5.14 (plan §2.3): with panes, new tabs open in the active pane, a replaced tab keeps its pane, and the strip's
// operations stay within a pane.
describe('tabs in panes', () => {
  const paneIds = (): string[] => panes(workspace.current().groups.root).map((pane) => pane.id);
  const placement = (): string[][] =>
    panes(workspace.current().groups.root).map((pane) =>
      pane.tabIds.map((id) => workspace.tabs.find((t) => t.id === id)?.title ?? id),
    );
  const activePaneIndex = (): number => paneIds().indexOf(workspace.current().groups.activeGroupId);
  const tabOf = (id: string): TabState => workspace.tabs.find((t) => t.id === id) as TabState;
  /** A table in pane 1 and a query in pane 2, which is active. */
  const twoPanes = (): { a: string; b: string } => {
    const a = open('a');
    const b = open('b');
    expect(tabs.split('right', b)).not.toBeNull();
    return { a, b };
  };

  it('opens in the active pane; a replaced or activated tab brings its own pane forward', () => {
    const { a } = twoPanes();
    const c = open('c');
    expect(placement()).toEqual([['a'], ['b', 'c']]);
    expect(tabs.active()?.id).toBe(c);
    tabs.open(tabOf(a), { replaceId: a, activate: true });
    expect(placement()).toEqual([['a'], ['b', 'c']]);
    expect(activePaneIndex()).toBe(0);
    expect(tabs.active()?.id).toBe(a);
    tabs.activate(c);
    expect(activePaneIndex()).toBe(1);
    open('d', { id: 'quiet' });
    tabs.open(
      { type: 'note', title: 'e', connectionId: 'c1', pinned: false, payload: {} },
      { activate: false },
    );
    expect(placement()).toEqual([['a'], ['b', 'c', 'd', 'e']]);
    expect(tabs.active()?.id).toBe('quiet');
  });

  it('a replacement with a new id takes the old tab’s place in its pane', () => {
    const { a } = twoPanes();
    const z = tabs.open(
      { type: 'note', title: 'z', connectionId: 'c1', pinned: false, payload: {} },
      { replaceId: a, activate: false },
    );
    expect(placement()).toEqual([['z'], ['b']]);
    expect(panes(workspace.current().groups.root)[0]?.activeTabId).toBe(z);
    expect(activePaneIndex()).toBe(1);
  });

  it('closing the last tab of a pane closes it, and the pane before it becomes active', async () => {
    const { b } = twoPanes();
    expect(await tabs.close(b)).toBe(true);
    expect(placement()).toEqual([['a']]);
    expect(tabs.active()?.title).toBe('a');
  });

  it('close others and close to the right stay within the pane; close all empties every pane', async () => {
    const { a, b } = twoPanes();
    tabs.activate(a);
    open('x');
    tabs.activate(b);
    open('c');
    await tabs.closeOthers(b);
    expect(placement()).toEqual([['a', 'x'], ['b']]);
    await tabs.closeToRight(a);
    expect(placement()).toEqual([['a'], ['b']]);
    await tabs.closeAll();
    expect(placement()).toEqual([[]]);
  });

  it('next, previous and move stay within the active pane; a reopened tab lands in it', async () => {
    const { a, b } = twoPanes();
    const c = open('c');
    tabs.next();
    expect(tabs.active()?.id).toBe(b);
    tabs.previous();
    expect(tabs.active()?.id).toBe(c);
    tabs.move(c, 0);
    expect(placement()).toEqual([['a'], ['c', 'b']]);
    expect(tabs.active()?.id).toBe(c);
    tabs.activate(a);
    await tabs.close(c);
    expect(tabs.reopenClosed()).toBe(c);
    expect(placement()).toEqual([['a', 'c'], ['b']]);
    expect(activePaneIndex()).toBe(0);
  });

  it('split moves the tab into a new pane, keeps a pane’s only tab, and refuses a fifth pane', () => {
    const a = open('a');
    const alone = tabs.split('right', a);
    expect(placement()).toEqual([['a'], []]);
    expect(workspace.current().groups.activeGroupId).toBe(alone);
    expect(tabs.active()).toBeNull();
    open('b');
    open('c');
    expect(tabs.split('bottom')).not.toBeNull();
    expect(placement()).toEqual([['a'], ['b'], ['c']]);
    expect(tabs.split('right')).not.toBeNull();
    expect(paneIds()).toHaveLength(4);
    const before = JSON.stringify(workspace.current().groups);
    expect(tabs.split('right')).toBeNull();
    expect(JSON.stringify(workspace.current().groups)).toBe(before);
  });

  it('moves to a pane or a neighbour (wrapping), closes a pane into the one before it, focuses and resizes', () => {
    const { a, b } = twoPanes();
    const [p1, p2] = paneIds() as [string, string];
    const c = open('c');
    tabs.moveToPane(c, p1, 0);
    expect(placement()).toEqual([['c', 'a'], ['b']]);
    expect(activePaneIndex()).toBe(0);
    expect(tabs.moveToNeighbour(c, 1)).toBe(p2);
    expect(tabs.moveToNeighbour(a, -1)).toBe(p2);
    expect(placement()).toEqual([['b', 'c', 'a']]);
    tabs.split('right', b);
    const [q1, q2] = paneIds() as [string, string];
    tabs.focusPane(q1);
    expect(activePaneIndex()).toBe(0);
    tabs.resize([], [1, 3]);
    expect((workspace.current().groups.root as { sizes: number[] }).sizes).toEqual([0.25, 0.75]);
    tabs.closePane(q2);
    expect(placement()).toEqual([['c', 'a', 'b']]);
    expect(tabs.moveToNeighbour(a, 1)).toBeNull();
  });

  it('splitPane splits a given pane with a tab from any pane; the pane it emptied closes (WP 5.14 drag)', () => {
    const { a, b } = twoPanes();
    const [p1] = paneIds() as [string, string];
    const fresh = tabs.splitPane(p1, 'bottom', b);
    expect(placement()).toEqual([['a'], ['b']]);
    expect(paneIds()).toHaveLength(2);
    expect((workspace.current().groups.root as { direction: string }).direction).toBe('column');
    expect(workspace.current().groups.activeGroupId).toBe(fresh);
    expect(tabs.active()?.id).toBe(b);
    const c = open('c');
    const d = open('d');
    tabs.splitPane(paneIds()[0] as string, 'right', c);
    expect(paneIds()).toHaveLength(3);
    tabs.splitPane(paneIds()[0] as string, 'right', d);
    expect(paneIds()).toHaveLength(4);
    expect(tabs.splitPane(paneIds()[0] as string, 'left', a)).toBeNull();
    expect(tabs.splitPane('no-such-pane', 'left', a)).toBeNull();
  });

  it('keeps pinned tabs first within their pane', () => {
    const { a } = twoPanes();
    const c = open('c');
    tabs.update(c, { pinned: true });
    expect(placement()).toEqual([['a'], ['c', 'b']]);
    tabs.moveToPane(a, paneIds()[1] as string);
    expect(placement()).toEqual([['c', 'b', 'a']]);
  });

  it('a tab is visible as the front tab of a pane that shows, in the database applet, with Home closed', () => {
    const { a, b } = twoPanes();
    const c = open('c');
    expect([a, b, c].map((id) => tabs.visible(id))).toEqual([true, false, true]);
    workspace.narrow = true;
    expect([a, c].map((id) => tabs.visible(id))).toEqual([false, true]);
    workspace.narrow = false;
    workspace.home = true;
    expect(tabs.visible(a)).toBe(false);
    workspace.home = false;
    workspace.setActiveApplet('labs');
    expect(tabs.visible(a)).toBe(false);
    workspace.setActiveApplet(DATABASE_APPLET);
    workspace.setActiveConnection('c2');
    expect(tabs.visible(a)).toBe(false);
    expect(tabs.visible('no-such-tab')).toBe(false);
  });

  it('every operation leaves a snapshot the contract accepts', async () => {
    const { a, b } = twoPanes();
    const check = () => expect(WorkspaceStateSchema.safeParse(workspace.snapshot()).success).toBe(true);
    check();
    const c = open('c');
    tabs.moveToPane(c, paneIds()[0] as string);
    check();
    tabs.split('bottom', a);
    check();
    await tabs.close(b);
    check();
    tabs.reopenClosed();
    check();
    tabs.closePane(paneIds()[0] as string);
    check();
    await tabs.closeAll();
    check();
    expect(workspace.snapshot().database.connections[0]?.groups).toBeUndefined();
  });
});
