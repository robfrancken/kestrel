import type {
  CellValue,
  ColumnMeta,
  ConfirmationRequired,
  ConnectionState,
  DeepLink,
  DeepLinkProblem,
  DriverCapabilities,
  EditValue,
  EngineId,
  EnvironmentTag,
  ExplainPlan,
  FilterGroup,
  HandoffEnvelope,
  KeybindingSpec,
  MenuId,
  Settings,
  ObjectRef,
  OpenRequestSource,
  PreloadApi,
  SafeModeLevel,
  QueryParams,
  SafetyOrigin,
  SettingKey,
  SortSpec,
  SuiteError,
  TabState,
} from '@suite/contracts';
import type { GridColumn } from '@suite/grid';
import type { CoreClient } from '@suite/rpc';
import type { SqlEditorApi } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import type { AsyncComponentLoader, Component, Ref } from 'vue';

// Spec 02 §9.1–9.3: what features register and the services they get. WP 0.4 turns these into code; once merged,
// this file is authoritative and changes go through the contract change protocol (spec 02 §0, §12).

export type { CoreClient, KeybindingSpec, MenuId };

/** One tool of the suite (spec 00 §1.1, 02 §9.1), registered by `src/applets/<id>/applet.ts`. */
export interface AppletDefinition {
  /** Lowercase letters and digits; equals the folder name under src/applets/. */
  id: string;
  /** i18n key; the text is usually '{applet.<id>.title}'. */
  title: string;
  icon: Component;
  /** Position in the switcher. */
  order: number;
  /** i18n key: the title of the applet's own menu (APPLET_MENU) while it is on screen ("Scratchpad"); default "Query". */
  menuTitle?: string;
  setup?(ctx: FeatureContext): void | (() => void);
}

export interface FeatureDefinition {
  /** kebab-case; equals the folder name. */
  id: string;
  tabTypes?: TabTypeDefinition<unknown>[];
  commands?: CommandDefinition<unknown>[];
  menus?: MenuContribution[];
  panels?: PanelDefinition[];
  /** Views of a query result, shown as sub-tabs of the query tab's results area (WP 5.15). */
  resultViews?: ResultViewDefinition[];
  statusBarItems?: StatusBarItemDefinition[];
  /**
   * Items in the app's sidebar (UI design pass §1.1): at the top, above Home, the projects feature's Project switcher,
   * which shows only with `labs.projects` on; at the bottom, between Search and Settings, Notifications (UI-10).
   */
  sidebarItems?: SidebarItemDefinition[];
  /** Full pages in the main area, in front of Home or the applet (UI design pass §1.6): Settings, Projects. */
  pages?: PageDefinition[];
  /** Rendered next to the app at all times, for a suite-wide feature's dialogs (no connection or applet needed). */
  overlays?: AsyncComponentLoader[];
  settingsSections?: SettingsSectionDefinition[];
  /** Shown when the feature's applet has nothing open; at most one per applet (database: the connections feature). */
  welcomeView?: AsyncComponentLoader;
  setup?(ctx: FeatureContext): void | (() => void);
}

export type TabOf<P> = TabState & { payload: P };

/** Why a window's tabs are closing: the window closes (`window`) or the app quits (`quit`). */
export type CloseReason = 'window' | 'quit';
/** Asks the user about a tab's unsaved work: true once nothing is kept, false to keep the window open. */
export type ClosingAsk = () => Promise<boolean>;

export interface TabTypeDefinition<P> {
  /** e.g. 'query'. */
  type: string;
  /** Receives props `{ tab: TabState & { payload: P } }`. */
  component: AsyncComponentLoader;
  icon: Component;
  title(tab: TabOf<P>): string;
  /**
   * Whether `title` is a name (an object's, a file's, or one the user gave) rather than the app's own words: the strip
   * and the title bar mark it `translate="no"` (WP 5.22). Default: the app's words.
   */
  titleIsName?(tab: TabOf<P>): boolean;
  /** e.g. pending edits → ask. */
  canClose?(tab: TabOf<P>): boolean | Promise<boolean>;
  /**
   * Hunt 5 F11, F12: work the tab would lose when its window closes (`window`: the tab goes for good) or the app quits
   * (`quit`: the tab comes back on the next start, but not what only memory holds). Returns how to ask about it, as
   * canClose does (false keeps the window), or null when nothing would be lost. The shell brings the tab on screen
   * before it asks. Without it, closing the window or quitting never asks about the tab.
   */
  closing?(tab: TabOf<P>, reason: CloseReason): ClosingAsk | null | Promise<ClosingAsk | null>;
  onClose?(tab: TabOf<P>): void | Promise<void>;
  // Database 1.x §6.2 (WP 10.4): file-backed tabs.
  /**
   * Reactive. `modified` shows the tab strip's dot; `description` is its tooltip (a file's path); `count`, when the tab
   * can say how many changes wait, is the badge beside it in the explorer's Open list (UI-21, board NebTable).
   */
  status?(tab: TabOf<P>): { modified: boolean; description?: string; count?: number } | null;
  /** `workspace.hydrate` keeps the tab even when `startup.restoreTabs` is off (unsaved file text). */
  restoreAlways?(tab: TabOf<P>): boolean;
}

