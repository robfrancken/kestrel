import { brand } from '@suite/brand';
import { suiteError } from '@suite/contracts';
import { House } from '@lucide/vue';

import { brandAppletName } from '#app/shared/applet-name';
import { paneCommands, paneMenus, type PaneCommandDeps } from './split/commands';
import { gate } from './gate';
import type { ShellTabs } from './tabs/service';
import type {
  AppletDefinition,
  CloseReason,
  CommandDefinition,
  FeatureDefinition,
  MenuContribution,
} from './types';

// The shell's own commands (spec 03 §7.1–7.2), registered like any feature's under the `app` id.

export interface AppFeatureDeps {
  tabs: ShellTabs;
  togglePanel(location: 'sidebar' | 'right' | 'bottom'): void;
  /** Whether the window shows a sidebar, right or bottom panel now (only a database connection workspace has them). */
  hasPanel(location: 'sidebar' | 'right' | 'bottom'): boolean;
  openPalette(): void;
  newWindow(): void;
  /** Asks about the window's unsaved work, then closes it (window-close.ts). */
  closeWindow(reason: CloseReason, insist: boolean): Promise<void>;
  toggleTheme(): Promise<void>;
  /** Registered applets, in switcher order. */
  applets: readonly AppletDefinition[];
  /** Shows an applet, leaving Home; throws NOT_FOUND for an id that isn't registered. */
  switchApplet(appletId: string): void;
  /** Whether Home is on screen (home design §2). */
  isHome(): boolean;
  showHome(): void;
  /** Runs a screen switch made by a shortcut, then focuses the new screen (UI hunt 3, #12). */
  switchByKey(change: () => void): void;
  openExternal(url: string): Promise<void>;
  /** Runs another feature's command (Help → Keyboard shortcuts opens settings). */
  execute(commandId: string, args?: unknown): Promise<unknown>;
  /** What the pane commands use (WP 5.14). */
  panes: PaneCommandDeps;
}

/**
 * Main's question before the window closes or the app quits (hunt 5 F11, F12): anything but a quit is the window's.
 * `insist` is a second quit while this page still owes the first an answer (close-guard.ts).
 */
const closeRequest = (args: unknown): { reason: CloseReason; insist: boolean } => {
  const raw = args as { reason?: unknown; insist?: unknown } | undefined;
  return { reason: raw?.reason === 'quit' ? 'quit' : 'window', insist: raw?.insist === true };
};

/** Whether the website is a GitHub repository, where the documentation and the issue tracker live. */
const ON_GITHUB = /^https:\/\/github\.com\/[^/]+\/[^/]+\/?$/.test(brand.website);

/** Where a bug report goes: the repository's new-issue page when the website is a GitHub repository. */
const ISSUE_URL = ON_GITHUB ? `${brand.website.replace(/\/$/, '')}/issues/new` : brand.website;

/**
 * Switching commands (spec 03 §7.1–7.2): by id, by position (⌥⌘1–9 / Ctrl+Alt+1–9) and "Go to" palette entries, and
 * Go to Home (⌥⌘0 / Ctrl+Alt+0, home design H2). From Home every applet is somewhere to go, even the only one.
 */
function appletCommands(deps: AppFeatureDeps): CommandDefinition<unknown>[] {
  const several = (): boolean => deps.applets.length > 1;
  const home: CommandDefinition<unknown> = {
    id: 'shell.home',
    title: 'shell.command.home',
    category: 'shell.category.window',
    icon: House,
    keybinding: { mac: 'Mod+Alt+0', key: 'Ctrl+Alt+0' },
    when: () => !deps.isHome(),
    run: () => deps.switchByKey(() => deps.showHome()),
  };
  const byId: CommandDefinition<{ appletId: string }> = {
    id: 'app.switchApplet',
    title: 'shell.command.switchApplet',
    category: 'shell.category.app',
    palette: false,
    run: ({ appletId }) => deps.switchApplet(appletId),
  };
  // Each names the applet it goes to, in rail order, so the keymap editor's rows differ; a number with no applet the
  // brand names keeps its number.
  const positionTitle = (i: number): Pick<CommandDefinition<unknown>, 'title' | 'titleParams'> => {
    const id = deps.applets[i]?.id;
    const name = id === undefined ? null : brandAppletName(id);
    return name !== null
      ? { title: 'shell.command.switchToApplet', titleParams: { applet: name } }
      : { title: 'shell.command.switchToAppletN', titleParams: { n: i + 1 } };
  };
  // One per applet, up to nine: the keymap lists no shortcut for an applet that isn't there (hunt 5, design question 6).
  const byPosition = Array.from(
    { length: Math.min(9, deps.applets.length) },
    (_, i): CommandDefinition<unknown> => ({
      id: `app.switchApplet${i + 1}`,
      ...positionTitle(i),
      category: 'shell.category.app',
      palette: false,
      keybinding: { mac: `Mod+Alt+${i + 1}`, key: `Ctrl+Alt+${i + 1}` },
      when: () => deps.applets[i] !== undefined && (several() || deps.isHome()),
      run: () => {
        const applet = deps.applets[i];
        if (applet) deps.switchByKey(() => deps.switchApplet(applet.id));
      },
    }),
  );
  const goTo = deps.applets.map((applet): CommandDefinition<unknown> => ({
    id: `app.goToApplet.${applet.id}`,
    title: applet.title,
    category: 'shell.category.goTo',
    icon: applet.icon,
    when: (c) => deps.isHome() || (several() && c['applet.id'] !== applet.id),
    run: () => deps.switchApplet(applet.id),
  }));
  return [home, byId, ...byPosition, ...goTo];
}

