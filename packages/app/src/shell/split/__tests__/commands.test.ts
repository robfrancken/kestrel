import { afterEach, describe, expect, it, vi } from 'vitest';

import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { panes } from '../model';

// WP 5.14 (plan §2.5, §3): the pane commands, their keys and menus, where focus goes and what the live region says.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

async function mount(): Promise<TestApp> {
  app = await mountTestApp({ features: [fixtureFeature], catalogs: [fixtureCatalog] });
  await openConnection(app, CONNECTION_IDS.localSqlite);
  return app;
}
const note = (a: TestApp, text: string): string =>
  a.shell.tabs.open({
    type: 'fixture.note',
    title: text,
    connectionId: CONNECTION_IDS.localSqlite,
    pinned: false,
    payload: { text },
  });
const paneIds = (a: TestApp): string[] =>
  panes(a.shell.workspace.current().groups.root).map((pane) => pane.id);
const said = (): string | undefined => byTestId('shell.split.announcer')?.textContent?.trim();
/** Runs a command as a keypress would, once the context keys have caught up with what the test opened. */
const run = async (a: TestApp, id: string, args?: unknown): Promise<void> => {
  await settle();
  await a.shell.commands.run(id, args, 'keybinding');
  await settle();
};
/** Two panes: a in the first, b in the second, which is active. */
async function twoPanes(): Promise<{ app: TestApp; a: string; b: string }> {
  const mounted = await mount();
  const a = note(mounted, 'a');
  const b = note(mounted, 'b');
  await run(mounted, 'app.splitRight');
  return { app: mounted, a, b };
}

const IDS = [
  'app.splitRight',
  'app.splitDown',
  'app.focusPane1',
  'app.focusPane2',
  'app.focusPane3',
  'app.focusPane4',
  'app.focusNextPane',
  'app.focusPreviousPane',
  'app.moveTabToNextPane',
  'app.moveTabToPreviousPane',
  'app.closePane',
];

