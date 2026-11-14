import type { CapturedQuery, HandoffEnvelope, Site } from '@suite/contracts';

// The site view's hand-offs to other applets (local sites design §4.6, §11.1), as plain functions of the site: which
// command each opens and with what. The view shows one only while its command exists (commands.exists), so a missing
// applet hides the button. Nothing here runs on arrival: the receiving applet opens a form, a tab or a view.

/** A command to run and its arguments. */
export interface Handoff {
  command: string;
  args: unknown;
}

/** The site's Project and environment, when it has them. */
function envelopeOf(site: Site): Omit<HandoffEnvelope, 'payload'> | null {
  if (site.projectId === null) return null;
  return site.environmentKey === null
    ? { projectId: site.projectId }
    : { projectId: site.projectId, environmentKey: site.environmentKey };
}

/**
 * Open database: a branch's server database on the connection the run used (else the one linked to the environment),
 * by name; a branch's SQLite file in Quick connect (the core granted it, §9.1); a main site's environment connection.
 */
export function openDatabaseHandoff(site: Site): Handoff | null {
  const envelope = envelopeOf(site);
  if (site.branch !== null) {
    const database = site.branch.database;
    if (database === null) return null;
    if (database.file !== null) return { command: 'connections.quickConnect', args: { url: database.file } };
    if (envelope === null) return null;
    return {
      command: 'database.openConnection',
      args: {
        ...envelope,
        ...(database.connectionId === null ? {} : { targetId: database.connectionId }),
        payload: { database: database.name },
      },
    };
  }
  if (envelope === null || site.environmentKey === null) return null;
  return { command: 'database.openEnvironmentConnection', args: { ...envelope, payload: {} } };
}

/**
 * Tinker here (§6.3): a scratchpad in `code`. A branch site sends its id, so it runs in the worktree with the branch's
 * PHP, and names the scratchpad; a main site sends its environment, whose `sites` target resolves to the site.
 */
export function tinkerHandoff(site: Site, name: string): Handoff | null {
  const envelope = envelopeOf(site);
  if (envelope === null || (site.kind !== 'laravel' && site.kind !== 'php')) return null;
  return {
    command: 'code.newScratchpad',
    args: { ...envelope, payload: site.branch === null ? {} : { siteId: site.id, name } },
  };
}

/**
 * B7 (2.72.0): a {applet.database} connection made from the site's `.env`, its form filled by the core; nothing is saved
 * until the user presses Save there. The connection joins the site's Project environment.
 */
export function connectionFromEnvHandoff(site: Site): Handoff {
  return {
    command: 'database.connectionFromEnv',
    args: { ...envelopeOf(site), targetId: site.id, payload: {} },
  };
}

export const EXPLAIN_COMMAND = 'database.openSqlWithPlan';

/**
 * Explain in the database applet (capture design §8.4): a captured query's plan on `connectionId`, in the site's
 * environment when it has one. The values go as captured; the database applet fills them in and runs nothing.
 */
export function explainHandoff(
  site: Site,
  connectionId: string,
  query: Pick<CapturedQuery, 'sql' | 'bindings'>,
): Handoff {
  return {
    command: EXPLAIN_COMMAND,
    args: {
      ...envelopeOf(site),
      targetId: connectionId,
      payload: { sql: query.sql, bindings: query.bindings, mode: 'plan' },
    },
  };
}

/** A branch site's runs on its Project's timeline (§9.1 item 8: `branchRun` entries). */
export function runsHandoff(site: Site): Handoff | null {
  const envelope = envelopeOf(site);
  if (envelope === null || site.branch === null) return null;
  const filter = {
    applet: 'sites',
    kind: 'branchRun',
    ...(site.environmentKey === null ? {} : { environmentKey: site.environmentKey }),
  };
  return { command: 'shell.openTimeline', args: { ...envelope, payload: { filter } } };
}
