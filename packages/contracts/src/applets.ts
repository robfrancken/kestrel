import { z } from 'zod';

// Applets of the suite (spec 00 §1.1, 01 §3.3). A later applet adds its id here and its contracts under
// src/applets/<id>/, and spreads its methods and events into CORE_METHODS and CORE_EVENTS.

/** Lowercase letters and digits, starting with a letter: 'database', 'code', 'sites', 'deploy', 'review', 'monitor'. */
export const APPLET_ID_PATTERN = /^[a-z][a-z0-9]*$/;

export const AppletIdSchema = z.string().regex(APPLET_ID_PATTERN);

/**
 * Applets that exist in this version, in switcher order: database, code, sites, review, deploy (2026-10-20), then
 * monitor (monitor applet design §4.13, 2.58.0).
 */
export const APPLET_IDS = ['database', 'code', 'sites', 'review', 'deploy', 'monitor'] as const;

/** A later applet's RPC namespaces → its id (spec 02 §5): checked by catalogNameProblems. */
export const APPLET_NAMESPACES = {
  code: 'code',
  sites: 'sites',
  review: 'review',
  deploy: 'deploy',
  monitor: 'monitor',
} as const;

export function isAppletId(value: string): boolean {
  return APPLET_ID_PATTERN.test(value);
}

/**
 * Owner of every RPC namespace that predates the suite (spec 02 §5): methods and events in these namespaces keep
 * their names. A later applet's names start with its own id instead.
 */
export const NAMESPACE_OWNERS: Readonly<Record<string, 'shared' | 'database'>> = {
  app: 'shared',
  settings: 'shared',
  prompts: 'shared',
  prompt: 'shared',
  ssh: 'shared',
  knownHosts: 'shared',
  jobs: 'shared',
  job: 'shared',
  console: 'shared',
  workspace: 'shared',
  drafts: 'shared',
  uiState: 'shared',
  main: 'shared',
  projects: 'shared', // suite integration design §4
  servers: 'shared',
  themes: 'shared', // theming design §5
  egress: 'shared', // suite principles and shell §3–§7
  plugins: 'shared', // WP 5.2 (2.48.0): the plugin manager
  timeline: 'shared',
  notifications: 'shared',
  notification: 'shared',
  accounts: 'shared', // review design §3.6 (RV2): sign-ins any applet may use
  capture: 'shared', // capture and snapshot design §8: the inspector in sites, findings in review
  snapshots: 'shared', // §16.2: database's clones and diffs, sites' branch databases, review's step diffs
  mcp: 'shared', // WP 5.18: the suite MCP server, for connections and every applet's readable sources
  ai: 'shared', // WPs 5.16 and 5.17: AI providers, for the database editor first and any applet after
  sync: 'shared', // WP 5.20: settings and connection sync, for every applet's portable settings
  drivers: 'database',
  connections: 'database',
  connection: 'database',
  groups: 'database',
  schema: 'database',
  sessions: 'database',
  session: 'database',
  query: 'database',
  results: 'database',
  table: 'database',
  edits: 'database',
  structure: 'database',
  safety: 'database',
  history: 'database',
  savedQueries: 'database',
  transfer: 'database',
  sqlFiles: 'database', // database 1.x §6.2
  explain: 'database', // WP 4.1 for WPs 5.9–5.12
  activity: 'database',
  users: 'database',
  diff: 'database',
  snippets: 'database', // WP 5.13: snippet files
  diagram: 'database', // WP 5.8: ER diagram exports
  chart: 'database', // WP 5.15: charts from results
};

/**
 * Problems with method and event names: each needs a namespace, and the namespace must be grandfathered or equal
 * the id of the applet that owns it. `appletNamespaces` maps a later applet's namespaces to that applet's id.
 */
export function catalogNameProblems(
  names: Iterable<string>,
  appletNamespaces: Readonly<Record<string, string>> = {},
): string[] {
  const problems: string[] = [];
  for (const name of names) {
    const dot = name.indexOf('.');
    if (dot <= 0) {
      problems.push(`"${name}": names are "<namespace>.<name>" (spec 02 §5)`);
      continue;
    }
    const namespace = name.slice(0, dot);
    if (Object.hasOwn(NAMESPACE_OWNERS, namespace)) continue;
    const applet = Object.hasOwn(appletNamespaces, namespace) ? appletNamespaces[namespace] : undefined;
    if (applet === undefined) {
      problems.push(
        `"${name}": namespace "${namespace}" has no owner; a new applet's names start with its id (spec 02 §5)`,
      );
    } else if (applet !== namespace) {
      problems.push(
        `"${name}": applet "${applet}" must name its methods and events "${applet}.*" (spec 02 §5)`,
      );
    }
  }
  return problems;
}