describe('pane commands', () => {
  it('are all registered, with ⌘\\ and ⌘1–⌘4 the only default keys', async () => {
    const mounted = await mount();
    const keys = Object.fromEntries(
      IDS.map((id) => [id, mounted.shell.registry.commands.get(id)?.keybinding?.key ?? null]),
    );
    expect(keys).toEqual({
      'app.splitRight': 'Mod+\\',
      'app.splitDown': null,
      'app.focusPane1': 'Mod+1',
      'app.focusPane2': 'Mod+2',
      'app.focusPane3': 'Mod+3',
      'app.focusPane4': 'Mod+4',
      'app.focusNextPane': null,
      'app.focusPreviousPane': null,
      'app.moveTabToNextPane': null,
      'app.moveTabToPreviousPane': null,
      'app.closePane': null,
    });
    expect(mounted.shell.registry.commands.get('app.focusPane2')?.palette).toBe(false);
  });

  it('split right moves the tab into a new pane, focuses it and says so', async () => {
    const { app: mounted, b } = await twoPanes();
    expect(paneIds(mounted)).toHaveLength(2);
    expect(mounted.shell.workspace.activePane?.tabIds).toEqual([b]);
    expect(said()).toBe('Split. Pane 2 of 2.');
    expect(document.activeElement).toBe(byTestId(`shell.tab.${b}`));
  });

  it('split from a tab menu splits that tab’s pane; at four panes it shows the limit instead', async () => {
    const mounted = await mount();
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((text) => note(mounted, text)) as [
      string,
      string,
      string,
      string,
    ];
    await run(mounted, 'app.splitDown', { tabId: a });
    expect(paneOf(mounted, a)).toBe(1);
    expect(mounted.shell.workspace.activePane?.tabIds).toEqual([a]);
    await run(mounted, 'app.splitRight', { tabId: b });
    await run(mounted, 'app.splitRight', { tabId: c });
    expect(paneIds(mounted)).toHaveLength(4);
    const toast = vi.spyOn(mounted.shell.toasts, 'show');
    await run(mounted, 'app.splitRight', { tabId: d });
    expect(paneIds(mounted)).toHaveLength(4);
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'A window shows at most 4 panes.' }));
  });

  it('focus pane N exists only for the panes there are, and puts focus on its front tab', async () => {
    const { app: mounted, a } = await twoPanes();
    expect(mounted.shell.commands.enabled('app.focusPane2')).toBe(true);
    expect(mounted.shell.commands.enabled('app.focusPane3')).toBe(false);
    await run(mounted, 'app.focusPane1');
    expect(mounted.shell.workspace.activePane?.id).toBe(paneIds(mounted)[0]);
    expect(said()).toBe('Pane 1 of 2: Note a');
    expect(document.activeElement).toBe(byTestId(`shell.tab.${a}`));
    await run(mounted, 'app.focusNextPane');
    expect(mounted.shell.workspace.activePane?.id).toBe(paneIds(mounted)[1]);
    await run(mounted, 'app.focusNextPane');
    expect(mounted.shell.workspace.activePane?.id).toBe(paneIds(mounted)[0]);
  });

  it('focus pane N goes back to where focus last was in that pane, even past a tab that stops focusin', async () => {
    const { app: mounted, b } = await twoPanes();
    // The table tab stops focusin from bubbling (it reports the grid's focus itself).
    byTestId('shell.pane.1')
      ?.querySelector('[data-testid="shell.tabs"]')
      ?.addEventListener('focusin', (event) => event.stopPropagation());
    const inFirst = byTestId('shell.pane.1')?.querySelector<HTMLElement>(
      '[data-testid="shell.tabs.overflow"]',
    );
    inFirst?.focus();
    await settle();
    byTestId(`shell.tab.${b}`)?.focus();
    await settle();
    await run(mounted, 'app.focusPane1');
    expect(document.activeElement).toBe(inFirst);
  });

  it('move tab to next pane wraps, keeps focus with the tab and says where it went', async () => {
    const { app: mounted, a, b } = await twoPanes();
    note(mounted, 'c');
    await run(mounted, 'app.moveTabToNextPane', { tabId: b });
    expect(paneOf(mounted, b)).toBe(0);
    expect(said()).toBe('Moved Note b to pane 1.');
    expect(document.activeElement).toBe(byTestId(`shell.tab.${b}`));
    void a;
  });

  it('close pane moves its tabs to the pane before it and says so', async () => {
    const { app: mounted, a, b } = await twoPanes();
    await run(mounted, 'app.closePane');
    expect(paneIds(mounted)).toHaveLength(1);
    expect(mounted.shell.workspace.activePane?.tabIds).toEqual([a, b]);
    expect(said()).toBe('Pane closed. Its tabs moved to pane 1.');
    expect(mounted.shell.commands.enabled('app.closePane')).toBe(false);
  });

  it('closing the focused pane’s last tab puts focus in the pane left, not on the page', async () => {
    const { app: mounted, a, b } = await twoPanes();
    byTestId(`shell.tab.${b}`)?.focus();
    await run(mounted, 'app.closeTab');
    expect(paneIds(mounted)).toHaveLength(1);
    await settle();
    expect(document.activeElement).toBe(byTestId(`shell.tab.${a}`));
  });

  it('the Window menu has the pane commands, and a tab menu offers moves only with another pane', async () => {
    const { app: mounted, a } = await twoPanes();
    const windowMenu = mounted.shell.registry.menus
      .filter((m) => m.menu === 'app.window' && m.group === '7-panes')
      .map((m) => m.command);
    expect(windowMenu).toEqual([
      'app.splitRight',
      'app.splitDown',
      'app.focusNextPane',
      'app.focusPreviousPane',
      'app.closePane',
    ]);
    const openMenu = async (tabId: string) => {
      byTestId(`shell.tab.${tabId}`)?.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
      );
      await settle();
    };
    await openMenu(a);
    expect(byTestId(`shell.tab.${a}.menu.moveNext`)).not.toBeNull();
    expect(byTestId(`shell.tab.${a}.menu.splitRight`)).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await run(mounted, 'app.closePane');
    await openMenu(a);
    expect(byTestId(`shell.tab.${a}.menu.splitRight`)).not.toBeNull();
    expect(byTestId(`shell.tab.${a}.menu.moveNext`)).toBeNull();
  });
});

function paneOf(a: TestApp, tabId: string): number {
  return panes(a.shell.workspace.current().groups.root).findIndex((pane) => pane.tabIds.includes(tabId));
}

// WP 5.22: the live region speaks the language it was said in, so a language switch clears it.
describe('the live region and the language', () => {
  it('is cleared when the interface language changes', async () => {
    const { app: mounted } = await twoPanes();
    expect(said()).not.toBe('');
    mounted.shell.i18n.global.locale.value = 'de';
    await settle();
    expect(said()).toBe('');
  });
});
