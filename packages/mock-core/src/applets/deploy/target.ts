import {
  suiteError,
  type DeployEnvironmentSettings,
  type DeployRungInfo,
  type DeployTargetProblem,
  type Project,
  type ProjectEnvironment,
  type Server,
} from '@suite/contracts';

import { linkedServers, projectRecord, projectView } from '#mock-core/runtime/projects';
import { effective } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { readRecipe, resolveRecipe, type RecipeRead } from './recipe';
import type { ResolvedRecipe } from './store';

// A Project environment as a deploy target (deploy applet design §3.3, §3.8): its recipe entry, its one linked Server,
// what stops it, and its effective `deploy` rung.

export interface TargetInfo {
  project: Project;
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings | null;
  servers: Server[];
  problem: DeployTargetProblem | null;
}

/** A target with nothing in its way. */
export interface UsableTarget {
  project: Project;
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings;
  server: Server;
  recipe: ResolvedRecipe;
  /** The environment's branch: its setting, else the detected default branch, else main. */
  branch: string;
  /** `<server name>:<path>`: the approval's target. */
  label: string;
}

function problemOf(
  project: Project,
  read: RecipeRead,
  settings: unknown,
  servers: Server[],
): DeployTargetProblem | null {
  if (project.missing) return 'folderMissing';
  if (read.state === 'absent') return 'noRecipe';
  if (read.state === 'invalid') return 'invalidRecipe';
  if (settings === null) return 'noSettings';
  if (servers.length === 0) return 'noServer';
  if (servers.length > 1) return 'severalServers';
  return null;
}

function infoOf(
  mock: MockState,
  project: Project,
  read: RecipeRead,
  environment: ProjectEnvironment,
): TargetInfo {
  const settings = read.state === 'ok' ? (read.section.environments[environment.key] ?? null) : null;
  const servers = linkedServers(mock, project.id, environment.key);
  return {
    project,
    environment,
    settings: settings && structuredClone(settings),
    servers,
    problem: problemOf(project, read, settings, servers),
  };
}

/** Every environment of the Project, in its order. */
export function targetInfos(mock: MockState, projectId: string): TargetInfo[] {
  const project = projectView(mock, projectRecord(mock, projectId));
  const read = readRecipe(mock, project);
  return project.environments.map((environment) => infoOf(mock, project, read, environment));
}

/** One environment; NOT_FOUND for an unknown Project or environment. */
export function targetInfo(mock: MockState, projectId: string, environmentKey: string): TargetInfo {
  const project = projectView(mock, projectRecord(mock, projectId));
  const environment = project.environments.find((e) => e.key === environmentKey);
  if (!environment)
    throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
  return infoOf(mock, project, readRecipe(mock, project), environment);
}

/** The target, or DEPLOY_TARGET_INVALID saying what is in its way. */
export function usableTarget(mock: MockState, projectId: string, environmentKey: string): UsableTarget {
  const info = targetInfo(mock, projectId, environmentKey);
  const { project, environment, settings, servers } = info;
  const read = readRecipe(mock, project);
  const server = servers[0];
  if (info.problem !== null || settings === null || server === undefined || read.state !== 'ok')
    throw suiteError(
      'DEPLOY_TARGET_INVALID',
      `${project.name} · ${environment.name} can’t be deployed yet (${info.problem ?? 'noSettings'})`,
      { data: { problem: info.problem ?? 'noSettings' } },
    );
  return {
    project,
    environment,
    settings,
    server,
    recipe: resolveRecipe(read.section.recipe, settings, project.detected),
    branch: settings.branch ?? project.detected.defaultBranch ?? 'main',
    label: `${server.name}:${settings.path}`,
  };
}

/** The effective `deploy` rung of a Project environment, and where it came from. */
export function rungInfo(mock: MockState, projectId: string, environmentKey: string): DeployRungInfo {
  const { policy } = effective(mock, { projectId, environmentKey });
  const source = policy.sources.deploy;
  return { rung: policy.rungs.deploy, source, team: source === 'team' ? policy.team : null };
}