/**
 * Why a command is off (UI clarity audit 2, item 33): an i18n key, or one with params whose values are i18n keys too,
 * such as another command's title, so the reason names it as the palette and menus do.
 */
export type CommandReason = string | { key: string; params: Readonly<Record<string, string>> };

export interface CommandDefinition<A> {
  /** 'feature.action', see spec 03 §7. */
  id: string;
  /** i18n key. */
  title: string;
  /**
   * Values for the title's placeholders, already text (an applet's name, a number), not i18n keys: commands that share
   * a title key tell themselves apart with them ("Switch to {applet}"). Translate a title with `commandTitle`
   * (`services/commands.ts`), so they always apply.
   */
  titleParams?: Readonly<Record<string, string | number>>;
  category?: string;
  /**
   * i18n key of the other words people search the palette for this command by, comma-separated ("dump, pg_dump" for
   * Back up…). They match from the start of a word, and rank below every title match.
   */
  keywords?: string;
  icon?: Component;
  keybinding?: KeybindingSpec;
  /**
   * The focused SQL editor handles this command's key itself (an editor-internal key, spec 03 §7.2), so the app's
   * keyboard dispatch leaves it alone. It still shows in the palette and the keymap editor and can be rebound; the
   * owner passes the user's override to the editor's `keymap` prop.
   */
  editorKey?: boolean;
  when?(ctx: ContextKeys): boolean;
  /**
   * While `when` fails, the i18n key of why ("Only on a query tab"); null while it passes. The palette shows it next to
   * a matching command it can't run (UI clarity audit 2, item 33). Build both with `gate` (`shell/gate.ts`) so they
   * always agree; without it the palette says the command isn't available right now.
   */
  whyNot?(ctx: ContextKeys): CommandReason | null;
  /** Default true. */
  palette?: boolean;
  /** Active in every applet, not only its own (spec 03 §7.1). Default false. */
  global?: boolean;
  /**
   * A hand-off between applets (suite integration §5.5, suite principles §5): the link kinds it acts on, or
   * 'environment' for one that acts on a whole environment. It runs with `HandoffArgs`, and shows only while the applet
   * its id starts with is present. A command in HANDOFF_CATALOGUE must have one, and its args are validated against
   * the catalogue's envelope before it runs.
   */
  handoff?: {
    kinds: { applet: string; kind: string }[] | 'environment';
    /**
     * One line for the link confirmation sheet ("A query tab with this SQL"); the sheet adds the applet, Project and
     * environment. Required for a catalogue command with `link: true`.
     */
    describe?(payload: unknown, t: (key: string, params?: Record<string, unknown>) => string): string;
    /**
     * Where the thing it names lives, when the applet knows better than the envelope (UI-19): a Project id, null for
     * No project, or undefined to go by the envelope. The window switches there before the hand-off runs.
     */
    projectOf?(args: unknown): Promise<string | null | undefined>;
  };
  /** A palette verb scoped to the window's Project and environment (suite principles §5.4). */
  verb?: VerbDefinition;
  run(args: A, ctx: CommandContext): unknown;
}

/**
 * A palette verb (suite principles §5.4): with a Project active, the palette lists it first and runs its command with
 * the envelope (`projectId`, `environmentKey`, an empty payload) plus `query` when it takes an argument.
 */
export interface VerbDefinition {
  /** i18n key of the words the user types ("connect", "open", "timeline"). */
  phrase: string;
  /** The Project link the verb acts on; without it in the active environment the palette offers the link step. */
  needs?: { applet: string; kind: string };
  /** Text after the phrase becomes args.query ("open users" → { query: 'users' }); `placeholder` is an i18n key. */
  argument?: { placeholder: string };
}

/**
 * What a hand-off command runs with (suite principles §5.1): ids that resolve through the recipient's own configuration,
 * and the payload. Without a Project it asks for a target.
 */
