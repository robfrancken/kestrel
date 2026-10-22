import type { TabState } from '@suite/contracts';
import { FileText } from '@lucide/vue';
import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, describe, expect, it } from 'vitest';

import { buildRegistry } from '#app/shell/registry';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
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
