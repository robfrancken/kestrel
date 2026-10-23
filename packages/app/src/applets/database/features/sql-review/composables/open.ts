import { useConnectionsStore } from '#app/shell/stores/connections';
import { plain, useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, HandoffArgs } from '#app/shell/types';
import { SQL_REVIEW_TAB, type SqlReviewHandoff, type SqlReviewPayload } from '../types';

// The hand-off database.openSqlReview (deploy Phase 2 plan §3.8, workflow 8): the deploy applet hands over a plan's
// migration SQL and its flags for a Project environment, with the environment's linked connection as `targetId`. The
// shell has already checked the envelope against the catalogue's (nothing but the SQL and the flags), and the command
// is not on the link allowlist (Q11), so the SQL only ever comes from the app itself. The tab opens in that
// connection's tab set, so the window's environment cues name it; nothing runs, on arrival or later.

/** The environment for people ("shop · Production") and its linked database connections; null without one. */
async function environmentOf(
  ctx: FeatureContext,
  projectId: string | undefined,
  environmentKey: string | undefined,
): Promise<{ context: string; connections: string[] } | null> {
  if (projectId === undefined || environmentKey === undefined) return null;
  try {
    const { project, environment, links } = await ctx.core.projects.resolve({ projectId, environmentKey });
    return {
      context: `${project.name} · ${environment.name}`,
      connections: links
        .filter((l) => l.applet === 'database' && l.kind === 'connection')
        .map((l) => l.targetId),
    };
  } catch {
    return null; // a Project this window no longer has: the SQL still shows, with no connection
  }
}

/**
 * The environment's connection: `targetId` when the environment links it, else its one linked connection. A
 * connection the environment doesn't link is never used, so Open as a query can't put the SQL in front of another.
 */
function connectionOf(targetId: string | undefined, linked: readonly string[]): string | null {
  if (targetId !== undefined) return linked.includes(targetId) ? targetId : null;
  const [only] = linked;
  return linked.length === 1 && only !== undefined ? only : null;
}

/** Makes the connection's tab set the active one, opening it as the connections feature does; false on cancel. */
async function showConnection(ctx: FeatureContext, connectionId: string): Promise<boolean> {
  const workspace = useWorkspaceStore();
  if (workspace.activeConnectionId === connectionId) return true;
  const connections = useConnectionsStore();
  if (!connections.infos[connectionId]) {
    if (ctx.commands.exists('connections.open'))
      return (await ctx.commands.execute('connections.open', { connectionId })) !== false;
    connections.opened(await ctx.core.connections.open({ id: connectionId }));
  }
  workspace.setActiveConnection(connectionId);
  return true;
}

/**
 * Opens the review tab: in the environment's connection, or, without one, in the connection on screen (where Open as
 * a query is off). With no connection at all there is no tab set to open it in, and a toast says so.
 */
export async function openSqlReview(
  ctx: FeatureContext,
  args: HandoffArgs<SqlReviewHandoff>,
): Promise<string | null> {
  const environment = await environmentOf(ctx, args.projectId, args.environmentKey);
  const connectionId = connectionOf(args.targetId, environment?.connections ?? []);
  if (connectionId !== null) {
    if (!(await showConnection(ctx, connectionId))) return null;
  } else if (useWorkspaceStore().activeConnectionId === null) {
    ctx.toasts.show({ kind: 'error', title: ctx.i18n.t('sqlReview.noConnectionOpen') });
    return null;
  }
  const payload: SqlReviewPayload = {
    sql: args.payload.sql,
    flags: args.payload.flags,
    context: environment?.context ?? null,
    connectionId,
  };
  return ctx.tabs.open(
    {
      type: SQL_REVIEW_TAB,
      title: ctx.i18n.t('sqlReview.tab.title'),
      connectionId: useWorkspaceStore().activeConnectionId,
      pinned: false,
      payload: plain(payload),
    },
    { activate: true },
  );
}