export type HandoffArgs<P = unknown> = HandoffEnvelope<P>;

/** Opens, builds and copies links (suite principles §5.2). */
export interface LinkService {
  /**
   * Validates and opens a link. external: from an OpenRequest or an OS notification (always shows the sheet).
   * source: where the main process says an external link came from (02 §5.ba); it changes the sheet's wording only.
   */
  open(url: string, options: { external: boolean; source?: OpenRequestSource }): Promise<void>;
  /** The link for a catalogue command: the Project's file name (else its local name), the environment key and the
   *  payload; never the target id. INVALID_INPUT for a command that isn't on the link allowlist. */
  format(commandId: string, envelope: HandoffEnvelope): Promise<string>;
  /** Formats and puts the link on the clipboard. */
  copy(commandId: string, envelope: HandoffEnvelope): Promise<void>;
}

/**
 * A link the shell has validated, or why it refused it, for the presenter. `description` is the receiving command's
 * `handoff.describe` line; null when nobody registered the command (its applet isn't in this version).
 */
export type LinkRequest =
  | {
      external: boolean;
      source?: OpenRequestSource;
      link: DeepLink;
      problem: null;
      description: string | null;
    }
  | {
      external: boolean;
      source?: OpenRequestSource;
      link: null;
      problem: DeepLinkProblem;
      description: null;
    };

/**
 * Resolves a link against this machine's Projects, confirms it and runs its command (the handoffs feature registers
 * it); the default only refuses. A link never executes on arrival: its command opens UI, nothing more.
 */
export interface LinkPresenter {
  present(request: LinkRequest): Promise<void>;
}

/**
 * The menu of the applet on screen, between View and Window, titled by its `menuTitle` (hunt 5, design question 3). It
 * is the slot {applet.database} has used for Query since WP 0.4, so the menu needs no new MenuId (spec 02 §12).
 */
export const APPLET_MENU = 'app.query' satisfies MenuId;

export interface MenuContribution {
  menu: MenuId;
  /** May belong to another feature; hidden if not registered. */
  command: string;
  /**
   * A command whose entry in the same menu this one stands in for while it shows: the code applet's Close scratchpad
   * tab for the shell's Close tab.
   */
  replaces?: string;
  args?(ctx: MenuContext): unknown;
  /** Overrides the command title (an i18n key). */
  title?: string;
  group?: string;
  order?: number;
  when?(ctx: MenuContext): boolean;
  /**
   * `objectContext` only: shown when several objects are selected (`target.refs`), and only then. Default false:
   * the entry acts on one object and hides while several are selected.
   */
  multiple?: boolean;
  /**
   * `objectContext` only (hunt 8 D6): while the entry shows, the i18n key of why it can't be chosen now (a read-only
   * connection), or null when it can. The menu shows it disabled, with the reason as its tooltip.
   */
  disabledReason?(ctx: MenuContext): string | null;
}

export interface PanelDefinition {
  id: string;
  /** 'sidebar' panels stack in the left sidebar (the explorer tree is one). */
  location: 'sidebar' | 'right' | 'bottom';
  /** i18n key. */
  title: string;
  icon: Component;
  order?: number;
  component: AsyncComponentLoader;
  when?(ctx: ContextKeys): boolean;
}

/**
 * A view of a query result that another feature contributes (WP 5.15): the query tab shows it as a sub-tab of its
 * results area, after the results, and keeps its state in the tab's payload under its id. The query tab hosts it, so
 * neither feature imports the other; `query.showResultView { view, tabId?, resultId? }` opens it.
 */
export interface ResultViewDefinition {
  /** Lowercase letters, digits and dashes (isResultViewId): the sub-tab's id is `view:<id>`. */
  id: string;
  /** i18n key: the sub-tab's label. */
  title: string;
  /** Receives props `{ host: ResultViewHost }`; loaded when the sub-tab first shows. */
  component: AsyncComponentLoader;
  order?: number;
}

/** One result of the query tab, as its grid shows it now. */
export interface ResultViewSource {
  /** The result's own id, which its grid sub-tab keeps through sorts and filters. */
  id: string;
  /** What the grid shows: the result, or its sorted or filtered view (`results.view`). Read this one. */
  resultId: string;
  title: string;
  pinned: boolean;
  statementIndex: number | null;
  columns: readonly ColumnMeta[];
  /** Every row has arrived. */
  complete: boolean;
  rowCount: number;
  /** Cut at query.maxResultRows or a storage limit. */
  truncated: boolean;
}

