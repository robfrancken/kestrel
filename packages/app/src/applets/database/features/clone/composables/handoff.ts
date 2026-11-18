import { useConnectionsStore } from '#app/shell/stores/connections';
import type { FeatureContext, HandoffArgs } from '#app/shell/types';
import { useCloneStore } from '../stores/clone';
import type { CloneSide, CloneTablesPayload } from '../types';

// The hand-off database.cloneTables (capture and snapshot design §10.2 and §16.4, workflow 11): the envelope's
// Project and two of its environments, each resolved to the one database connection linked to it, and the tables to
// clone. The shell has already checked the envelope against the catalogue's, and the command isn't a link. It opens
// the dialog, which plans and shows the plan; nothing runs on arrival. An environment without exactly one linked
// connection opens the Project overview there, as database.compareSchemas does.

async function sideOf(
  ctx: FeatureContext,
  projectId: string,
  environmentKey: string,
): Promise<CloneSide | null> {
  const { environment, links } = await ctx.core.projects.resolve({ projectId, environmentKey });
  const linked = links.filter((link) => link.applet === 'database' && link.kind === 'connection');
  const [only] = linked;
  if (linked.length !== 1 || only === undefined) return null;
  const config = useConnectionsStore().byId(only.targetId);
  return {
    connectionId: only.targetId,
    // A SQLite file's one database is `main`.
    database: config?.database ?? (config?.engine === 'sqlite' ? 'main' : ''),
    environment: environment.name,
    tag: environment.tag,
  };
}

export async function openClone(
  ctx: FeatureContext,
  args: HandoffArgs<CloneTablesPayload>,
): Promise<unknown> {
  const { projectId, payload } = args;
  if (projectId === undefined) return undefined;
  const from = await sideOf(ctx, projectId, payload.fromEnv);
  if (from === null)
    return ctx.commands.execute('projects.showOverview', { projectId, environmentKey: payload.fromEnv });
  const into = await sideOf(ctx, projectId, payload.toEnv);
  if (into === null)
    return ctx.commands.execute('projects.showOverview', { projectId, environmentKey: payload.toEnv });
  useCloneStore().open({ from, into, tables: [...payload.tables], masking: payload.masking });
  return undefined;
}
