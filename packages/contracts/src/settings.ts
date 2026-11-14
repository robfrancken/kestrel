import { z } from 'zod';

import { EnvironmentTagSchema, SafeModeLevelSchema, type EnvironmentTag } from './connections';
import { suiteError } from './errors';
import { PARAMETER_STYLES, ParameterStyleSchema, type ParameterStyle } from './params';
import { DEFAULT_SAFETY_LADDER, SafetyLadderSchema } from './protection';
import { DEFAULT_SAFE_MODE_LEVELS } from './safety';
import { SnippetLibrarySchema, type Snippet } from './snippets';
import { DEFAULT_THEME_FOR_KIND, ThemeIdSchema } from './themes';
import { TimelineRetentionSchema } from './timeline';
import { KeybindingSpecSchema } from './ui';
import { ReviewRoleSchema } from './applets/review/checklists';
import { defaultMonitorRules, MonitorRulesSchema } from './applets/monitor/alerts';
import { MONITOR_VULN_SOURCES } from './applets/monitor/feeds';

// Spec 02 §11. Settings is defined by this one schema, defaults included. Adding a key is a contract change (§12).

const int = (min: number, max = Number.MAX_SAFE_INTEGER) => z.number().int().min(min).max(max);

/** `plugins.registryUrl`: empty, an https URL, or an http URL to a loopback host; never with a user or password. */
function isRegistryUrl(value: string): boolean {
  if (value === '') return true;
  try {
    const url = new URL(value);
    // No credentials in it: the setting is plain text, and a mirror needs none.
    if (url.username !== '' || url.password !== '') return false;
    if (url.protocol === 'https:') return true;
    const host = url.hostname.replace(/^\[|\]$/g, '');
    return (
      url.protocol === 'http:' &&
      (host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host))
    );
  } catch {
    return false;
  }
}