/** What a query tab gives a result view it shows. */
export interface ResultViewHost {
  readonly tabId: string;
  readonly connectionId: string;
  /** Pinned results first, then the latest run's, as the sub-tabs list them. */
  readonly results: Readonly<Ref<readonly ResultViewSource[]>>;
  /** The result whose toolbar opened the view; null after a restore, or once that result is gone. */
  readonly openedFrom: Readonly<Ref<string | null>>;
  /** The saved query the tab edits. */
  readonly savedQueryId: Readonly<Ref<string | null>>;
  /** The view's own state from the tab's payload (JSON), or null. */
  state(): unknown;
  /** Keeps `value` (as JSON) in the tab's payload; false, keeping nothing, past 16 KiB of it. */
  setState(value: unknown): boolean;
  /** Closes the sub-tab and drops its state. */
  close(): void;
  /** Runs once, when the sub-tab or its tab closes. */
  onDispose(callback: () => void): void;
}

/** Whether `id` can name a result view: lowercase letters, digits and dashes, and no name an object already has. */
export function isResultViewId(id: string): boolean {
  return /^[a-z][a-z0-9-]{0,63}$/.test(id) && !(id in Object.prototype);
}

export interface StatusBarItemDefinition {
  id: string;
  align: 'left' | 'right';
  order: number;
  component: AsyncComponentLoader;
  when?(ctx: ContextKeys): boolean;
}

export interface SidebarItemDefinition {
  id: string;
  order: number;
  /** Above Home, or between Search and Settings. Default: 'top'. */
  group?: 'top' | 'bottom';
  /** Receives the prop `collapsed`: true while the sidebar shows icons only (a narrow window). */
  component: AsyncComponentLoader;
}

/**
 * Where a suite-wide section is listed in Settings (UI design pass §2): You, Safety and privacy, Projects and servers,
 * AI. An applet's sections are listed under Tools instead, together on that applet's page.
 */
export type SettingsGroup = 'you' | 'safety' | 'projects' | 'ai';

/** A page in the main area (UI design pass §1.6): something you spend time in, with a way back. */
export interface PageDefinition {
  /** 'feature' or 'feature.page', e.g. 'settings'. */
  id: string;
  /** i18n key: the page's name, for the main landmark and the title bar. */
  title: string;
  /** Receives the prop `params`: what `pages.open` was given. */
  component: AsyncComponentLoader;
}

/** The page on screen and what it was opened with. */
export interface OpenPage {
  id: string;
  params: unknown;
  /** The part of the page on screen, named by the page (`pages.section`); the breadcrumb's last part. */
  section?: string;
}

export interface PageService {
  /**
   * Shows a page in the main area, in front of Home or the applet, which stay as they were behind it; it replaces a
   * page already open. Throws NOT_FOUND for an id no feature registered.
   */
  open(id: string, params?: unknown): void;
  /** Back to where you were: Home or the applet behind the page. Does nothing without a page. */
  back(): void;
  /** Reactive: the page on screen, or null. */
  current(): OpenPage | null;
  /**
   * Names the part of the page on screen, already translated ("Appearance"), so the title bar reads "Settings /
   * Appearance"; null drops it. Opening a page starts without one. Does nothing without a page.
   */
  section(title: string | null): void;
}

export interface SettingsSectionDefinition {
  id: string;
  /** i18n key. */
  title: string;
  /** Sorts the pages of a group, and the sections of an applet's page. */
  order: number;
  /**
   * A suite-wide section's group: it is a page of its own there. A section of an applet leaves it out: it is a part
   * of that applet's page, under Tools.
   */
  group?: SettingsGroup;
  /**
   * The applet whose page lists the section, when a suite-wide feature owns it (the settings feature's Data grid is
   * {applet.database}'s). An applet's own features leave it out: the registry knows their applet from the folder.
   */
  applet?: string;
  /** Shown only while this returns true (a section behind a hidden setting). Default: always. */
  when?(settings: Settings): boolean;
  /** Auto-rendered from the settings schema. */
  keys?: SettingKey[];
  /** Of `keys`, the rarely changed ones: they fold under a "More: …" line that names them. */
  more?: SettingKey[];
  /**
   * The small grey headings that group a page's settings (UI-13): each maps the first key of a group to the heading's
   * i18n key. A search leaves them out.
   */
  headings?: Partial<Record<SettingKey, string>>;
  /** A custom section. */
  component?: AsyncComponentLoader;
  /** Above the section's cards (Settings v2): a picture of what its settings change, such as the Code editor's sample. */
  preview?: AsyncComponentLoader;
  /**
   * The page header's actions, on the right of the title (UI-13): a list page's one main button ("Add an account"),
   * or a ··· menu. Read from the page's first section.
   */
  actions?: AsyncComponentLoader;
}

