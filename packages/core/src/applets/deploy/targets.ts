import {
  suiteError,
  type DeployEnvironmentSettings,
  type DeployRungInfo,
  type DeployTargetProblem,
  type Project,
  type ProjectEnvironment,
} from '@suite/contracts';

import type { ProjectsService } from '#core/projects/service';
import type { Protection } from '#core/runtime/protection';
import type { AppStore } from '#core/store/types';
import { recipeApproved, recipeUse } from './recipe-approval';
import { readRecipe, resolveRecipe, type RecipeRead, type ResolvedDeployRecipe } from './recipe';
import { refusal } from './refusals';

// A Project environment as a deploy target (deploy applet design §3.3, §3.8): its recipe entry, its one linked Server,
// what stops it, its effective `deploy` rung, and whether main has approved the commands it runs (review of #147).

export interface TargetDeps {
  store: AppStore;
  projects: Pick<ProjectsService, 'get' | 'resolve'>;
  protection: Pick<Protection, 'effective'>;
}

/** A target with nothing in its way, though its recipe may still need approving. */
export interface UsableTarget {
  project: Project;
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings;
  server: { id: string; name: string };
  recipe: ResolvedDeployRecipe;
  /** The environment's branch: its setting, else the detected default branch, else main. */
  branch: string;
  /** `<server name>:<path>`: the approval's target. */
  label: string;
}

export interface TargetInfo {
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings | null;
  /** The linked Servers (shared/server links). */
  servers: { id: string; name: string }[];
  problem: DeployTargetProblem | null;
  target: UsableTarget | null;
}

/** Every problem but the recipe's approval, in DEPLOY_TARGET_PROBLEMS' order. */
function problemOf(
  project: Project,
  read: RecipeRead,
  settings: DeployEnvironmentSettings | null,
  servers: readonly unknown[],
): DeployTargetProblem | null {
  if (project.missing) return 'folderMissing';
  if (read.state === 'absent') return 'noRecipe';
  if (read.state === 'invalid') return 'invalidRecipe';
  if (settings === null) return 'noSettings';
  if (servers.length === 0) return 'noServer';
  if (servers.length > 1) return 'severalServers';
  return null;
}

async function targetInfo(
  deps: TargetDeps,
  project: Project,
  read: RecipeRead,
  environmentKey: string,
): Promise<TargetInfo> {
  const { environment, links } = await deps.projects.resolve(project.id, environmentKey);
  const settings = read.state === 'ok' ? (read.section.environments[environment.key] ?? null) : null;
  const servers = links
    .filter((link) => link.applet === 'shared' && link.kind === 'server')
    .map((link) => ({ id: link.targetId, name: link.name }));
  const problem = problemOf(project, read, settings, servers);
  const server = servers[0];
  const target: UsableTarget | null =
    problem === null && read.state === 'ok' && settings !== null && server !== undefined
      ? {
          project,
          environment,
          settings,
          server,
          recipe: resolveRecipe(read.section.recipe, settings, project.detected),
          branch: settings.branch ?? project.detected.defaultBranch ?? 'main',
          label: `${server.name}:${settings.path}`,
        }
      : null;
  return {
    environment,
    settings,
    servers,
    problem:
      problem ??
      (target !== null && !recipeApproved(deps.store, recipeUse(target)) ? 'recipeNotApproved' : null),
    target,
  };
}

/** Every environment of the Project, in its order. NOT_FOUND for an unknown Project. */
export async function targetInfos(
  deps: TargetDeps,
  projectId: string,
): Promise<{ project: Project; targets: TargetInfo[] }> {
  const project = await deps.projects.get(projectId);
  const read = await readRecipe(deps.store, project);
  const targets: TargetInfo[] = [];
  for (const environment of project.environments)
    targets.push(await targetInfo(deps, project, read, environment.key));
  return { project, targets };
}

/**
 * The target, or DEPLOY_TARGET_INVALID with what is in its way. Checks, releases and the lock read the Server without
 * running the recipe, so only `approved` refuses a recipe main hasn't approved.
 */
export async function usableTarget(
  deps: TargetDeps,
  projectId: string,
  environmentKey: string,
  needs: 'reachable' | 'approved',
): Promise<UsableTarget> {
  const project = await deps.projects.get(projectId);
  if (!project.environments.some((e) => e.key === environmentKey))
    throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
  const read = await readRecipe(deps.store, project);
  const info = await targetInfo(deps, project, read, environmentKey);
  const { target, problem } = info;
  if (target === null || (needs === 'approved' && problem !== null)) {
    const reason = problem ?? 'noSettings';
    throw refusal(
      'DEPLOY_TARGET_INVALID',
      reason,
      `${project.name} · ${info.environment.name} can’t be deployed yet (${reason})`,
    );
  }
  // Review of #263: an `upload` recipe never falls back to a fetch on the Server (deploy Phase 2 plan PR 18).
  if (needs === 'approved' && read.state === 'ok' && read.section.recipe.source === 'upload')
    throw suiteError(
      'UNSUPPORTED',
      'Uploading a release from this machine is not implemented yet (deploy Phase 2 plan, PR 18)',
    );
  return target;
}

/**
 * Review of #263: until WP 15.9b reads one Server of several, a `serverId` that isn't the environment's one Server is
 * NOT_FOUND `notLinked`, never read from the only Server instead.
 */
export function refuseOtherServer(
  target: Pick<UsableTarget, 'server' | 'project' | 'environment'>,
  serverId: string | undefined,
): void {
  if (serverId !== undefined && serverId !== target.server.id)
    throw refusal(
      'NOT_FOUND',
      'notLinked',
      `That Server isn’t linked to ${target.project.name} · ${target.environment.name}`,
    );
}

/** The effective `deploy` rung of a Project environment, and where it came from. */
export async function rungInfo(
  protection: Pick<Protection, 'effective'>,
  projectId: string,
  environmentKey: string,
): Promise<DeployRungInfo> {
  const policy = await protection.effective({ projectId, environmentKey });
  const source = policy.sources.deploy;
  return { rung: policy.rungs.deploy, source, team: source === 'team' ? policy.team : null };
}
