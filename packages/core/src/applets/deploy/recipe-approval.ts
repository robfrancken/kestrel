import { createHash } from 'node:crypto';

import { withBrand } from '@suite/brand';
import {
  suiteError,
  type DeployEnvironmentSettings,
  type DeploySmokeCheck,
  type MainMethods,
  type SuiteErrorException,
} from '@suite/contracts';

import { askOnce, REVIEW_LIMIT, type Refusal } from '#core/programs/ask-once';
import type { MainClient } from '#core/services';
import type { AppStore } from '#core/store/types';
import { recipeCommands, type ResolvedDeployRecipe } from './recipe';
import type { UsableTarget } from './targets';

// The deploy applet's D3, as changed by the review of #147 (security): nothing in a recipe runs on a Server until
// main's "Run a program?" box has approved that exact command list for that Project environment on this machine.
// A renderer has no route to `main.*`, so a compromised one can save a recipe (deploy.recipe.save asks nothing) but
// never approve it. Approvals share the programs' core-only table, keyed by a hash of what runs and where: a changed
// line, repository, Server or path misses the key and asks again. Since the review of #154 the box also shows what the
// server fetches (the code it fetches runs too: composer scripts, artisan, the migration preview) and the URL it checks,
// and the key also covers the strategy and the phase each line runs in (a line moved from beforeSwitch to build runs at
// prepare instead), what changes how the fetched code runs (the migration preview, the shared links, the PHP version)
// and the health check's URL. A recipe has nothing to approve only when it fetches nothing and runs no command line,
// as the box's contract says: a releases recipe with no repository and no line, whose run fails at `fetch` before any
// code runs on the server (the core only opens its SSH session and reads the deploy folder, read-only); the script
// strategy always has a step. Deploy Phase 2 plan Q9: the environment's worker, scheduler and cron lines run on the
// Server as recipe lines do, so the box lists them ("Keeps running", "On a schedule") and the key covers them. Deploy
// Phase 2 plan PR 18: an `upload` recipe fetches nothing on the Server, and its code comes from this machine's Project
// folder instead, which the box shows ("Uploads from") and the key covers; it always has something to approve. Deploy
// Phase 4 plan §3.1.1: a recipe's smoke checks are in the box, each verbatim ("Checks after a deploy"), and in the key,
// since a code check runs on the Server too and a SQL check reads the environment's database.

type ConfirmedRecipe = NonNullable<MainMethods['main.confirmProgram']['params']['recipe']>;

/** A worker, scheduler or cron line as main's box lists it. */
export type RecipeProcess = NonNullable<ConfirmedRecipe['processes']>[number];

/** A smoke check as main's box lists it: its kind, its name, and its SQL or code verbatim. */
type ShownSmokeCheck = NonNullable<ConfirmedRecipe['smoke']>[number];

/** What a smoke check runs: its SQL or its code, verbatim. */
const smokeText = (check: DeploySmokeCheck): string => (check.kind === 'sql' ? check.sql : check.code);

/** The worker, scheduler and cron lines the Server page installs from the environment's settings, in that order. */
export function recipeProcesses(settings: DeployEnvironmentSettings): RecipeProcess[] {
  return [
    ...(settings.workers ?? []).map((worker) => ({
      kind: 'worker' as const,
      name: worker.name,
      command: worker.command,
      schedule: null,
    })),
    ...(settings.schedule === true
      ? [
          {
            kind: 'cron' as const,
            name: 'schedule',
            command: 'php artisan schedule:run',
            schedule: '* * * * *',
          },
        ]
      : []),
    ...(settings.cron ?? []).map((job) => ({
      kind: 'cron' as const,
      name: job.name,
      command: job.command,
      schedule: job.schedule,
    })),
  ];
}

/**
 * What a recipe approval is about: the Project environment, every Server it runs on (deploy Phase 2 plan §3.7, the
 * migrate one first) and its path, the recipe as it will run, and the worker, scheduler and cron lines (Q9).
 */
export interface RecipeUse {
  projectId: string;
  environmentKey: string;
  serverIds: string[];
  path: string;
  recipe: ResolvedDeployRecipe;
  processes: RecipeProcess[];
  /** The environment runs the smoke checks after each deploy that succeeds (2.38.0). */
  smokeAfterDeploy: boolean;
}

/**
 * What of an environment's settings the approval covers besides its path: the worker, scheduler and cron lines, and
 * whether the smoke checks run after each deploy. None when the environment has no settings.
 */
export const settingsUse = (
  settings: DeployEnvironmentSettings | undefined,
): Pick<RecipeUse, 'processes' | 'smokeAfterDeploy'> => ({
  processes: settings ? recipeProcesses(settings) : [],
  smokeAfterDeploy: settings?.smokeAfterDeploy === true,
});