/** One of the Project's environments, as Home's environment strip shows it (board Home v2). */
export interface HomeEnvironment {
  key: string;
  name: string;
  tag: EnvironmentTag;
  /** The window's environment: the one you're working in. */
  current: boolean;
}

/** A Project Home offers while the window has none: what the sidebar picker shows of it. */
export interface HomeProjectChoice {
  id: string;
  name: string;
  folder: string;
  /** Its environments' tags, as the picker's dots. */
  tags: EnvironmentTag[];
  /** Its folder is gone: it can't be picked. */
  missing: boolean;
  /** Its project file doesn't read. */
  fileError: boolean;
}

/** The Project Home is about (UI design pass §3, board Home), set by the projects feature. */
export interface HomeProjectDefinition {
  /**
   * Reactive. The window's Project: its name, its folder, its environments, and whether its project file doesn't read
   * (Home then says so). null (no Project, or Projects off) shows the welcome instead (board FirstRun).
   */
  current(): { name: string; folder: string; environments: HomeEnvironment[]; fileError?: boolean } | null;
  /** The header's Project button: the Project's settings. */
  openSettings(): unknown;
  /**
   * Reactive. The Projects to pick from while the window has none (the sidebar picker's list): Home lists them in place
   * of the welcome, which stays for no Projects at all. Empty or absent with none, or with Projects off.
   */
  choices?(): HomeProjectChoice[];
  /** Makes `projectId` the window's Project, as the sidebar picker does. */
  pick?(projectId: string): unknown;
  /** Beside the tools: the Project's recent work ("Activity"), in its own list card. Receives no props. */
  activity?: AsyncComponentLoader;
}

/** A sentence about an applet on Home, in words, with its status dot's tone when it has one. */
export interface HomeLine {
  text: string;
  tone?: 'success' | 'warning' | 'danger' | 'neutral';
}

/**
 * An applet's count on Home (board Home v2): a stat tile with the number, a short label and, under them, a status badge
 * or a fact (a host, in mono). Only what the core can say: an applet without one has no tile.
 */
export interface HomeStat {
  value: number;
  label: string;
  badge?: HomeLine;
  fact?: string;
}

/** What needs you in an applet (UI design pass principle 5): one sentence in words and the one button that helps. */
export interface HomeNotice {
  tone: 'failed' | 'needsYou';
  text: string;
  /** `label` is an i18n key. Home leaves for the applet once `run` has. */
  action: { label: string; run(): unknown };
}

/**
 * An applet's row under "Your tools for <Project>" (UI design pass §3), added by one of its features' `setup` through
 * `FeatureContext.home`. Home shows a row for every applet; one without a definition says what the applet is for.
 */
export interface HomeToolDefinition {
  /** The applet's id: the row shows its name and opens it. */
  applet: string;
  /** Reactive. The applet's state in the window's Project, as one sentence; null says what the applet is for. */
  state(): HomeLine | null;
  /** Reactive. What needs you there, if anything. Home shows one notice: a failure first, then by applet order. */
  notice?(): HomeNotice | null;
  /** Reactive. The applet's count in the window's Project, as a stat tile; null or absent shows none. */
  stat?(): HomeStat | null;
}

export interface HomeService {
  /** Sets the Project Home is about; returns the function that clears it. Throws INTERNAL when one is already set. */
  project(definition: HomeProjectDefinition): () => void;
  /** Adds an applet's row; returns the function that removes it. Throws INTERNAL on a second row for one applet. */
  tool(definition: HomeToolDefinition): () => void;
}

/**
 * Something Search finds by name (UI design pass principle 9, UI-19; board ShellPalette): a database, a site, a
 * scratchpad, a Server. The palette lists the window's Project's under "Go to" and the rest under "In other projects".
 */
export interface SearchItem {
  /** Unique within its source. */
  id: string;
  /** Its name: data, matched as typed. */
  title: string;
  /** The Projects it belongs to; empty when it belongs to none. */
  projectIds: readonly string[];
  /** Opens it in the window; the palette switches the window's Project first when it belongs elsewhere. */
  open(): Promise<unknown> | void;
}

