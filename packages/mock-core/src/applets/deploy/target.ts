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
import { refusal } from './refusals';
import { deployStore, type ResolvedRecipe } from './store';

// A Project environment as a deploy target (deploy applet design §3.3, §3.8): its recipe entry, its one linked Server,
// what stops it, its effective `deploy` rung, and whether main has approved the recipe it runs (review of #147).

export interface TargetInfo {
  project: Project;
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings | null;
  servers: Server[];
  problem: DeployTargetProblem | null;
}

/** A target with nothing in its way, though its recipe may still need approving. */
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

interface Resolved extends TargetInfo {
  target: UsableTarget | null;
}

/** Every problem but the recipe's approval, in DEPLOY_TARGET_PROBLEMS' order. */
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

/** The command lines the recipe runs on the Server, in the order they run: what main's box lists. */
export function recipeCommands(recipe: ResolvedRecipe): string[] {
  if (recipe.strategy === 'script') return [...recipe.steps];
  return [
    ...recipe.build,
    ...(recipe.migrate ? [recipe.migrate.run] : []),
    ...recipe.beforeSwitch,
    ...recipe.afterSwitch,
  ];
}

/** What an approval covers: the Project environment, its Server and path, and the recipe exactly as it will run. */
const approvalKey = ({ project, environment, server, settings, recipe }: UsableTarget): string =>
  `${project.id}\u0000${environment.key}\u0000${JSON.stringify({ serverId: server.id, path: settings.path, recipe })}`;

/** A recipe that runs no command line has nothing to approve. */
const approved = (mock: MockState, target: UsableTarget): boolean =>
  recipeCommands(target.recipe).length === 0 || deployStore(mock).approvedRecipes.has(approvalKey(target));

export function rememberApproval(mock: MockState, target: UsableTarget): void {
  deployStore(mock).approvedRecipes.add(approvalKey(target));
}

function resolve(
  mock: MockState,
  project: Project,
  read: RecipeRead,
  environment: ProjectEnvironment,
): Resolved {
  const found = read.state === 'ok' ? (read.section.environments[environment.key] ?? null) : null;
  const settings = found && structuredClone(found);
  const servers = linkedServers(mock, project.id, environment.key);
  const problem = problemOf(project, read, settings, servers);
  const server = servers[0];
  const target =
    problem === null && settings !== null && server !== undefined && read.state === 'ok'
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
    project,
    environment,
    settings,
    servers,
    problem: problem ?? (target !== null && !approved(mock, target) ? 'recipeNotApproved' : null),
    target,
  };
}

/** Every environment of the Project, in its order. */
export function targetInfos(mock: MockState, projectId: string): TargetInfo[] {
  const project = projectView(mock, projectRecord(mock, projectId));
  const read = readRecipe(mock, project);
  return project.environments.map((environment) => resolve(mock, project, read, environment));
}

/**
 * The target, or DEPLOY_TARGET_INVALID with what is in its way. Checks, releases and the lock read the Server without
 * running the recipe, so only `approved` refuses a recipe main hasn't approved.
 */
export function usableTarget(
  mock: MockState,
  projectId: string,
  environmentKey: string,
  needs: 'reachable' | 'approved' = 'reachable',
): UsableTarget {
  const project = projectView(mock, projectRecord(mock, projectId));
  const environment = project.environments.find((e) => e.key === environmentKey);
  if (!environment)
    throw suiteError('NOT_FOUND', `Environment "${environmentKey}" not found in ${project.name}`);
  const resolved = resolve(mock, project, readRecipe(mock, project), environment);
  const { target, problem } = resolved;
  if (target === null || (needs === 'approved' && problem !== null)) {
    const reason = problem ?? 'noSettings';
    throw refusal(
      'DEPLOY_TARGET_INVALID',
      reason,
      `${project.name} · ${environment.name} can’t be deployed yet (${reason})`,
    );
  }
  return target;
}

/**
 * deploy.recipe.approve. Main's "Run a program?" box approves the command list; the mock has no main, so it answers
 * as it does for a pre-connect command (runtime/connections.ts): yes, unless a line is `decline`.
 */
export function approveRecipe(mock: MockState, projectId: string, environmentKey: string): void {
  const target = usableTarget(mock, projectId, environmentKey);
  const commands = recipeCommands(target.recipe);
  if (commands.length === 0) return;
  if (commands.includes('decline'))
    throw suiteError(
      'PROMPT_CANCELLED',
      `The recipe for ${target.project.name} · ${target.environment.name} wasn’t approved`,
    );
  rememberApproval(mock, target);
}

/** The effective `deploy` rung of a Project environment, and where it came from. */
export function rungInfo(mock: MockState, projectId: string, environmentKey: string): DeployRungInfo {
  const { policy } = effective(mock, { projectId, environmentKey });
  const source = policy.sources.deploy;
  return { rung: policy.rungs.deploy, source, team: source === 'team' ? policy.team : null };
}