export const SettingsSchema = z.object({
  'appearance.theme': z.enum(['system', 'light', 'dark']).default('system'),
  // Theming design §3 (TH3): the theme each mode uses.
  'appearance.lightTheme': ThemeIdSchema.default(DEFAULT_THEME_FOR_KIND.light),
  'appearance.darkTheme': ThemeIdSchema.default(DEFAULT_THEME_FOR_KIND.dark),
  'appearance.density': z.enum(['compact', 'comfortable']).default('compact'),
  // The UI design pass (2026-11-12): body text is 14 px, secondary text 13 px (the type scale's 12/13 step).
  'appearance.uiFontSize': int(11, 16).default(14),
  // Design-language design §2.3 (DL4): corner radii, independent of the theme.
  'appearance.shape': z.enum(['crisp', 'soft']).default('crisp'),
  // Design-language design §2.4: no motion even when the OS doesn't ask for it (the OS setting is always honoured too).
  'appearance.reducedMotion': z.boolean().default(false),
  'startup.restoreTabs': z.boolean().default(true),
  'updates.autoCheck': z.boolean().default(true),
  'updates.channel': z.enum(['stable', 'beta']).default('stable'),
  'editor.fontFamily': z.string().default(''), // '' = system monospace
  'editor.fontSize': int(9, 24).default(13),
  'editor.tabSize': int(1, 8).default(2),
  'editor.lineNumbers': z.boolean().default(true),
  'editor.wordWrap': z.boolean().default(false),
  'editor.autocomplete': z.boolean().default(true),
  // Database 1.x §5.2 (WP 10.3): Vim keys in query tabs' editors; room for more modes later.
  'editor.keyBindings': z.enum(['default', 'vim']).default('default'),
  'editor.formatKeywordCase': z.enum(['upper', 'lower', 'preserve']).default('upper'),
  'grid.fontFamily': z.string().default(''),
  'grid.fontSize': int(9, 20).default(12),
  'grid.nullText': z.string().default('NULL'),
  'grid.pageSize': int(100, 100_000).default(1000),
  'grid.rowNumbers': z.boolean().default(true),
  'grid.alternateRows': z.boolean().default(true),
  'query.maxResultRows': int(0).default(1_000_000), // 0 = unlimited
  'query.stopOnError': z.boolean().default(true),
  'query.statementTimeoutSeconds': int(0).default(0), // 0 = none
  'query.confirmCloseWithTransaction': z.boolean().default(true),
  // WP 4.1 for WP 5.13: the placeholder styles the editor treats as parameters.
  'query.parameterStyles': z
    .array(ParameterStyleSchema)
    .max(PARAMETER_STYLES.length)
    .refine((styles) => new Set(styles).size === styles.length, 'Each style at most once')
    .default((): ParameterStyle[] => [...PARAMETER_STYLES]),
  'history.maxEntries': int(0).default(100_000), // 0 = unlimited
  'history.retentionDays': int(0).default(180), // 0 = keep forever
  'connections.connectTimeoutSeconds': int(1).default(15),
  'connections.sshKeepaliveSeconds': int(1).default(15),
  'connections.maxSessions': int(2, 32).default(8),
  'connections.ssmPluginPath': z.string().max(1000).default(''), // WP 4.1 for 5.19; '' = detect the AWS SSM plugin
  // WP 5.19 (2.45.0): the cloud tools a tunnel or sign-in runs; '' = detect. Approved in main before the first run.
  'connections.awsCliPath': z.string().max(1000).default(''),
  'connections.kubectlPath': z.string().max(1000).default(''),
  'connections.azCliPath': z.string().max(1000).default(''),
  // B10 (2.75.0): '' = detect Google's Cloud SQL Auth Proxy (`cloud-sql-proxy`).
  'connections.cloudSqlProxyPath': z.string().max(1000).default(''),
  'safety.defaultLevels': z
    .object({
      local: SafeModeLevelSchema,
      development: SafeModeLevelSchema,
      testing: SafeModeLevelSchema,
      staging: SafeModeLevelSchema,
      production: SafeModeLevelSchema,
    })
    .default(() => ({ ...DEFAULT_SAFE_MODE_LEVELS })),
  'safety.typedConfirmationForProduction': z.boolean().default(true),
  'transfer.toolPaths': z.record(z.string(), z.string()).default(() => ({})), // tool name → path
  'keymap.overrides': z.record(z.string(), KeybindingSpecSchema.nullable()).default(() => ({})), // null = unbound
  'privacy.logLevel': z.enum(['error', 'warn', 'info', 'debug']).default('info'),
  // Suite integration design §4.3: environments whose risky applet actions ask for confirmation first. Superseded by
  // safety.ladder (suite principles §4.2): F3 migrates it into the ladder once and stops reading it.
  'protection.confirmTags': z.array(EnvironmentTagSchema).default((): EnvironmentTag[] => ['production']),
  // Suite integration design §5.6 and the maintainer amendment of 2026-10-15 (code C1b): the Projects UI, on by default
  // ahead of the code applet. Still listed in no Settings section.
  'labs.projects': z.boolean().default(true),
  // Run-code design §3.3 and §5.
  'code.timeoutSeconds': int(1, 3600).default(30),
  'code.phpBinary': z.string().default(''), // '' = detect (PATH, Herd, Homebrew, /usr/bin/php)
  // Query-lens design §3.1 and §6.1: the lens's slow-query badge (Telescope's default) and each scratchpad's history.
  'code.lens.slowQueryMs': int(1, 600_000).default(100),
  'code.history.maxRuns': int(0, 500).default(50), // 0 keeps none
  'code.history.keepOutput': z.enum(['all', 'unprotected', 'none']).default('unprotected'),
  // Suite principles and shell §4.2: the personal safety ladder, per environment tag. F3 edits it in Settings.
  'safety.ladder': SafetyLadderSchema.default(() => structuredClone(DEFAULT_SAFETY_LADDER)),
  // §6: how long the Project timeline keeps entries, per Project, whichever limit comes first.
  'timeline.retention': TimelineRetentionSchema.default(() => ({ days: 90, maxEntries: 5000 })),
  // §7: OS notifications for finished long jobs while no window is focused.
  'notifications.os': z.boolean().default(true),
  // §5.3: the command that opens a file in your editor; '' = not set. Placeholders {path}, {line}, {column}.
  'shell.editorCommand': z.string().max(1000).default(''),
  // WP 4.1 for WP 5.9 (Visual EXPLAIN). No setting remembers ANALYZE (query lens C8b).
  'explain.layout': z.enum(['tree', 'flame']).default('tree'),
  'explain.widthBy': z.enum(['time', 'cost']).default('time'), // without ANALYZE there is no time: cost is used
  'explain.estimateMissFactor': int(2, 1000).default(10), // actual ÷ estimated rows (either way) that flags a node
  // Local sites design §4.2 and §5: preferred ports are handed out from basePort upward (a busy one moves up to
  // basePort + 799); stopOnQuit stops every site when {brand} quits (D7); autoRestart restarts a crashed process.
  'sites.basePort': int(1024, 64_000).default(8200),
  'sites.stopOnQuit': z.boolean().default(true),
  'sites.autoRestart': z.boolean().default(true),
  // Local sites design §4.2, §7.2, §8 and D5 (2.28.0): the *.localhost router's port (80 only where the OS allows it
  // without admin); where branch worktrees go ('' = beside the Project folder); which container runtime runs services.
  'sites.routerPort': int(80, 65_535).default(8180),
  'sites.worktreesFolder': z.string().max(1024).default(''),
  'sites.containerRuntime': z.enum(['auto', 'docker', 'podman']).default('auto'),
  // Local sites Phase 3 plan §3.2 and §3.6 (2.32.0): the .test DNS responder's loopback port; the router's HTTPS port
  // (443 once the user turns ports 80/443 on); simple mode for non-developers; minutes without a request before a
  // site is suspended (0 = never).
  'sites.dnsPort': int(1024, 65_535).default(15_353),
  'sites.httpsPort': int(80, 65_535).default(8443),
  'sites.simpleMode': z.boolean().default(false),
  'sites.idleMinutes': int(0, 1440).default(0),
  // WP 4.1 for WP 5.22: the interface language, 'system' or a BCP 47 tag ('pt-BR').
  'general.language': z
    .string()
    .max(35)
    .regex(/^(?:system|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)$/)
    .default('system'),
  // Review design §3.1: how often the review applet refreshes its pull requests while it is on screen; 0 = manual.
  'review.refreshMinutes': int(0, 60).default(5),
  // Review Phase 2 plan §3.4: days a closed pull request's screenshots are kept; its session goes after the longer of
  // this and 90 days.
  'review.evidence.retentionDays': int(7, 365).default(90),
  // Review Phase 3 plan §3.2.3: the mode a new session starts in, whose steps it keeps; the tester's own choice.
  'review.mode': ReviewRoleSchema.default('qa'),
  // Deploy applet design §3.8: deploy runs kept locally per Project; older ones are pruned (the server's history isn't).
  'deploy.historyLimit': int(10, 10_000).default(200),
  // Monitor applet design §4.13 (2.58.0): seconds between health samples while a window shows the server, minutes
  // otherwise; servers checked at once; SSH sessions held open for monitoring (0 = open and close each check).
  'monitor.focusedSeconds': int(15, 600).default(60),
  'monitor.backgroundMinutes': int(1, 60).default(5),
  'monitor.concurrency': int(1, 16).default(4),
  'monitor.maxSessions': int(0, 64).default(16),
  // §4.12 (D6): days and MiB of log lines kept per server, whichever comes first; which access-log lines are stored
  // (every line still feeds the request metrics): none, 5xx errors, 4xx and 5xx, or all.
  'monitor.logs.retentionDays': int(1, 90).default(7),
  'monitor.logs.maxMiB': int(50, 4096).default(200),
  'monitor.logs.accessLines': z.enum(['none', 'errors', '4xx', 'all']).default('errors'),
  // §4.11: notifications per server per hour; the rest fold into one.
  'monitor.notifications.perServerPerHour': int(1, 60).default(6),
  // §4.11: each rule's switch and thresholds; each server can switch a rule off (monitor.rules.setForServer).
  'monitor.rules': MonitorRulesSchema.default(defaultMonitorRules),
  // Phase 2 (2.59.0, §4.6–§4.7, MON-20): vulnerability data from OSV and end-of-life data from endoflife.date, each
  // opt-in and off by default: off, nothing is requested. OSV through its API, or offline from its dumps (hundreds of
  // MB, nothing about the inventory sent). Alerts for OS packages only when the server can already install the fix,
  // and never for dev dependencies unless asked.
  'monitor.vulnerabilityData': z.boolean().default(false),
  'monitor.endOfLifeData': z.boolean().default(false),
  'monitor.vulns.source': z.enum(MONITOR_VULN_SOURCES).default('api'),
  'monitor.vulns.osFixableOnly': z.boolean().default(true),
  'monitor.vulns.alertDev': z.boolean().default(false),
  // Capture and snapshot design §5.2–§5.3 (2.34.0): hours a site's requests are kept, MiB its records may take, and
  // KiB kept of each request and response body (0 = none).
  'capture.retentionHours': int(1, 168).default(24),
  'capture.siteMiB': int(16, 4096).default(256),
  'capture.bodyKiB': int(0, 1024).default(64),
  // §11: GiB all snapshots may take; automatic snapshots (seeded, before migrate) kept per database, newest first.
  'snapshots.maxGiB': int(1, 200).default(10),
  'snapshots.autoKeep': int(1, 20).default(3),
  // WP 5.13 (snippets.ts): the snippets library, global or per connection. Portable: sync carries it.
  'snippets.library': SnippetLibrarySchema.default((): Snippet[] => []),
  // WP 5.18 plan Q16 (2.39.0): rows an agent's query returns at most, and seconds it may run. The bridge's switch and
  // each connection's access are held by the core, never here.
  'mcp.maxRows': int(1, 5000).default(500),
  'mcp.timeoutSeconds': int(1, 300).default(30),
  // #448 (2.42.0): the most rows one agent write may change; past it the write is rolled back (MCP_REASONS tooManyRows).
  'mcp.writeRowsMax': int(1, 100_000).default(1000),
  // Server observability (2.64.0): whether the suite MCP server's read-only monitor tools (servers, alerts, error
  // groups, log search, all of it redacted as the app shows it) answer on this computer. Off until turned on here:
  // never synced or imported (NON_PORTABLE_SETTINGS).
  'mcp.monitor': z.boolean().default(false),
  // WP 5.16 plan Q16 (2.42.0): the context's estimated tokens (UTF-8 bytes ÷ 3) and the answer's max_tokens. The AI
  // switch, the providers, their keys and each connection's access are held by the core, never here.
  'ai.maxContextTokens': int(1000, 200_000).default(8000),
  'ai.maxOutputTokens': int(256, 32_000).default(2048),
  // WP 5.2 (2.48.0): a mirror of the plugin registry's signed list; '' = the default. https, or http to a loopback host
  // (tests and local mirrors). The list's signature is checked against the app's own keys, wherever it comes from.
  'plugins.registryUrl': z
    .string()
    .max(2048)
    .refine(isRegistryUrl, 'An https URL, or http to this computer')
    .default(''),
});