/** One kind of thing a feature lets Search find. */
export interface SearchSourceDefinition {
  /** Unique, such as `database.connections`. */
  id: string;
  /** The applet it belongs to: its name labels the rows. */
  applet: string;
  icon: Component;
  /** The things, read each time the palette opens. A source that fails lists nothing. */
  items(): Promise<readonly SearchItem[]>;
}

export interface SearchService {
  /** Adds a source; returns the function that removes it. Throws INTERNAL on a second source with one id. */
  source(definition: SearchSourceDefinition): () => void;
}

export interface FeatureContext {
  core: CoreClient;
  commands: CommandService;
  tabs: TabService;
  panels: PanelService;
  dialogs: DialogService;
  toasts: ToastService;
  context: ContextKeyService;
  services: ServiceRegistry;
  platform: PlatformService;
  /** `plural` picks a message's plural form ("No sites | 1 site | {count} sites"). */
  i18n: { t(key: string, params?: Record<string, unknown>, plural?: number): string };
  /** Links to hand-offs (suite principles §5.2). */
  links: LinkService;
  /** Home's Project and its tools (UI design pass §3). */
  home: HomeService;
  /** What Search finds by name besides commands (UI-19). */
  search: SearchService;
  /** Full pages in the main area (UI design pass §1.6). */
  pages: PageService;
}

/**
 * The title bar's last part for an applet that keeps tabs of its own (`workspace.setAppletTab`), so it reads
 * "{applet} / scratch" as it does for the shell's tabs.
 */
export interface AppletTabCrumb {
  text: string;
  /** A name (a scratchpad's, a file's): never translated (WP 5.22). */
  name: boolean;
}

export interface TabService {
  open(
    tab: Omit<TabState, 'id'> & { id?: string },
    opts?: { activate?: boolean; replaceId?: string },
  ): string;
  close(tabId: string): Promise<boolean>;
  update(tabId: string, patch: Partial<Pick<TabState, 'title' | 'payload' | 'pinned'>>): void;
  active(): TabState | null;
  find(predicate: (tab: TabState) => boolean): TabState | null;
  /**
   * Reactive. The tab is on screen (WP 5.14): the front tab of a pane that shows, in the active connection, with the
   * database applet on screen and neither Home nor a page in front. The active tab is one of these; with split panes
   * there can be more.
   */
  visible(tabId: string): boolean;
}

export interface CommandService {
  execute<A>(id: string, args?: A): Promise<unknown>;
  exists(id: string): boolean;
  /** The command's title, translated, its params filled; undefined when no command has that id. */
  titleOf(id: string): string | undefined;
  /**
   * Hand-off commands for a link kind, or for a whole environment, whose applet is present (suite integration §5.5).
   */
  handoffsFor(target: { applet: string; kind: string } | 'environment'): CommandDefinition<unknown>[];
}

/** A prompt's other way to its value (DialogService.prompt's `pick`). */
export interface PromptPick {
  label: string;
  run(): Promise<string | null>;
}

export interface DialogService {
  confirm(opts: {
    title: string;
    message: string;
    confirmLabel: string;
    destructive?: boolean;
  }): Promise<boolean>;
  /**
   * `confirmLabel` names what the button does ("Rename", "Create folder", "Save"). `pick` adds a button beside the field
   * that finds its value another way (Quick connect's Browse…): the value it returns answers the prompt at once, and
   * null (cancelled) leaves the prompt open.
   */
  prompt(opts: {
    title: string;
    label: string;
    initial?: string;
    secret?: boolean;
    confirmLabel: string;
    pick?: PromptPick;
  }): Promise<string | null>;
  alert(opts: { title: string; message: string }): Promise<void>;
}

export interface ToastService {
  show(opts: {
    kind: 'info' | 'success' | 'warning' | 'error';
    title: string;
    /** Why, in words: it joins the title on the toast's one line ("title: reason"). */
    reason?: string;
    action?: { label: string; run(): void };
  }): void;
}

export interface ServiceRegistry {
  /** Replaces the default. */
  register<K extends keyof KnownServices>(id: K, impl: KnownServices[K]): void;
  get<K extends keyof KnownServices>(id: K): KnownServices[K];
}

export interface KnownServices {
  /** Default: a basic dialog (WP 0.4); replaced by WP 2.6. */
  executionConfirm: ExecutionConfirmService;
  /** Store provided by the shell (WP 0.4). */
  activeRow: ActiveRowContext;
  /** Default: refuses every link; replaced by the handoffs feature (suite principles §5.2). */
  linkPresenter: LinkPresenter;
  /** Default: no query tabs; replaced by the query feature (WP 5.17 plan §3.7.1). */
  queryEditor: QueryEditorService;
}

