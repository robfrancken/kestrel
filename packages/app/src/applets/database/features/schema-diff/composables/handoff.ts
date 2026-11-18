import type { FeatureContext, HandoffArgs } from '#app/shell/types';
import type { ScopeChoice } from '../types';

// The hand-off database.compareSchemas (WP 5.12 §2.7, workflow 8, suite principles §5): two Project environments, the
// first the source and the second the target, each resolved to the one database connection linked to it. The tab
// opens pre-filled in the target's tab set and compares nothing until the user asks (§5.1). An environment without
// exactly one linked connection opens the Project overview there, as database.openEnvironmentConnection does.

export interface CompareSchemasPayload {
  environments: [string, string];
}

/** The environment's one linked database connection, or null. */
async function linkedConnection(
  ctx: FeatureContext,
  projectId: string,
  environmentKey: string,
): Promise<string | null> {
  const { links } = await ctx.core.projects.resolve({ projectId, environmentKey });
  const linked = links.filter((l) => l.applet === 'database' && l.kind === 'connection');
  const [only] = linked;
  return linked.length === 1 && only !== undefined ? only.targetId : null;
}

export async function compareEnvironments(
  ctx: FeatureContext,
  args: HandoffArgs<CompareSchemasPayload>,
): Promise<unknown> {
  const { projectId, payload } = args;
  if (projectId === undefined) return undefined;
  const scopes: ScopeChoice[] = [];
  for (const environmentKey of payload.environments) {
    const connectionId = await linkedConnection(ctx, projectId, environmentKey);
    if (connectionId === null)
      return ctx.commands.execute('projects.showOverview', { projectId, environmentKey });
    scopes.push({ connectionId, database: null, schema: null });
  }
  const [source, target] = scopes;
  return ctx.commands.execute('schemaDiff.open', { source, target });
}