export function appFeature(deps: AppFeatureDeps): FeatureDefinition {
  const active = (): string => {
    const tab = deps.tabs.active();
    if (!tab) throw suiteError('NOT_FOUND', 'No tab is open');
    return tab.id;
  };
  /** The tab a tab command acts on: the one in its args (the tab strip's menu), else the active one. */
  const tabOf = (args: unknown): string => (args as { tabId?: string } | undefined)?.tabId ?? active();
  const hasTab = (c: { 'tab.id': string | null }): boolean => c['tab.id'] !== null;
  return {
    id: 'app',
    commands: [
      {
        id: 'app.commandPalette',
        title: 'shell.command.commandPalette',
        category: 'shell.category.app',
        palette: false,
        // ⌘K / Ctrl+K, as in the design language's mockup (design-language design §7 item 6).
        keybinding: { key: 'Mod+K' },
        run: () => deps.openPalette(),
      },
      {
        id: 'app.newWindow',
        title: 'shell.command.newWindow',
        category: 'shell.category.app',
        keybinding: { key: 'Mod+Shift+N' },
        run: () => deps.newWindow(),
      },
      {
        id: 'app.closeWindow',
        title: 'shell.command.closeWindow',
        category: 'shell.category.app',
        palette: false,
        // ⇧⌘W, as ⌘W closes tabs (hunt 5, F3); ⌘W closes the window too when there's nothing else to close.
        keybinding: { key: 'Mod+Shift+W' },
        run: (args) => {
          const { reason, insist } = closeRequest(args);
          return deps.closeWindow(reason, insist);
        },
      },
      {
        id: 'app.closeTab',
        title: 'shell.command.closeTab',
        category: 'shell.category.tabs',
        keybinding: { key: 'Mod+W' },
        ...gate([hasTab, 'shell.whyNot.noTab']),
        run: () => deps.tabs.close(active()),
      },
      {
        id: 'app.closeOtherTabs',
        title: 'shell.command.closeOtherTabs',
        category: 'shell.category.tabs',
        when: hasTab,
        run: (args) => deps.tabs.closeOthers(tabOf(args)),
      },
      {
        id: 'app.closeTabsToRight',
        title: 'shell.command.closeTabsToRight',
        category: 'shell.category.tabs',
        when: hasTab,
        run: (args) => deps.tabs.closeToRight(tabOf(args)),
      },
      {
        id: 'app.closeAllTabs',
        title: 'shell.command.closeAllTabs',
        category: 'shell.category.tabs',
        when: hasTab,
        run: () => deps.tabs.closeAll(),
      },
      {
        id: 'app.togglePinTab',
        title: 'shell.command.togglePinTab',
        category: 'shell.category.tabs',
        when: hasTab,
        run: (args) => {
          const tabId = tabOf(args);
          const tab = deps.tabs.find((t) => t.id === tabId);
          if (tab) deps.tabs.update(tabId, { pinned: !tab.pinned });
        },
      },
      {
        id: 'app.reopenClosedTab',
        title: 'shell.command.reopenClosedTab',
        category: 'shell.category.tabs',
        keybinding: { key: 'Mod+Shift+T' },
        // Only in the database applet, with a closed tab to reopen (UI clarity audit 2, item 2).
        ...gate([() => deps.tabs.canReopen(), 'shell.whyNot.noClosedTab']),
        run: () => deps.tabs.reopenClosed(),
      },
      {
        id: 'app.nextTab',
        title: 'shell.command.nextTab',
        category: 'shell.category.tabs',
        keybinding: { key: 'Ctrl+Tab' },
        when: (c) => c['tab.id'] !== null,
        run: () => deps.tabs.next(),
      },
      {
        id: 'app.previousTab',
        title: 'shell.command.previousTab',
        category: 'shell.category.tabs',
        keybinding: { key: 'Ctrl+Shift+Tab' },
        when: (c) => c['tab.id'] !== null,
        run: () => deps.tabs.previous(),
      },
      {
        id: 'app.toggleSidebar',
        title: 'shell.command.toggleSidebar',
        category: 'shell.category.view',
        when: () => deps.hasPanel('sidebar'),
        keybinding: { key: 'Mod+B' },
        run: () => deps.togglePanel('sidebar'),
      },
      {
        id: 'app.toggleRightPanel',
        title: 'shell.command.toggleRightPanel',
        category: 'shell.category.view',
        when: () => deps.hasPanel('right'),
        keybinding: { mac: 'Mod+Alt+B', key: 'Ctrl+Alt+B' },
        run: () => deps.togglePanel('right'),
      },
      {
        id: 'app.toggleBottomPanel',
        title: 'shell.command.toggleBottomPanel',
        category: 'shell.category.view',
        when: () => deps.hasPanel('bottom'),
        keybinding: { key: 'Mod+J' },
        run: () => deps.togglePanel('bottom'),
      },
      {
        id: 'app.toggleTheme',
        title: 'shell.command.toggleTheme',
        category: 'shell.category.view',
        run: () => deps.toggleTheme(),
      },
      {
        id: 'app.openDocs',
        title: ON_GITHUB ? 'shell.command.openDocsOnGitHub' : 'shell.command.openDocs',
        category: 'shell.category.help',
        run: () => deps.openExternal(brand.website),
      },
      {
        id: 'app.showShortcuts',
        title: 'shell.command.showShortcuts',
        category: 'shell.category.help',
        when: (c) => c.commandExists('settings.open'),
        run: () => deps.execute('settings.open', { section: 'keymap' }),
      },
      {
        id: 'app.reportIssue',
        title: 'shell.command.reportIssue',
        category: 'shell.category.help',
        run: () => deps.openExternal(ISSUE_URL),
      },
      ...appletCommands(deps),
      ...paneCommands(deps.panes),
    ],
    menus: [
      { menu: 'app.file', command: 'app.newWindow', group: '1-window' },
      { menu: 'app.file', command: 'app.closeWindow', group: '1-window', order: 1 },
      { menu: 'app.file', command: 'app.closeTab', group: '9-tabs' },
      { menu: 'app.file', command: 'app.reopenClosedTab', group: '9-tabs', order: 1 },
      { menu: 'app.view', command: 'app.commandPalette', group: '1-palette' },
      { menu: 'app.view', command: 'app.toggleSidebar', group: '2-layout' },
      // Menu labels stay short; the palette's titles explain more (hunt 5, design question 5).
      {
        menu: 'app.view',
        command: 'app.toggleRightPanel',
        group: '2-layout',
        order: 1,
        title: 'shell.menuItem.toggleRightPanel',
      },
      {
        menu: 'app.view',
        command: 'app.toggleBottomPanel',
        group: '2-layout',
        order: 2,
        title: 'shell.menuItem.toggleBottomPanel',
      },
      { menu: 'app.view', command: 'app.toggleTheme', group: '3-theme', title: 'shell.menuItem.toggleTheme' },
      { menu: 'app.help', command: 'app.openDocs', group: '1-docs', order: 1 },
      { menu: 'app.help', command: 'app.showShortcuts', group: '1-docs', order: 2 },
      { menu: 'app.help', command: 'app.reportIssue', group: '5-report', order: 1 },
      { menu: 'app.window', command: 'shell.home', group: '1-home' },
      // Then each applet with its ⌥⌘ number (hunt 5, design question 3).
      ...deps.applets.slice(0, 9).map((_, i): MenuContribution => ({
        menu: 'app.window',
        command: `app.switchApplet${i + 1}`,
        group: '1-home',
        order: i + 1,
      })),
      { menu: 'app.window', command: 'app.nextTab', group: '5-tabs' },
      { menu: 'app.window', command: 'app.previousTab', group: '5-tabs', order: 1 },
      { menu: 'app.window', command: 'app.togglePinTab', group: '6-tabs', order: 1 },
      { menu: 'app.window', command: 'app.closeOtherTabs', group: '6-tabs', order: 2 },
      { menu: 'app.window', command: 'app.closeTabsToRight', group: '6-tabs', order: 3 },
      { menu: 'app.window', command: 'app.closeAllTabs', group: '6-tabs', order: 4 },
      ...paneMenus(),
    ],
  };
}

/**
 * ⌘W / Ctrl+W with nothing else to close closes the window (hunt 5, F3), asking about its unsaved work first. A key runs
 * the first enabled command bound to it, in registration order, so the shell registers this after every other feature:
 * a tab, a scratchpad tab or anything else ⌘W closes comes first. A tab Home or a page hides is something to close all
 * the same: ⌘W leaves it and the window alone (Review Focus 3; the dev run of 2026-11-20), and ⇧⌘W still closes it.
 */
export function closeEmptyWindowFeature(
  execute: AppFeatureDeps['execute'],
  tabHidden: () => boolean,
): FeatureDefinition {
  return {
    id: 'close-empty-window',
    commands: [
      {
        id: 'app.closeEmptyWindow',
        title: 'shell.command.closeEmptyWindow',
        category: 'shell.category.app',
        palette: false,
        keybinding: { key: 'Mod+W' },
        when: () => !tabHidden(),
        run: () => execute('app.closeWindow'),
      },
    ],
  };
}