/**
 * A query tab on screen, for a feature that helps write its SQL (WP 5.17 plan §3.7.1: the AI assistant). Offsets are
 * the editor's UTF-16 document positions. It reads and shows; nothing in it runs anything.
 */
export interface QueryEditorHandle {
  tabId: string;
  connectionId: string | null;
  database: string | null;
  schema: string | null;
  dialect: SqlDialect;
  /** The selection, or the cursor as an empty range. */
  selection(): { from: number; to: number; text: string };
  /** The statement at `offset` (default: the cursor), or null. */
  statementAt(offset?: number): { from: number; to: number; sql: string } | null;
  /**
   * A failed statement of the last run: message `index`, or the first that failed. Null when there is none, or when
   * the text there has changed since it failed.
   */
  failed(index?: number): { from: number; to: number; sql: string; error: SuiteError } | null;
  /** The plan the Plan sub-tab shows, or null. */
  plan(): { sql: string; plan: ExplainPlan } | null;
  editor: Pick<SqlEditorApi, 'showSuggestion' | 'suggestionShowing' | 'cursorCoords' | 'focus'>;
}

export interface QueryEditorService {
  /** The query tab's handle while its editor is on screen; null otherwise. */
  byTab(tabId: string): QueryEditorHandle | null;
  /** The active tab's, when it is a query tab on screen. */
  active(): QueryEditorHandle | null;
}

export interface PanelService {
  open(panelId: string): void;
  close(location: 'right' | 'bottom'): void;
  toggle(panelId: string): void;
  active(location: 'sidebar' | 'right' | 'bottom'): string | null;
}

/** Spec 02 §9.2: the only keys a `when` clause may read. The shell maintains them. */
export interface ContextKeys {
  platform: 'darwin' | 'win32' | 'linux';
  /** The applet on screen; 'database' while it is the only one. */
  'applet.id': string;
  'connection.id': string | null;
  'connection.engine': EngineId | null;
  'connection.environment': EnvironmentTag | null;
  'connection.state': ConnectionState | null;
  'connection.capabilities': DriverCapabilities | null;
  'safety.level': SafeModeLevel | null;
  'tab.id': string | null;
  'tab.type': string | null;
  focus: 'editor' | 'grid' | 'sidebar' | 'palette' | 'dialog' | 'other';
  'grid.hasSelection': boolean;
  'grid.editable': boolean;
  'editor.hasSelection': boolean;
  'query.running': boolean;
  commandExists(id: string): boolean;
}

export interface ContextKeyService {
  /** Reactive. */
  get<K extends keyof ContextKeys>(key: K): ContextKeys[K];
  /** The shell, and the feature that owns the focused widget. */
  set<K extends keyof ContextKeys>(key: K, value: ContextKeys[K]): void;
}

export interface PlatformService {
  platform: 'darwin' | 'win32' | 'linux';
  /** False in browser mock mode (dialogs fall back to browser equivalents). */
  isElectron: boolean;
  openFile: PreloadApi['dialogs']['openFile'];
  saveFile: PreloadApi['dialogs']['saveFile'];
  openDirectory: PreloadApi['dialogs']['openDirectory'];
  openExternal(url: string): Promise<void>;
  showItemInFolder(path: string): void;
  clipboard: {
    readText(): Promise<string>;
    writeText(text: string): Promise<void>;
    /** One PNG image (WP 5.8: copy a diagram as an image). */
    writeImage(png: Blob): Promise<void>;
  };
}

export interface CommandContext {
  context: ContextKeys;
  source: 'palette' | 'keybinding' | 'menu' | 'api';
}

export type MenuContext = ContextKeys & {
  target?: {
    ref?: ObjectRef;
    /** Every selected object when several are (the explorer's multi-selection); `ref` is the one clicked. */
    refs?: ObjectRef[];
    connectionId?: string;
    tabId?: string;
    resultId?: string;
    /** The query result has commits laid over it: its stored rows, which Export… exports, are from before them. */
    committed?: boolean;
    /** The table browser's applied filters and sort, as plain data (its toolbar's Export… exports what it shows). */
    filters?: FilterGroup | null;
    sort?: SortSpec[];
  };
};

