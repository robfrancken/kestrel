import {
  suiteError,
  type DeployEnvironmentSettings,
  type DeployRungInfo,
  type DeployTargetProblem,
  type DeployTargetServer,
  type MainMethods,
  type Project,
  type ProjectEnvironment,
  type Server,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { linkedServers, projectRecord, projectView } from '#mock-core/runtime/projects';
import { sha256Hex } from '#mock-core/runtime/hash';
import { effective, registerPreview, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { readRecipe, resolveRecipe, type RecipeRead } from './recipe';
import { refusal } from './refusals';
import { deployStore, type ResolvedRecipe } from './store';

// A Project environment as a deploy target (deploy applet design §3.3, §3.8): its recipe entry, its linked Servers
// (deploy Phase 2 plan §3.7: several, matched to the `servers` list by host), what stops it, its effective `deploy`
// rung, and whether main has approved the recipe it runs (review of #147), with its worker and cron lines (§5.2).

export interface TargetInfo {
  project: Project;
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings | null;
  /** The linked Servers, the migrate one first. */
  servers: DeployTargetServer[];
  problem: DeployTargetProblem | null;
}

/** A target with nothing in its way, though its recipe may still need approving. */
export interface UsableTarget {
  project: Project;
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings;
  /** The migrate Server: the only one, or the one that runs migrations. */
  server: Server;
  /** Every Server, the migrate one first. */
  servers: Server[];
  recipe: ResolvedRecipe;
  /** The environment's branch: its setting, else the detected default branch, else main. */
  branch: string;
  /** `<server name>:<path>` (`web-1, web-2:<path>` for several): the approval's target. */
  label: string;
}

type RecipeProcess = NonNullable<
  NonNullable<MainMethods['main.confirmProgram']['params']['recipe']>['processes']
>[number];

const sameHost = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The linked Servers in deploy order: the migrate one first (the list's, else the first by name), then by name. */
function deployOrder(linked: readonly Server[], settings: DeployEnvironmentSettings | null): Server[] {
  const byName = [...linked].sort((a, b) => a.name.localeCompare(b.name));
  const host = settings?.servers?.find((entry) => entry.migrate)?.host;
  const migrate = (host === undefined ? undefined : byName.find((s) => sameHost(s.host, host))) ?? byName[0];
  return migrate === undefined ? [] : [migrate, ...byName.filter((s) => s !== migrate)];
}

/** With a `servers` list: a listed host without a linked Server, or a linked Server that isn't listed (§3.7). */
function listProblem(
  servers: readonly Server[],
  settings: DeployEnvironmentSettings,
): DeployTargetProblem | null {
  const listed = settings.servers;
  if (listed === undefined) return null;
  if (listed.some((entry) => !servers.some((s) => sameHost(s.host, entry.host)))) return 'serverMissing';
  if (servers.some((s) => !listed.some((entry) => sameHost(s.host, entry.host)))) return 'serverNotListed';
  return null;
}

interface Resolved extends TargetInfo {
  target: UsableTarget | null;
}

/** Every problem but the recipe's approval, in DEPLOY_TARGET_PROBLEMS' order. */
function problemOf(
  project: Project,
  read: RecipeRead,
  settings: DeployEnvironmentSettings | null,
  servers: Server[],
): DeployTargetProblem | null {
  if (project.missing) return 'folderMissing';
  if (read.state === 'absent') return 'noRecipe';
  if (read.state === 'invalid') return 'invalidRecipe';
  if (settings === null) return 'noSettings';
  if (servers.length === 0) return 'noServer';
  return listProblem(servers, settings);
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

/** The worker, scheduler and cron lines the Server page installs, which join the recipe's approval (§5.2). */
export function recipeProcesses(settings: DeployEnvironmentSettings): RecipeProcess[] {
  return [
    ...(settings.workers ?? []).map((w) => ({
      kind: 'worker' as const,
      name: w.name,
      command: w.command,
      schedule: null,
    })),
    ...(settings.schedule
      ? [
          {
            kind: 'cron' as const,
            name: 'schedule',
            command: 'php artisan schedule:run',
            schedule: '* * * * *',
          },
        ]
      : []),
    ...(settings.cron ?? []).map((c) => ({
      kind: 'cron' as const,
      name: c.name,
      command: c.command,
      schedule: c.schedule,
    })),
  ];
}

/**
 * What an approval covers: the Project environment, its Servers and path, the recipe exactly as it will run, and
 * (2.38.0) that its smoke checks run after each deploy, when they do: turning that on asks again.
 */
const approvalKey = ({ project, environment, servers, settings, recipe }: UsableTarget): string =>
  `${project.id}\u0000${environment.key}\u0000${JSON.stringify({
    serverIds: servers.map((s) => s.id),
    path: settings.path,
    recipe,
    processes: recipeProcesses(settings),
    ...(recipe.smoke.length > 0 && settings.smokeAfterDeploy === true ? { smokeAfterDeploy: true } : {}),
  })}`;

/** A recipe that runs no command line and installs no process has nothing to approve. */
const nothingToApprove = (target: UsableTarget): boolean =>
  recipeCommands(target.recipe).length === 0 &&
  recipeProcesses(target.settings).length === 0 &&
  target.recipe.smoke.length === 0;

/** Main has approved the recipe for this environment on this machine, as it will run. */
export const approved = (mock: MockState, target: UsableTarget): boolean =>
  nothingToApprove(target) || deployStore(mock).approvedRecipes.has(approvalKey(target));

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
  const servers = deployOrder(linkedServers(mock, project.id, environment.key), settings);
  const problem = problemOf(project, read, settings, servers);
  const server = servers[0];
  const target =
    problem === null && settings !== null && server !== undefined && read.state === 'ok'
      ? {
          project,
          environment,
          settings,
          server,
          servers,
          recipe: resolveRecipe(read.section.recipe, settings, project.detected),
          branch: settings.branch ?? project.detected.defaultBranch ?? 'main',
          label: `${servers.map((s) => s.name).join(', ')}:${settings.path}`,
        }
      : null;
  return {
    project,
    environment,
    settings,
    servers: servers.map((s, n) => ({ id: s.id, name: s.name, host: s.host, migrate: n === 0 })),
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
  if (nothingToApprove(target)) return;
  const commands = [
    ...recipeCommands(target.recipe),
    ...recipeProcesses(target.settings).map((p) => p.command),
  ];
  if (commands.includes('decline'))
    throw suiteError(
      'PROMPT_CANCELLED',
      `The recipe for ${target.project.name} · ${target.environment.name} wasn’t approved`,
    );
  rememberApproval(mock, target);
}

/** One Server of the target by id (default: the migrate Server), or NOT_FOUND `notLinked`. */
export function serverOf(target: UsableTarget, serverId: string | undefined): Server {
  if (serverId === undefined) return target.server;
  const server = target.servers.find((s) => s.id === serverId);
  if (!server)
    throw refusal(
      'NOT_FOUND',
      'notLinked',
      `That Server isn’t linked to ${target.project.name} · ${target.environment.name}`,
    );
  return server;
}

/** Walks the `write` rung for `summary`, previewed by `payload`'s hash. */
export async function approveWrite(
  mock: MockState,
  target: UsableTarget,
  label: string,
  summary: string,
  payload: unknown,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const previewHash = await sha256Hex(JSON.stringify({ applet: 'deploy', target: label, payload }));
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: 'write',
    target: label,
    payloadHash: previewHash,
    summary,
  });
  await requireApproval(
    mock,
    {
      applet: 'deploy',
      riskClass: 'write',
      target: label,
      context: { projectId: target.project.id, environmentKey: target.environment.key },
      previewHash,
      summary,
    },
    origin,
    signal,
  );
}

/** The effective `deploy` rung of a Project environment, and where it came from. */
export function rungInfo(mock: MockState, projectId: string, environmentKey: string): DeployRungInfo {
  const { policy } = effective(mock, { projectId, environmentKey });
  const source = policy.sources.deploy;
  return { rung: policy.rungs.deploy, source, team: source === 'team' ? policy.team : null };
}
