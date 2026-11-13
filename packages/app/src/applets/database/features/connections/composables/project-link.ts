import type { ConnectionConfig } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';

import { scopedProjectId, useProjectScope } from '#app/shared/composables/project-scope';
import { useWorkspaceStore } from '#app/shell/stores/workspace';

// A Project is a workspace (UI design pass principle 9, UI-19): a connection created while a Project is open belongs
// to it, so it shows in that Project's list. It joins the Project's environment with the same tag (a production
// database joins Production), else the window's environment. Core data only (projects.get and projects.link).

export async function linkToWindowProject(core: CoreClient, connection: ConnectionConfig): Promise<void> {
  const projectId = scopedProjectId(useProjectScope().value);
  const active = useWorkspaceStore().activeProject;
  if (projectId === null || active === null) return;
  const project = await core.projects.get({ projectId }).catch(() => null);
  const environmentKey =
    project?.environments.find((environment) => environment.tag === connection.environment)?.key ??
    active.environmentKey;
  await core.projects
    .link({ projectId, environmentKey, applet: 'database', kind: 'connection', targetId: connection.id })
    .catch(() => undefined);
}