/** What `executionConfirm` asks about: the core's `ConfirmationRequired`, and where the statements came from. */
export type ExecutionConfirmRequest = ConfirmationRequired & {
  origin: SafetyOrigin;
  /**
   * One sentence from the caller, already translated, shown under the origin line as plain text (WP 5.9: "EXPLAIN
   * ANALYZE runs the statement"). `ConfirmationRequired` carries no text of its own.
   */
  note?: string;
  /**
   * The confirm button's text, already translated, when the origin's own wording isn't specific enough (WP 5.10:
   * "Cancel query", "End session"). Without it, the button says what the origin does.
   */
  action?: string;
  /**
   * The parameter values the statements run with (WP 5.13, Q6), listed under them with secret-looking names masked.
   * The confirmation's token covers them: confirming one set of values never runs another.
   */
  params?: QueryParams;
};

export interface ExecutionConfirmService {
  /** Show the confirmation; resolves true if the user confirmed. */
  confirm(request: ExecutionConfirmRequest): Promise<boolean>;
}

export interface ActiveRowContext {
  set(value: ActiveRow | null): void;
  /** Reactive. */
  get(): ActiveRow | null;
}

export interface ActiveRow {
  source: 'table' | 'result';
  tabId: string;
  resultId: string | null;
  columns: GridColumn[];
  rowIndex: number;
  values: readonly CellValue[];
  editable: boolean;
  /** Where results.cell and saveCell read this row's values: absent, `resultId` at `rowIndex`. An owner that shows
   *  rows elsewhere than its stored result has them (a derived view, rows moved up by a deleted one) says where; null
   *  when no stored row holds them (a commit updated or inserted the row). */
  stored?: { resultId: string; row: number } | null;
  /** Stages an edit when editable. */
  setValue?(columnKey: string, value: EditValue): void;
  // Database 1.x §3.3 (WP 10.1): foreign keys, offered by an owner that knows its table's structure.
  /** Stages several cells of this row as one undo step (a composite foreign key). */
  setValues?(values: Record<string, EditValue>): void;
  /** The owner's picker for a column; null when the column is in no foreign key. */
  foreignKeyLookup?(columnKey: string): ForeignKeyLookup | null;
  /** Foreign keys that point at this row's table; [] when none. */
  referencedBy?(): readonly RowReference[];
  // Database 1.x §4.2 (WP 10.2): bulk edit.
  /** Present when two or more rows are selected in an editable grid. */
  bulk?: ActiveRowBulk;
}

/** The selected rows of an editable grid, edited together in row detail (database 1.x §4.2). */
export interface ActiveRowBulk {
  /** At most 10,000; rows marked for deletion are left out. */
  readonly rows: readonly number[];
  readonly skipped: { deleted: number; overLimit: number };
  valueOf(columnKey: string): { same: true; value: CellValue } | { same: false };
  /** 'unique': a primary key or single-column unique key, which can't take one value on several rows. */
  blocked(columnKey: string): 'unique' | null;
  /** Stages the values on every row, as one undo step. */
  setValues(values: Record<string, EditValue>): void;
}

/** Searches the table a foreign key references, for the picker (database 1.x §3.3). */
export interface ForeignKeyLookup {
  /** The referenced table. */
  readonly target: ObjectRef;
  /** This row's column keys the key fills, in key order. */
  readonly columns: readonly string[];
  /** The choices for "Shown by". */
  readonly displayColumns: readonly string[];
  displayColumn(): string | null;
  setDisplayColumn(name: string | null): void;
  /** At most 50: the exact key match first, then display-column matches in key order. */
  search(text: string, signal: AbortSignal): Promise<ForeignKeyOption[]>;
}

/** A row of the referenced table: `values` are keyed by this row's column keys. */
export interface ForeignKeyOption {
  values: Record<string, CellValue>;
  label: string | null;
}

/** A foreign key in another table (or this one) that points at the active row's table. */
export interface RowReference {
  readonly table: ObjectRef;
  readonly constraint: string;
  /** The referencing table's columns. */
  readonly columns: readonly string[];
  count(signal: AbortSignal): Promise<number>;
  /** Opens the referencing table filtered to the rows that point at this row. */
  open(): Promise<void>;
}

/** Declares an applet (spec 02 §9.1). The shell discovers `applets/<id>/applet.ts` files automatically. */
export function defineApplet(def: AppletDefinition): AppletDefinition {
  return def;
}

/**
 * Declares a feature (spec 02 §9.1). The shell discovers `applets/<applet>/features/<id>/feature.ts` (an applet's
 * feature) and `features/<id>/feature.ts` (a suite-wide feature) automatically.
 */
export function defineFeature(def: FeatureDefinition): FeatureDefinition {
  return def;
}
