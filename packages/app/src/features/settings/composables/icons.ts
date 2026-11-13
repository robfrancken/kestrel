import type { SettingKey } from '@suite/contracts';
import {
  Activity,
  Bell,
  CaseUpper,
  Bot,
  CircleSlash,
  Camera,
  Braces,
  Code,
  Download,
  Flag,
  Gauge,
  History,
  LayoutGrid,
  Layers,
  List,
  ListOrdered,
  Play,
  RotateCw,
  Rows3,
  ScrollText,
  Globe,
  HardDrive,
  Keyboard,
  Lock,
  Network,
  Palette,
  PenLine,
  RefreshCw,
  Server,
  Settings,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Square,
  SquareCode,
  SunMoon,
  Timer,
  Type,
  UserRound,
  WrapText,
  Wrench,
  Zap,
} from '@lucide/vue';
import type { Component } from 'vue';

// The icons of Settings v2 (UI design pass §1b, boards Set*): each suite-wide page's, keyed by its section id (an
// applet's page takes the applet's own icon), and the grey icon a row takes when its page has none of its own yet.

const PAGES: Readonly<Record<string, Component>> = {
  general: Settings,
  appearance: Palette,
  editor: Code,
  keymap: Keyboard,
  accounts: UserRound,
  protection: Shield,
  privacy: Lock,
  network: Network,
  servers: Server,
  sync: RefreshCw,
  ai: Sparkles,
  mcp: Bot,
  language: Globe,
};

/** A row's own icon (boards Set*), by setting key; a row without one takes its page's. */
const ROWS: Partial<Readonly<Record<SettingKey, Component>>> = {
  'general.language': Globe,
  'startup.restoreTabs': RotateCw,
  'query.confirmCloseWithTransaction': History,
  'updates.autoCheck': Download,
  'updates.channel': Flag,
  'shell.editorCommand': SquareCode,
  'notifications.os': Bell,
  'timeline.retention': History,
  'appearance.theme': SunMoon,
  'appearance.shape': Square,
  'appearance.density': Rows3,
  'appearance.uiFontSize': Type,
  'appearance.reducedMotion': Zap,
  'editor.fontFamily': Type,
  'editor.fontSize': Type,
  'editor.tabSize': List,
  'editor.lineNumbers': ListOrdered,
  'editor.wordWrap': WrapText,
  'editor.autocomplete': Sparkles,
  'editor.keyBindings': Keyboard,
  'editor.formatKeywordCase': CaseUpper,
  'query.stopOnError': Square,
  'query.statementTimeoutSeconds': Timer,
  'grid.fontFamily': Type,
  'grid.fontSize': Type,
  'grid.nullText': CircleSlash,
  'grid.pageSize': Rows3,
  'grid.rowNumbers': ListOrdered,
  'grid.alternateRows': Rows3,
  'query.maxResultRows': Rows3,
  'connections.connectTimeoutSeconds': Timer,
  'connections.sshKeepaliveSeconds': Activity,
  'connections.maxSessions': Layers,
  'history.retentionDays': History,
  'history.maxEntries': History,
  'snapshots.maxGiB': HardDrive,
  'snapshots.autoKeep': Camera,
  'transfer.toolPaths': Wrench,
  'query.parameterStyles': Braces,
  'code.phpBinary': SquareCode,
  'code.timeoutSeconds': Timer,
  'code.history.maxRuns': History,
  'code.history.keepOutput': ScrollText,
  'code.lens.slowQueryMs': Gauge,
};

/** A group's icon, by its heading's locale key; a group without one takes its page's. */
const GROUPS: Readonly<Record<string, Component>> = {
  'settings.heading.language': Globe,
  'settings.heading.startup': Play,
  'settings.heading.updates': Download,
  'settings.heading.editorCommand': SquareCode,
  'settings.heading.notifications': Bell,
  'settings.heading.theme': Palette,
  'settings.heading.layout': LayoutGrid,
  'settings.heading.motion': Zap,
  'settings.heading.text': Type,
  'settings.heading.typing': PenLine,
  'settings.heading.runSql': Play,
  'code.settings.heading.running': Play,
  'code.settings.heading.history': History,
  'code.settings.heading.queries': Gauge,
};

export const rowIcon = (key: SettingKey): Component | undefined => ROWS[key];
export const groupIcon = (heading: string): Component | undefined => GROUPS[heading];

/** A suite-wide page's icon; a page without one (a test's, a later feature's) gets the sliders. */
export function pageIcon(id: string): Component {
  return PAGES[id] ?? SlidersHorizontal;
}

/** A page's icon: an applet's page takes the applet's own, any other its page's. */
export function pageIconOf(
  page: { id: string; applet: string | null },
  applets: readonly { id: string; icon: Component }[],
): Component {
  return (
    (page.applet !== null ? applets.find((a) => a.id === page.applet)?.icon : undefined) ?? pageIcon(page.id)
  );
}
