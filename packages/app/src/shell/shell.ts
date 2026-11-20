import { brand, withBrand } from '@suite/brand';
import { EDITOR_GROUPS_MAX, suiteError, SuiteErrorException } from '@suite/contracts';
import type { Pinia } from 'pinia';
import { computed, shallowRef, watch, watchEffect, type ComputedRef, type Ref } from 'vue';

import { createShellI18n, englishCatalog, type ShellI18n } from '../i18n';
import { availableLanguages, languageLoaders, withPseudoLanguages } from '../i18n/catalogs';
import { applyLanguage } from '../i18n/language';
import { createLanguageSwitcher } from '../i18n/switcher';
import type { ShellPlatform } from '../platform';
import { switchProjectFirst } from '#app/shared/composables/switch-project';
import { commandTitle, createCommands, type CommandRegistry } from '../services/commands';
import { createContextKeys } from '../services/context-keys';
import { createCoreConnection, type CoreConnection, type CoreConnector } from '../services/core';
import { createDialogs, type ShellDialogs } from '../services/dialogs';
import { installKeyboard, modalOpen } from '../services/keyboard';
import { buildKeymap, type Keymap } from '../services/keybindings';
import { createLinkService, isAppLink, refuseLinks } from '../services/links';
import { buildMenuModel, createMenuSync } from '../services/menu';
import { createPanelService } from '../services/panels';
import { createActiveRow, createServiceRegistry } from '../services/service-registry';
import { createTabService, type ShellTabs } from './tabs/service';
import { createCustomThemes } from '../services/custom-themes';
import { accentSource, applyAccent, applyTheme, builtinResolver, chainResolvers } from '../services/theme';
import { createToasts } from '../services/toasts';
import { appFeature, closeEmptyWindowFeature } from './app-feature';
import { createHome, keepFocusAcrossScreens, leaveHomeOnActivation, type Home } from './home';
import { createSearch, type Search } from './search';
import { createPageService } from './pages';
import { autosaveWorkspace, loadWorkspace } from './persistence';
import { buildRegistry, type FeatureEntry, type Registry } from './registry';
import { panes } from './split/model';
import { createPaneUi, type PaneUi } from './split/ui';
import { titleOf } from './tabs/title';
import { useConnectionsStore } from './stores/connections';
import { useSettingsStore } from './stores/settings';
import { DATABASE_APPLET, useWorkspaceStore } from './stores/workspace';
import type {
  AppletDefinition,
  ContextKeys,
  ContextKeyService,
  FeatureContext,
  FeatureDefinition,
  PanelService,
  ServiceRegistry,
  ToastService,
} from './types';
import { useLogger } from './logger';
import { createWindowClose } from './window-close';

// The shell (WP 0.4): one object that owns the services, the registry and the stores, and wires them together.

export interface ShellOptions {
  connector: CoreConnector;
  platform: ShellPlatform;
  /** Applets, from `applets/<id>/applet.ts`. Without any, everything runs as the database applet with no switcher. */
  applets?: AppletDefinition[];
  /** Features to register after the shell's own `app` feature; a plain definition is suite-wide. */
  features: (FeatureDefinition | FeatureEntry)[];
  /** Translations from the features' locales/en.json files. */
  catalogs?: Record<string, unknown>[];
  pinia: Pinia;
  /** Validate every core result (tests). */
  validateResults?: boolean;
  /** A connection to open once started: a window opened for it ("Open in new window", main's `?connectionId=`). */
  connectionId?: string | null;
}

