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
// line, repository, Server or path misses the key and asks again. A recipe that runs no command line has nothing to
// approve.

/** What a recipe approval is about: the Project environment, its Server and path, and the recipe as it will run. */
export interface RecipeUse {
  projectId: string;
  environmentKey: string;
  serverId: string;
  path: string;
  recipe: ResolvedDeployRecipe;
}

/** A target as a RecipeUse. */
export const recipeUse = (target: UsableTarget): RecipeUse => ({
  projectId: target.project.id,
  environmentKey: target.environment.key,
  serverId: target.server.id,
  path: target.settings.path,
  recipe: target.recipe,
});

/**
 * The key of the user's approval: SHA-256 of JSON ['deployRecipe', projectId, environmentKey, every command line in run
 * order, repository, serverId, path]. (choice) The Server and path are part of it beyond the plan's key: main's box
 * names them, so an approval covers only the Server and folder it showed.
 */
export function recipeApprovalHash(use: RecipeUse): string {
  const key = [
    'deployRecipe',
    use.projectId,
    use.environmentKey,
    recipeCommands(use.recipe),
    use.recipe.repository,
    use.serverId,
    use.path,
  ];
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

/** Whether main approved this recipe for this Project environment (or it runs no command line). */
export function recipeApproved(store: Pick<AppStore, 'programApprovals'>, use: RecipeUse): boolean {
  return recipeCommands(use.recipe).length === 0 || store.programApprovals.has(recipeApprovalHash(use));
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
 * deploy.recipe.approve: returns at once when this exact recipe was approved before (or runs no command line), else
 * after the user chose Run in main's box, which lists every line. PROMPT_CANCELLED when they declined.
 */
export function approveRecipe(
  target: UsableTarget,
  context: { windowId: string | null; signal?: AbortSignal },
  deps: { store: Pick<AppStore, 'programApprovals'>; main: MainClient },
): Promise<void> {
  const commands = recipeCommands(target.recipe);
  if (commands.length === 0) return Promise.resolve();
  const { settings, server, project, environment } = target;
  const params = {
    windowId: context.windowId,
    use: 'deployRecipe' as const,
    name: '',
    program: settings.path,
    args: [],
    recipe: { project: project.name, environment: environment.name, server: server.name, commands },
  };
  return askOnce(
    {
      hash: recipeApprovalHash(recipeUse(target)),
      shown: [settings.path, ...commands],
      signal: context.signal,
      ask: (signal) => deps.main.main.confirmProgram(params, signal === undefined ? {} : { signal }),
      refused: refused(target),
    },
    deps.store,
  );
}