export type Settings = z.output<typeof SettingsSchema>;
export type SettingKey = keyof Settings;

export const SETTING_KEYS = Object.keys(SettingsSchema.shape) as SettingKey[];

/**
 * Settings that name a program to run, a path on this computer or this machine's own diagnostics: an import of
 * settings, and sync (WP 5.20), never carry them (WP 4.1). WP 5.20 (2.47.0) adds this computer's ports and container
 * runtime, `protection.confirmTags` (dead since the migration to protection), `updates.channel` (it picks which builds
 * install), and the limits whose rise would send or allow more with no hold to guard it. WP 5.2 (2.48.0) adds
 * `plugins.registryUrl`: where this computer fetches the driver registry from.
 */
export const NON_PORTABLE_SETTINGS: readonly SettingKey[] = [
  'transfer.toolPaths',
  'code.phpBinary',
  'shell.editorCommand',
  'connections.ssmPluginPath',
  'connections.awsCliPath',
  'connections.kubectlPath',
  'connections.azCliPath',
  'connections.cloudSqlProxyPath',
  'privacy.logLevel',
  'sites.worktreesFolder',
  'sites.basePort',
  'sites.routerPort',
  'sites.httpsPort',
  'sites.dnsPort',
  'sites.containerRuntime',
  'protection.confirmTags',
  'updates.channel',
  'mcp.writeRowsMax',
  'ai.maxContextTokens',
  'ai.maxOutputTokens',
  'plugins.registryUrl',
  // Monitor applet design §4.13 (2.59.0): each computer turns on its own network use, and picks how much it downloads.
  'monitor.vulnerabilityData',
  'monitor.endOfLifeData',
  'monitor.vulns.source',
  // Server observability (2.64.0): each computer lets an agent read its monitor data, or not.
  'mcp.monitor',
];