export interface Shell {
  core: CoreConnection;
  registry: Registry;
  i18n: ShellI18n;
  context: ContextKeyService & { readonly view: ContextKeys };
  commands: CommandRegistry;
  keymap: ComputedRef<Keymap>;
  tabs: ShellTabs;
  panels: PanelService & {
    toggleLocation(location: 'sidebar' | 'right' | 'bottom'): void;
    available(location: 'sidebar' | 'right' | 'bottom'): boolean;
  };
  dialogs: ShellDialogs;
  toasts: ToastService;
  services: ServiceRegistry;
  platform: ShellPlatform;
  /** Whether the command palette is open. */
  palette: Ref<boolean>;
  /** The panes' live region and focus (WP 5.14). */
  paneUi: PaneUi;
  /** Home's Project and applet rows (UI design pass §3). */
  home: Home;
  /** What Search finds besides commands (UI-19). */
  search: Search;
  /** What every feature's `setup` receives. */
  featureContext: FeatureContext;
  workspace: ReturnType<typeof useWorkspaceStore>;
  connections: ReturnType<typeof useConnectionsStore>;
  settings: ReturnType<typeof useSettingsStore>;
  /** Connects, loads settings, connections and the workspace, then sets up the features. */
  start(): Promise<void>;
  dispose(): void;
}

