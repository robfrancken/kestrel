import { EDITOR_GROUPS_MAX } from '@suite/contracts';

import type { useWorkspaceStore } from '../stores/workspace';
import type { ShellTabs } from '../tabs/service';
import type { CommandDefinition, MenuContribution } from '../types';
import { panes, type Edge } from './model';
import type { PaneUi } from './ui';

// The pane commands (WP 5.14, plan §2.5), the shell's like every app.* command. Each says in the live region what it
// did with the panes (plan §3) and leaves focus in the pane it acted on.

type Workspace = ReturnType<typeof useWorkspaceStore>;

export interface PaneCommandDeps {
  /** Read when a command runs: the tab service is built after the registry. */
  readonly tabs: ShellTabs;
  workspace: Workspace;
  ui: PaneUi;
  t: (key: string, params?: Record<string, unknown>) => string;
  /** A tab's title as its strip shows it. */
  titleOf(tabId: string): string;
  /** Says the window shows as many panes as it can. */
  limit(): void;
}

type Args = { tabId?: string } | undefined;

export function paneCommands(deps: PaneCommandDeps): CommandDefinition<unknown>[] {
  const { workspace, ui, t } = deps;
  const list = () => (workspace.activeBucket ? panes(workspace.activeBucket.groups.root) : []);
  const numberOf = (paneId: string): number => list().findIndex((pane) => pane.id === paneId) + 1;
  const several = (): boolean => list().length > 1;
  const hasTab = (c: { 'tab.id': string | null }): boolean => c['tab.id'] !== null;
  /** The tab a command acts on: the one in its args (a tab's menu), else the active one. */
  const tabOf = (args: unknown): string | undefined =>
    (args as Args)?.tabId ?? workspace.activeTab?.id ?? undefined;

  /** Makes a pane active, focuses it and says which it is. */
  function show(paneId: string): void {
    deps.tabs.focusPane(paneId);
    const pane = list().find((p) => p.id === paneId);
    const where = { n: numberOf(paneId), count: list().length };
    ui.announce(
      pane?.activeTabId
        ? t('shell.split.announce.focused', { ...where, title: deps.titleOf(pane.activeTabId) })
        : t('shell.split.announce.focusedEmpty', where),
    );
    void ui.focus(paneId);
  }

  const split = (edge: Edge, id: string, title: string): CommandDefinition<unknown> => ({
    id,
    title,
    category: 'shell.category.window',
    when: hasTab,
    run: (args) => {
      if (list().length >= EDITOR_GROUPS_MAX) {
        deps.limit();
        return;
      }
      const paneId = deps.tabs.split(edge, tabOf(args));
      if (paneId === null) return;
      ui.announce(t('shell.split.announce.split', { n: numberOf(paneId), count: list().length }));
      void ui.focus(paneId);
    },
  });

  const step = (delta: 1 | -1, id: string, title: string): CommandDefinition<unknown> => ({
    id,
    title,
    category: 'shell.category.window',
    when: several,
    run: () => {
      const all = list();
      const at = all.findIndex((pane) => pane.id === workspace.activePane?.id);
      const next = all[(at + delta + all.length) % all.length];
      if (next) show(next.id);
    },
  });

  const move = (delta: 1 | -1, id: string, title: string): CommandDefinition<unknown> => ({
    id,
    title,
    category: 'shell.category.window',
    when: (c) => hasTab(c) && several(),
    run: (args) => {
      const tabId = tabOf(args);
      const landed = tabId === undefined ? null : deps.tabs.moveToNeighbour(tabId, delta);
      if (landed === null || tabId === undefined) return;
      ui.announce(t('shell.split.announce.moved', { title: deps.titleOf(tabId), n: numberOf(landed) }));
      void ui.focus(landed, 'tab');
    },
  });

  // ⌘1–⌘4 / Ctrl+1–4, for the panes there are; kept out of the palette, which has Focus next and previous pane.
  const focusN = Array.from({ length: EDITOR_GROUPS_MAX }, (_, i): CommandDefinition<unknown> => ({
    id: `app.focusPane${i + 1}`,
    title: `shell.command.focusPane${i + 1}`,
    category: 'shell.category.window',
    palette: false,
    keybinding: { key: `Mod+${i + 1}` },
    when: () => list().length > i,
    run: () => {
      const pane = list()[i];
      if (pane) show(pane.id);
    },
  }));

  return [
    { ...split('right', 'app.splitRight', 'shell.command.splitRight'), keybinding: { key: 'Mod+\\' } },
    split('bottom', 'app.splitDown', 'shell.command.splitDown'),
    ...focusN,
    step(1, 'app.focusNextPane', 'shell.command.focusNextPane'),
    step(-1, 'app.focusPreviousPane', 'shell.command.focusPreviousPane'),
    move(1, 'app.moveTabToNextPane', 'shell.command.moveTabToNextPane'),
    move(-1, 'app.moveTabToPreviousPane', 'shell.command.moveTabToPreviousPane'),
    {
      id: 'app.closePane',
      title: 'shell.command.closePane',
      category: 'shell.category.window',
      when: several,
      run: () => {
        const all = list();
        const at = all.findIndex((pane) => pane.id === workspace.activePane?.id);
        const closing = all[at];
        const into = all[at - 1] ?? all[at + 1];
        if (!closing || !into) return;
        deps.tabs.closePane(closing.id);
        ui.announce(t('shell.split.announce.closed', { n: numberOf(into.id) }));
        void ui.focus(into.id);
      },
    },
  ];
}

/** The Window menu's pane group. */
export function paneMenus(): MenuContribution[] {
  // Short labels in the menu, where the palette's titles explain more (hunt 5, design question 5).
  const short: Record<string, string> = {
    'app.splitRight': 'shell.menuItem.splitRight',
    'app.splitDown': 'shell.menuItem.splitDown',
    'app.closePane': 'shell.menuItem.closePane',
  };
  return [
    'app.splitRight',
    'app.splitDown',
    'app.focusNextPane',
    'app.focusPreviousPane',
    'app.closePane',
  ].map((command, order) => ({
    menu: 'app.window',
    command,
    group: '7-panes',
    order,
    ...(short[command] ? { title: short[command] } : {}),
  }));
}
