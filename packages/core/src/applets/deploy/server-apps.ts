import type { ServerApp } from '#core/servers/server-apps';
import { machineLinks } from './changes/environments';
import { deployPath } from './changes/templates';
import { logSources } from './logs/sources';
import { deployEnvFile, deployLivePath } from './runner/layout';
import type { DeployRunner } from './runner/types';
import { targetInfos, type TargetDeps, type TargetInfo } from './targets';

// Monitor applet design §3 (WP 16.2): deploy's answer to the server-apps seam (servers/server-apps.ts). A Server's apps
// are the Project environments linked to it, or to another saved record of the same machine, whose recipe entry deploy
// can use: each with its deploy path, the live release's path, its `.env` (for the mask on the Server, never read
// here), the logs deploy reads for it (only those the environment has: a site's nginx logs, its PHP's FPM log), and its
// history, which the runner reads from the Server as deploy.releases.list does.

export interface ServerAppsDeps extends TargetDeps {
  runner: Pick<DeployRunner, 'read'>;
}

/** The environment's app, from its usable target. */
function appOf(
  deps: ServerAppsDeps,
  projectId: string,
  target: NonNullable<TargetInfo['target']>,
): ServerApp {
  const path = deployPath(target.settings.path);
  const { strategy } = target.recipe;
  return {
    projectId,
    environmentKey: target.environment.key,
    path,
    livePath: deployLivePath(path, strategy),
    envFile: deployEnvFile(path, strategy),
    logSources: logSources(target)
      .filter((source) => source.reason === null)
      .map(({ id, kind, path: file, root }) => ({ id, kind, path: file, root })),
    history: async (session) => (await deps.runner.read({ session, path, strategy })).history,
  };
}

/** The apps deploy knows on `serverId`, in link order; none for a Server it doesn't know, or that deploys nothing. */
export async function serverApps(deps: ServerAppsDeps, serverId: string): Promise<ServerApp[]> {
  const server = deps.store.servers.get(serverId);
  if (!server) return [];
  const targetsOf = new Map<string, Promise<TargetInfo[] | null>>();
  const apps: ServerApp[] = [];
  for (const { projectId, environmentKey } of machineLinks(deps, server)) {
    if (!targetsOf.has(projectId))
      targetsOf.set(
        projectId,
        // A Project this machine no longer has deploys nothing.
        targetInfos(deps, projectId).then(
          ({ targets }) => targets,
          () => null,
        ),
      );
    const info = (await targetsOf.get(projectId))?.find((t) => t.environment.key === environmentKey);
    if (!info?.target) continue;
    try {
      apps.push(appOf(deps, projectId, info.target));
    } catch {
      // A path deploy refuses to use (deployPath) is no app of the Server's; the others still are.
    }
  }
  return apps;
}