/** A target as a RecipeUse. */
export const recipeUse = (target: UsableTarget): RecipeUse => ({
  projectId: target.project.id,
  environmentKey: target.environment.key,
  serverIds: target.servers.map((server) => server.id),
  path: target.settings.path,
  recipe: target.recipe,
  ...settingsUse(target.settings),
});

/** The Servers main's box names, in its 200 characters: as many names as fit, then how many more. */
export function shownServers(names: readonly string[], max = 200): string {
  for (let shown = names.length; shown > 0; shown--) {
    const more = names.length - shown;
    const text = `${names.slice(0, shown).join(', ')}${more === 0 ? '' : ` and ${more} more`}`;
    if (text.length <= max) return text;
  }
  return `${Array.from(names[0] ?? '')
    .slice(0, max - 1)
    .join('')}…`;
}

/**
 * What main's box shows of a recipe: what the server fetches from (the script strategy and an upload fetch nothing),
 * the folder an upload comes from, the URL it checks after the switch (the script strategy checks none), every command
 * line in run order, the worker, scheduler and cron lines, and the smoke checks.
 */
function shownRecipe({
  recipe,
  processes,
  smokeAfterDeploy,
}: Pick<RecipeUse, 'recipe' | 'processes' | 'smokeAfterDeploy'>): {
  repository: string | null;
  uploadFrom: string | null;
  healthCheckUrl: string | null;
  commands: string[];
  processes: RecipeProcess[];
  smoke: ShownSmokeCheck[];
  smokeAfterDeploy: boolean;
} {
  const releases = recipe.strategy === 'releases';
  const uploadFrom = releases ? (recipe.uploadFrom ?? null) : null;
  return {
    repository: releases && uploadFrom === null ? recipe.repository : null,
    uploadFrom,
    healthCheckUrl: releases ? (recipe.healthCheck?.url ?? null) : null,
    commands: recipeCommands(recipe),
    processes,
    smoke: (recipe.smoke?.checks ?? []).map((check) => ({
      kind: check.kind,
      name: check.name,
      text: smokeText(check),
    })),
    smokeAfterDeploy: smokeAfterDeploy && (recipe.smoke?.checks.length ?? 0) > 0,
  };
}

/**
 * Whether a recipe fetches nothing, uploads nothing and runs no line, its own, a process's or a smoke check's: nothing
 * of it reaches the Server or the database.
 */
const nothingToApprove = (shown: ReturnType<typeof shownRecipe>): boolean =>
  shown.repository === null &&
  shown.uploadFrom === null &&
  shown.commands.length === 0 &&
  shown.processes.length === 0 &&
  shown.smoke.length === 0;

/**
 * The key of the user's approval: SHA-256 of JSON ['deployRecipe', projectId, environmentKey, strategy, each phase's
 * lines (build, migrate's command, beforeSwitch, afterSwitch, steps), what the server fetches from, the health check's
 * URL, the migration preview, the shared links, the PHP version, the Servers, path, the worker, scheduler and cron
 * lines]. Each phase apart, not recipeCommands' flat list: a line moved to another phase runs at another time.
 * (choice) The Servers and path are part of it beyond the plan's key: main's box names them, so an approval covers
 * only the Servers and folder it showed, and a Server that joins the environment asks again. One Server keys as its id
 * alone, as before several Servers (deploy Phase 2 plan §3.7), so its approvals still hold. The preview, shared links
 * and PHP version aren't in the box, but they change how the fetched code runs, so a change to one asks again. The
 * worker, scheduler and cron lines (Q9) are in the box and the key: a changed one asks again. So is the folder an upload
 * comes from (PR 18), added only when the recipe uploads, so every approval of a recipe that fetches still holds. So are
 * the smoke checks (deploy Phase 4 plan §3.1.1: each one's id, name, kind, text and expectation), added only when the
 * recipe lists some, for the same reason, and (2.38.0) that the environment runs them after each deploy, added only
 * when it does: the box says so, and turning it on asks again.
 */
