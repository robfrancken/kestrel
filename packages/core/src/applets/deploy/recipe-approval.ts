import { createHash } from 'node:crypto';

import { withBrand } from '@suite/brand';
import { suiteError, type SuiteErrorException } from '@suite/contracts';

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
// strategy always has a step.

/**
 * What a recipe approval is about: the Project environment, every Server it runs on (deploy Phase 2 plan §3.7, the
 * migrate one first) and its path, and the recipe as it will run.
 */
export interface RecipeUse {
  projectId: string;
  environmentKey: string;
  serverIds: string[];
  path: string;
  recipe: ResolvedDeployRecipe;
}

/** A target as a RecipeUse. */
export const recipeUse = (target: UsableTarget): RecipeUse => ({
  projectId: target.project.id,
  environmentKey: target.environment.key,
  serverIds: target.servers.map((server) => server.id),
  path: target.settings.path,
  recipe: target.recipe,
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
 * What main's box shows of a recipe: what the server fetches from (the script strategy fetches nothing), the URL it
 * checks after the switch (the script strategy checks none), and every command line in run order.
 */
function shownRecipe(recipe: ResolvedDeployRecipe): {
  repository: string | null;
  healthCheckUrl: string | null;
  commands: string[];
} {
  const releases = recipe.strategy === 'releases';
  return {
    repository: releases ? recipe.repository : null,
    healthCheckUrl: releases ? (recipe.healthCheck?.url ?? null) : null,
    commands: recipeCommands(recipe),
  };
}

/** Whether a recipe fetches nothing and runs no command line, so nothing of it reaches the Server to approve. */
const nothingToApprove = (shown: ReturnType<typeof shownRecipe>): boolean =>
  shown.repository === null && shown.commands.length === 0;

/**
 * The key of the user's approval: SHA-256 of JSON ['deployRecipe', projectId, environmentKey, strategy, each phase's
 * lines (build, migrate's command, beforeSwitch, afterSwitch, steps), what the server fetches from, the health check's
 * URL, the migration preview, the shared links, the PHP version, the Servers, path]. Each phase apart, not
 * recipeCommands' flat list: a line moved to another phase runs at another time. (choice) The Servers and path are
 * part of it beyond the plan's key: main's box names them, so an approval covers only the Servers and folder it showed,
 * and a Server that joins the environment asks again. One Server keys as its id alone, as before several Servers
 * (deploy Phase 2 plan §3.7), so its approvals still hold. The preview, shared links and PHP version aren't in the box,
 * but they change how the fetched code runs, so a change to one asks again.
 */
export function recipeApprovalHash(use: RecipeUse): string {
  const { recipe } = use;
  const { repository, healthCheckUrl } = shownRecipe(recipe);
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
  ];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

/** Whether main approved this recipe for this Project environment (or it fetches nothing and runs no command line). */
export function recipeApproved(store: Pick<AppStore, 'programApprovals'>, use: RecipeUse): boolean {
  return nothingToApprove(shownRecipe(use.recipe)) || store.programApprovals.has(recipeApprovalHash(use));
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
        return suiteError(
          'INVALID_INPUT',
          `The deploy recipe is too long to review before it runs (${REVIEW_LIMIT})`,
          { hint: 'Move long commands into a script in the repository.', data: { ...data, reason } },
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
  const shown = shownRecipe(target.recipe);
  if (nothingToApprove(shown)) return Promise.resolve();
  const { settings, servers, project, environment } = target;
  const { repository, healthCheckUrl, commands } = shown;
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
      ...shown,
    },
  };
  return askOnce(
    {
      hash: recipeApprovalHash(recipeUse(target)),
      shown: [settings.path, ...[repository, healthCheckUrl].filter((piece) => piece !== null), ...commands],
      signal: context.signal,
      ask: (signal) => deps.main.main.confirmProgram(params, signal === undefined ? {} : { signal }),
      refused: refused(target),
    },
    deps.store,
  );
}
