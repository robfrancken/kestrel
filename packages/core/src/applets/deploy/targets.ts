import {
  suiteError,
  type DeployEnvironmentSettings,
  type DeployRungInfo,
  type DeployTargetProblem,
  type DeployTargetServer,
  type Project,
  type ProjectEnvironment,
} from '@suite/contracts';

import type { ProjectsService } from '#core/projects/service';
import type { Protection } from '#core/runtime/protection';
import type { AppStore } from '#core/store/types';
import { recipeApproved, recipeUse } from './recipe-approval';
import { readRecipe, resolveRecipe, type RecipeRead, type ResolvedDeployRecipe } from './recipe';
import { refusal } from './refusals';

// A Project environment as a deploy target (deploy applet design §3.3, §3.8): its recipe entry, its linked Servers
// (deploy Phase 2 plan §3.7: several, matched to the `servers` list by host, the migrate one first), what stops it, its
// effective `deploy` rung, and whether main has approved the commands it runs (review of #147).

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
  /** The migrate Server: the only one, or the one that runs migrations. */
  server: { id: string; name: string };
  /** Every Server it deploys to, the migrate one first. */
  servers: { id: string; name: string }[];
  recipe: ResolvedDeployRecipe;
  /** The environment's branch: its setting, else the detected default branch, else main. */
  branch: string;
  /** `<server name>:<path>`, or `web-1, web-2:<path>` for several: the approval's target. */
  label: string;
}

export interface TargetInfo {
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings | null;
  /** The linked Servers (shared/server links), the migrate one first. */
  servers: DeployTargetServer[];
  problem: DeployTargetProblem | null;
  target: UsableTarget | null;
}

type LinkedServer = Omit<DeployTargetServer, 'migrate'>;

/** Hosts compare without case: the `servers` list is committed, and names a host as the team writes it. */
const sameHost = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The linked Servers in deploy order: the migrate one first (the list's, else the first by name), then by name. */
function deployOrder(
  linked: readonly LinkedServer[],
  settings: DeployEnvironmentSettings | null,
): LinkedServer[] {
  const byName = [...linked].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const host = settings?.servers?.find((entry) => entry.migrate === true)?.host;
  const migrate = (host === undefined ? undefined : byName.find((s) => sameHost(s.host, host))) ?? byName[0];
  return migrate === undefined ? [] : [migrate, ...byName.filter((s) => s !== migrate)];
}

/**
 * With a `servers` list, every listed host needs a linked Server and every linked Server a listed host: a teammate who
 * linked only some of the Servers can't deploy a mixed fleet (§3.7).
 */
function listProblem(
  servers: readonly LinkedServer[],
  settings: DeployEnvironmentSettings,
): DeployTargetProblem | null {
  const listed = settings.servers;
  if (listed === undefined) return null;
  if (listed.some((entry) => !servers.some((s) => sameHost(s.host, entry.host)))) return 'serverMissing';
  if (servers.some((s) => !listed.some((entry) => sameHost(s.host, entry.host)))) return 'serverNotListed';
  return null;
}

/** Every problem but the recipe's approval, in DEPLOY_TARGET_PROBLEMS' order. */
function problemOf(
  project: Project,
  read: RecipeRead,
  settings: DeployEnvironmentSettings | null,
  servers: readonly LinkedServer[],
): DeployTargetProblem | null {
  if (project.missing) return 'folderMissing';
  if (read.state === 'absent') return 'noRecipe';
  if (read.state === 'invalid') return 'invalidRecipe';
  if (settings === null) return 'noSettings';
  if (servers.length === 0) return 'noServer';
  return listProblem(servers, settings);
}

async function targetInfo(
  deps: TargetDeps,
  project: Project,
  read: RecipeRead,
  environmentKey: string,
): Promise<TargetInfo> {
  const { environment, links } = await deps.projects.resolve(project.id, environmentKey);
  const settings = read.state === 'ok' ? (read.section.environments[environment.key] ?? null) : null;
  // projects.resolve drops links whose Server is gone, so each one's record is there.
  const linked = links
    .filter((link) => link.applet === 'shared' && link.kind === 'server')
    .map((link) => ({
      id: link.targetId,
      name: link.name,
      host: deps.store.servers.get(link.targetId)?.host ?? '',
    }));
  const ordered = deployOrder(linked, settings);
  const problem = problemOf(project, read, settings, ordered);
  const servers = ordered.map(({ id, name }) => ({ id, name }));
  const server = servers[0];
  const target: UsableTarget | null =
    problem === null && read.state === 'ok' && settings !== null && server !== undefined
      ? {
          project,
          environment,
          settings,
          server,
          servers,
          recipe: resolveRecipe(read.section.recipe, settings, project.detected, project.rootPath),
          branch: settings.branch ?? project.detected.defaultBranch ?? 'main',
          label: `${servers.map((s) => s.name).join(', ')}:${settings.path}`,
        }
      : null;
  return {
    environment,
    settings,
    servers: ordered.map((s, n) => ({ ...s, migrate: n === 0 })),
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
  return target;
}

/** One of the target's Servers by id (the migrate one when absent), or NOT_FOUND `notLinked` (§3.7). */
/** `target` on one of its Servers: the one asked for, else the migrate one (NOT_FOUND `notLinked`). */
export function onOneServer(target: UsableTarget, serverId: string | undefined): UsableTarget {
  const server = serverOf(target, serverId);
  return { ...target, server, servers: [server], label: `${server.name}:${target.settings.path}` };
}

export function serverOf(
  target: Pick<UsableTarget, 'server' | 'servers' | 'project' | 'environment'>,
  serverId: string | undefined,
): { id: string; name: string } {
  const server = serverId === undefined ? target.server : target.servers.find((s) => s.id === serverId);
  if (server === undefined)
    throw refusal(
      'NOT_FOUND',
      'notLinked',
      `That Server isn’t linked to ${target.project.name} · ${target.environment.name}`,
    );
  return server;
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