export function createShell(options: ShellOptions): Shell {
  const { platform, pinia } = options;
  const workspace = useWorkspaceStore(pinia);
  const connections = useConnectionsStore(pinia);
  const settings = useSettingsStore(pinia);
  const palette = shallowRef(false);
  const paneUi = createPaneUi();
  const dialogs = createDialogs();
  const languages = availableLanguages(import.meta.env.DEV);
  const i18n = createShellI18n(options.catalogs ?? [], withBrand, languages);
  const t = (key: string, params?: Record<string, unknown>, plural?: number): string =>
    plural === undefined ? i18n.global.t(key, params ?? {}) : i18n.global.t(key, params ?? {}, plural);
  const toasts = createToasts(t);
  const core = createCoreConnection(options.connector, {
    windowId: platform.windowId,
    ...(options.validateResults ? { validateResults: true } : {}),
    reopen: (connectionId) => reopenConnection(connectionId),
  });

  // In switcher order, as the registry sorts them: ⌥⌘1–9 and the "Go to" entries follow it, not discovery's.
  const applets = [...(options.applets ?? [])].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  /** Shows an applet, leaving Home and closing a page. */
  const switchApplet = (appletId: string): void => {
    if (!applets.some((a) => a.id === appletId))
      throw suiteError('NOT_FOUND', `Applet ${appletId} is not registered`);
    workspace.reveal();
    workspace.setActiveApplet(appletId);
  };
  const screenFocus = keepFocusAcrossScreens(workspace, document);
  const home = createHome();
  const search = createSearch();

  // The registry needs the tab service, and the tab service needs the registry: the app feature reads them lazily.
  const registry = buildRegistry(
    [
      appFeature({
        get tabs() {
          return tabs;
        },
        togglePanel: (location) => panels.toggleLocation(location),
        hasPanel: (location) => panels.available(location),
        openPalette: () => (palette.value = true),
        newWindow: () => platform.newWindow(),
        closeWindow: (reason, insist) => windowClose.request(reason, insist),
        toggleTheme: () =>
          settings.set(
            'appearance.theme',
            document.documentElement.classList.contains('dark') ? 'light' : 'dark',
          ),
        applets,
        switchApplet,
        isHome: () => workspace.home && workspace.page === null,
        showHome: () => {
          workspace.page = null;
          workspace.home = true;
        },
        switchByKey: (change) => void screenFocus.switchTo(change),
        openExternal: (url) => platform.openExternal(url),
        // Called only once the shell is built, when a command runs.
        execute: (id, args) => commands.execute(id, args),
        panes: {
          get tabs() {
            return tabs;
          },
          workspace,
          ui: paneUi,
          t,
          titleOf: (tabId) => {
            const tab = workspace.tabs.find((candidate) => candidate.id === tabId);
            return tab ? titleOf(registry, tab) : '';
          },
          limit: () =>
            toasts.show({ kind: 'info', title: t('shell.split.limit', { max: EDITOR_GROUPS_MAX }) }),
        },
      }),
      ...options.features,
      // Last: ⌘W reaches it only when nothing registered before it can close anything.
      closeEmptyWindowFeature(
        (id, args) => commands.execute(id, args),
        () => workspace.covered && workspace.activeTab !== null,
      ),
    ],
    applets,
  );
  const tabs: ShellTabs = createTabService(workspace, registry);
  const windowClose = createWindowClose({
    workspace,
    registry,
    tabs,
    switchApplet,
    close: () => platform.closeWindow(),
    warn: useLogger().warn,
  });
  // Showing a panel shows the applet it belongs to: it leaves Home and closes a page.
  const layoutPanels = createPanelService(workspace, registry);
  const panels: Shell['panels'] = {
    ...layoutPanels,
    open: (panelId) => {
      workspace.reveal();
      layoutPanels.open(panelId);
    },
    toggle: (panelId) => {
      workspace.reveal();
      layoutPanels.toggle(panelId);
    },
    toggleLocation: (location) => {
      workspace.reveal();
      layoutPanels.toggleLocation(location);
    },
  };
  const pages = createPageService(workspace, registry, screenFocus);
  const context = createContextKeys(platform.platform, (id) => registry.commands.has(id));
  // A hand-off for another Project's thing switches the window there first (UI-19), through the projects feature.
  const commands = createCommands(registry, context.view, switchApplet, {
    current: () =>
      settings.settings['labs.projects'] ? (workspace.activeProject?.projectId ?? null) : undefined,
    switchTo: (projectId, command) => switchProjectFirst(featureContext, projectId, commandTitle(command, t)),
  });
  const services = createServiceRegistry({
    executionConfirm: { confirm: (request) => dialogs.confirmExecution(request) },
    activeRow: createActiveRow(),
    linkPresenter: refuseLinks,
    queryEditor: { byTab: () => null, active: () => null },
  });
  const links = createLinkService({
    scheme: brand.executableName,
    core: () => core.client,
    presenter: () => services.get('linkPresenter'),
    describe: (commandId, payload) => {
      try {
        return registry.commands.get(commandId)?.handoff?.describe?.(payload, t) ?? null;
      } catch {
        return null;
      }
    },
    clipboard: platform.clipboard,
    toasts,
    t,
  });
  const keymap = computed(() =>
    buildKeymap(
      [...registry.commands.values()].map((c) => ({
        commandId: c.id,
        spec: c.keybinding,
        scope: c.global === true ? null : (registry.appletOf.command.get(c.id) ?? null),
      })),
      settings.settings['keymap.overrides'],
      platform.platform,
    ),
  );
  const featureContext: FeatureContext = {
    core: core.client,
    commands: {
      execute: (id, args) => commands.execute(id, args),
      exists: (id) => commands.exists(id),
      titleOf: (id) => {
        const command = commands.get(id);
        return command && commandTitle(command, t);
      },
      handoffsFor: (target) => commands.handoffsFor(target),
    },
    tabs,
    panels,
    dialogs,
    toasts,
    context,
    services,
    platform,
    i18n: { t },
    links,
    home: {
      project: (definition) => home.project(definition),
      tool: (definition) => home.tool(definition),
    },
    search: { source: (definition) => search.source(definition) },
    pages,
  };

  const disposers: (() => void)[] = [];

  const reopening = new Map<string, Promise<boolean>>();
  /** Opens a connection in this window, through the connections feature when it is there (its prompts and errors). */
  async function openInWindow(connectionId: string): Promise<void> {
    if (commands.exists('connections.open')) {
      await commands.execute('connections.open', { connectionId });
      return;
    }
    connections.opened(await core.client.connections.open({ id: connectionId }));
    workspace.setActiveConnection(connectionId);
  }

  /** Resolves once the database applet is on screen: Home, a page or another applet may be in front of it. */
  function databaseOnScreen(): Promise<void> {
    if (workspace.appletOnScreen === DATABASE_APPLET) return Promise.resolve();
    return new Promise((resolve) => {
      const stop = watch(
        () => workspace.appletOnScreen,
        (applet) => {
          if (applet !== DATABASE_APPLET) return;
          stop();
          resolve();
        },
      );
    });
  }

  /**
   * Opens the window's connection again after the core lost it (an app restart, a core restart; spec 01 §9), through
   * the connections feature when it is there, so its progress, prompts and errors show. Only the connection on screen
   * reopens, once the database applet is on screen: a call made behind Home or another applet (a restored tab loading
   * there) waits for it, so the reopen's prompts never show over another screen (UI hunt 4). When it fails the window
   * goes back to its welcome view, and nothing retries behind the user's back.
   */
  function reopenConnection(connectionId: string, background = false): Promise<boolean> {
    if (workspace.activeConnectionId !== connectionId) return Promise.resolve(false);
    let pending = reopening.get(connectionId);
    if (pending) return pending;
    pending = (async () => {
      await databaseOnScreen();
      if (workspace.activeConnectionId !== connectionId) return false;
      try {
        if (commands.exists('connections.open')) {
          const opened = await commands.execute('connections.open', {
            connectionId,
            ...(background ? { background: true } : {}),
          });
          // The feature has shown why; the calls waiting on it fail with the same reason.
          const failure = connections.states[connectionId]?.error;
          if (opened === false)
            throw failure
              ? new SuiteErrorException(failure)
              : suiteError('CONNECTION_LOST', `Connection ${connectionId} could not be reopened`);
        } else connections.opened(await core.client.connections.open({ id: connectionId }));
        return true;
      } catch (error) {
        if (workspace.activeConnectionId === connectionId) workspace.setActiveConnection(null);
        throw error;
      }
    })().finally(() => reopening.delete(connectionId));
    reopening.set(connectionId, pending);
    return pending;
  }

  async function refreshFromCore(): Promise<void> {
    await connections.refresh(core.client);
    settings.settings = await core.client.settings.get();
  }

  async function start(): Promise<void> {
    await core.start();
    disposers.push(await settings.load(core.client));
    disposers.push(connections.listen(core.client));
    await connections.refresh(core.client);
    await loadWorkspace(
      core.client,
      workspace,
      platform.windowId,
      settings.get('startup.restoreTabs'),
      registry.applets.map((a) => a.id),
      (tab) => registry.tabTypes.get(tab.type)?.restoreAlways?.(tab) ?? false,
    );
    // The app opens on Home (home design H4), unless the window was opened for a connection.
    workspace.home = (options.connectionId ?? null) === null;
    disposers.push(leaveHomeOnActivation(workspace), () => screenFocus.stop());
    disposers.push(autosaveWorkspace(core.client, workspace));
    disposers.push(core.onReconnected(() => void refreshFromCore().catch(() => undefined)));
    disposers.push(platform.onCoreRestart(() => core.reconnect()));

    // Context keys the shell maintains (spec 02 §9.2).
    disposers.push(
      watchEffect(() => {
        context.set('applet.id', workspace.activeApplet);
        const id = workspace.activeConnectionId;
        const config = connections.active;
        const info = connections.activeInfo;
        context.set('connection.id', id);
        context.set('connection.engine', config?.engine ?? null);
        context.set('connection.environment', config?.environment ?? null);
        context.set('connection.state', id === null ? null : (connections.states[id]?.state ?? 'closed'));
        context.set('connection.capabilities', info?.capabilities ?? null);
        context.set('safety.level', info?.safety.level ?? null);
        // A tab hidden behind Home or a page isn't the tab commands act on.
        const tab = workspace.covered ? null : workspace.activeTab;
        context.set('tab.id', tab?.id ?? null);
        context.set('tab.type', tab?.type ?? null);
      }),
    );

    // Custom themes resolve through the core and restyle the window when their file changes (theming design §5).
    const customThemes = createCustomThemes(core.client);
    disposers.push(() => customThemes.dispose());
    disposers.push(core.onReconnected(() => void customThemes.refresh()));
    disposers.push(
      applyTheme(
        computed(() => settings.settings),
        {
          resolver: chainResolvers(builtinResolver, customThemes.resolver),
          onMissing: (id) =>
            toasts.show({ kind: 'warning', title: t('settings.themes.toast.missing', { id }) }),
          setBackground: (hex) => platform.setBackground(hex),
        },
      ),
    );
    // The interface language (WP 5.22): `general.language`, else the OS's languages.
    disposers.push(
      applyLanguage(
        computed(() => settings.settings),
        {
          switcher: createLanguageSwitcher(i18n, {
            loaders: withPseudoLanguages(languageLoaders(), languages, () =>
              englishCatalog(options.catalogs ?? []),
            ),
            fill: withBrand,
            english: i18n.global.getLocaleMessage('en'),
          }),
          available: languages,
          preferred: () => navigator.languages,
        },
      ),
    );
    disposers.push(
      applyAccent(
        computed(() =>
          accentSource(
            connections.active,
            settings.settings['labs.projects'] ? workspace.environmentTag : null,
          ),
        ),
        (color) => platform.setAccent(color),
      ),
    );
    disposers.push(
      installKeyboard(document, {
        keymap: () => keymap.value,
        commands,
        context: context.view,
        modalOpen: () => modalOpen(document),
      }),
    );

    const menu = createMenuSync(
      () =>
        buildMenuModel({
          registry,
          commands,
          keymap: keymap.value,
          context: context.view,
          platform: platform.platform,
          t,
        }),
      (model) => platform.setMenuModel(model),
    );
    disposers.push(
      watch(
        // Home and pages aren't context keys, but Go to Home's enabled state follows them; the pane commands', the pane
        // count.
        // The labels follow the interface language.
        () => [
          i18n.global.locale.value,
          keymap.value,
          JSON.stringify(context.view),
          workspace.home,
          workspace.page,
          workspace.activeBucket ? panes(workspace.activeBucket.groups.root).length : 0,
        ],
        () => menu.schedule(),
        { immediate: true },
      ),
      () => menu.dispose(),
    );
    disposers.push(
      platform.onMenuCommand((id, args) => void commands.run(id, args, 'menu').catch(() => undefined)),
    );
    disposers.push(
      platform.onOpenRequest((request) => {
        // The app's own links (suite principles §5.2) always show the confirmation sheet; anything else is quick connect.
        if (request.kind === 'url' && isAppLink(request.url, brand.executableName)) {
          const source = request.source;
          void links.open(request.url, { external: true, ...(source && { source }) }).catch(() => undefined);
          return;
        }
        if (!commands.exists('connections.quickConnect')) return;
        const url = request.kind === 'url' ? request.url : request.path;
        void commands.execute('connections.quickConnect', { url }).catch(() => undefined);
      }),
    );

    for (const applet of registry.applets) {
      const dispose = applet.setup?.(featureContext);
      if (dispose) disposers.push(dispose);
    }
    for (const feature of registry.features) {
      const dispose = feature.setup?.(featureContext);
      if (dispose) disposers.push(dispose);
    }

    // A window opened for a connection opens it; a reload of that window keeps the connection it has since shown.
    const requested = options.connectionId ?? null;
    if (requested !== null && workspace.activeConnectionId === null)
      void openInWindow(requested).catch(() => undefined);

    // A restored window shows a connection the core hasn't opened: showing it is using it, so it reopens once the
    // database applet is on screen. A restored window opens on Home (home design H4), and the reopen waits behind it:
    // its prompts (host key, password) wait for the applet instead of showing over Home, and as the core cancels a
    // prompt nobody answers within PROMPT_TIMEOUT_MS, waiting to ask is how none is dropped (UI hunt 4).
    disposers.push(
      watch(
        () =>
          [
            workspace.appletOnScreen,
            workspace.activeConnectionId,
            workspace.activeConnectionId !== null &&
              connections.infos[workspace.activeConnectionId] !== undefined,
          ] as const,
        ([applet, id, known]) => {
          if (applet === DATABASE_APPLET && id !== null && !known)
            void reopenConnection(id, true).catch(() => undefined);
        },
        { immediate: true },
      ),
    );
  }

  return {
    core,
    registry,
    i18n,
    context,
    commands,
    keymap,
    tabs,
    panels,
    dialogs,
    toasts,
    services,
    platform,
    palette,
    paneUi,
    home,
    search,
    featureContext,
    workspace,
    connections,
    settings,
    start,
    dispose() {
      for (const dispose of disposers.splice(0).reverse()) dispose();
      core.close();
    },
  };
}