export function recipeApprovalHash(use: RecipeUse): string {
  const { recipe } = use;
  const { repository, uploadFrom, healthCheckUrl, smokeAfterDeploy } = shownRecipe(use);
  const smoke = recipe.smoke?.checks ?? [];
  const key = [
    'deployRecipe',
    use.projectId,
    use.environmentKey,
    recipe.strategy,
    recipe.build,
    recipe.migrate?.run ?? null,
    recipe.beforeSwitch,
    recipe.afterSwitch,
    recipe.steps,
    repository,
    healthCheckUrl,
    recipe.migrate?.preview ?? null,
    recipe.shared,
    recipe.php,
    use.serverIds.length === 1 ? use.serverIds[0] : use.serverIds,
    use.path,
    use.processes.map((p) => [p.kind, p.name, p.command, p.schedule]),
    ...(uploadFrom === null ? [] : [['uploadFrom', uploadFrom]]),
    ...(smoke.length === 0
      ? []
      : [['smoke', smoke.map((c) => [c.id, c.name, c.kind, smokeText(c), c.expect])]]),
    ...(smokeAfterDeploy ? [['smokeAfterDeploy', true]] : []),
  ];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

const processKey = (processes: readonly RecipeProcess[]): string =>
  JSON.stringify(processes.map((p) => [p.kind, p.name, p.command, p.schedule]));

/**
 * Main's approval of the worker, scheduler and cron lines a change set rendered (review of #292): `changed` once the
 * project file names other lines, since the change set would install lines main may never have shown; else whether main
 * approved the recipe with exactly those lines.
 */
export function renderedApproval(
  store: Pick<AppStore, 'programApprovals'>,
  use: RecipeUse,
  rendered: readonly RecipeProcess[],
): 'approved' | 'notApproved' | 'changed' {
  if (processKey(use.processes) !== processKey(rendered)) return 'changed';
  return recipeApproved(store, use) ? 'approved' : 'notApproved';
}

/** Whether main approved this recipe for this Project environment (or it fetches nothing and runs no command line). */
export function recipeApproved(store: Pick<AppStore, 'programApprovals'>, use: RecipeUse): boolean {
  return nothingToApprove(shownRecipe(use)) || store.programApprovals.has(recipeApprovalHash(use));
}

/** The errors, each with `data.use`; they name the Project environment, never a command line. */
const refused =
  (target: UsableTarget) =>
  (reason: Refusal): SuiteErrorException => {
    const data = { use: 'deployRecipe' };
    const where = `${target.project.name} · ${target.environment.name}`;
    switch (reason) {
      case 'CANCELLED':
        return suiteError('CANCELLED', 'Approving the deploy recipe was cancelled', { data });
      case 'PROMPT_CANCELLED':
        return suiteError('PROMPT_CANCELLED', `The deploy recipe for ${where} wasn’t approved`, { data });
      case 'declinedBefore':
        return suiteError('PROMPT_CANCELLED', `The deploy recipe for ${where} wasn’t approved`, {
          hint: withBrand('Change the recipe, or restart {brand} to be asked again'),
          data,
        });
      case 'UNSUPPORTED':
        return suiteError('UNSUPPORTED', 'Approving a deploy recipe needs the confirmation dialog', { data });
      case 'tooLongToConfirm':
        // A smoke check's lines count too (review of #409), so the hint names them when the recipe lists some.
        return suiteError(
          'INVALID_INPUT',
          `The deploy recipe is too long to review before it runs (${REVIEW_LIMIT})`,
          {
            hint:
              (target.recipe.smoke?.checks.length ?? 0) > 0
                ? 'Move long commands into a script in the repository, and shorten long smoke checks.'
                : 'Move long commands into a script in the repository.',
            data: { ...data, reason },
          },
        );
    }
  };

/**
 * deploy.recipe.approve: returns at once when this exact recipe was approved before (or fetches nothing and runs no
 * command line), else after the user chose Run in main's box, which shows what the server fetches, the health check's
 * URL and every line. PROMPT_CANCELLED when they declined.
 */
export function approveRecipe(
  target: UsableTarget,
  context: { windowId: string | null; signal?: AbortSignal },
  deps: { store: Pick<AppStore, 'programApprovals'>; main: MainClient },
): Promise<void> {
  const use = recipeUse(target);
  const shown = shownRecipe(use);
  if (nothingToApprove(shown)) return Promise.resolve();
  const { settings, servers, project, environment } = target;
  const { repository, uploadFrom, healthCheckUrl, commands, processes, smoke, smokeAfterDeploy } = shown;
  const params = {
    windowId: context.windowId,
    use: 'deployRecipe' as const,
    name: '',
    program: settings.path,
    args: [],
    recipe: {
      project: project.name,
      environment: environment.name,
      server: shownServers(servers.map((s) => s.name)),
      repository,
      ...(uploadFrom === null ? {} : { uploadFrom }),
      healthCheckUrl,
      commands,
      processes,
      ...(smoke.length === 0 ? {} : { smoke }),
      ...(smokeAfterDeploy ? { smokeAfterDeploy } : {}),
    },
  };
  return askOnce(
    {
      hash: recipeApprovalHash(use),
      shown: [
        settings.path,
        ...[repository, uploadFrom, healthCheckUrl].filter((piece) => piece !== null),
        ...commands,
        ...processes.flatMap((p) => [p.command, ...(p.schedule === null ? [] : [p.schedule])]),
        // Each line of a check apart, as main shows them (review of #404): the line limit counts what the box shows.
        ...smoke.flatMap((check) => [check.name, ...check.text.split('\n')]),
      ],
      signal: context.signal,
      ask: (signal) => deps.main.main.confirmProgram(params, signal === undefined ? {} : { signal }),
      refused: refused(target),
    },
    deps.store,
  );
}