/**
 * The settings sync carries (WP 5.20, plan §3.1): an allowlist, so a key added later stays on each computer until it
 * is classed here or in NON_PORTABLE_SETTINGS. `snippets.library` is neither: it syncs in the snippets scope, one file
 * per snippet. A synced value that lowers protection (`safety.*` loosened, `mcp.maxRows` or `mcp.timeoutSeconds`
 * raised, `code.history.keepOutput` keeping more) is held for the user on each computer (plan §3.4).
 */
export const SYNC_SETTING_KEYS: readonly SettingKey[] = [
  'appearance.theme',
  'appearance.lightTheme',
  'appearance.darkTheme',
  'appearance.density',
  'appearance.uiFontSize',
  'appearance.shape',
  'appearance.reducedMotion',
  'startup.restoreTabs',
  'updates.autoCheck',
  'editor.fontFamily',
  'editor.fontSize',
  'editor.tabSize',
  'editor.lineNumbers',
  'editor.wordWrap',
  'editor.autocomplete',
  'editor.keyBindings',
  'editor.formatKeywordCase',
  'grid.fontFamily',
  'grid.fontSize',
  'grid.nullText',
  'grid.pageSize',
  'grid.rowNumbers',
  'grid.alternateRows',
  'query.maxResultRows',
  'query.stopOnError',
  'query.statementTimeoutSeconds',
  'query.confirmCloseWithTransaction',
  'query.parameterStyles',
  'history.maxEntries',
  'history.retentionDays',
  'connections.connectTimeoutSeconds',
  'connections.sshKeepaliveSeconds',
  'connections.maxSessions',
  'safety.defaultLevels',
  'safety.typedConfirmationForProduction',
  'safety.ladder',
  'keymap.overrides',
  'labs.projects',
  'code.timeoutSeconds',
  'code.lens.slowQueryMs',
  'code.history.maxRuns',
  'code.history.keepOutput',
  'timeline.retention',
  'notifications.os',
  'explain.layout',
  'explain.widthBy',
  'explain.estimateMissFactor',
  'sites.stopOnQuit',
  'sites.autoRestart',
  'sites.simpleMode',
  'sites.idleMinutes',
  'general.language',
  'review.refreshMinutes',
  'review.evidence.retentionDays',
  'review.mode',
  'deploy.historyLimit',
  'monitor.focusedSeconds',
  'monitor.backgroundMinutes',
  'monitor.concurrency',
  'monitor.maxSessions',
  'monitor.logs.retentionDays',
  'monitor.logs.maxMiB',
  'monitor.logs.accessLines',
  'monitor.notifications.perServerPerHour',
  'monitor.rules',
  'monitor.vulns.osFixableOnly',
  'monitor.vulns.alertDev',
  'capture.retentionHours',
  'capture.siteMiB',
  'capture.bodyKiB',
  'snapshots.maxGiB',
  'snapshots.autoKeep',
  'mcp.maxRows',
  'mcp.timeoutSeconds',
];

export const SettingKeySchema = z.enum(SETTING_KEYS as [SettingKey, ...SettingKey[]]);

/** Every setting at its default. Returns a fresh object each call. */
export function defaultSettings(): Settings {
  return SettingsSchema.parse({});
}

/** Validates one setting's value (spec 02 §5.3 `settings.set`). Throws INVALID_INPUT when it doesn't fit. */
export function parseSettingValue<K extends SettingKey>(key: K, value: unknown): Settings[K] {
  const result = SettingsSchema.shape[key].unwrap().safeParse(value);
  if (!result.success) {
    throw suiteError('INVALID_INPUT', `Invalid value for setting ${key}`, { detail: result.error.message });
  }
  return result.data as Settings[K];
}
