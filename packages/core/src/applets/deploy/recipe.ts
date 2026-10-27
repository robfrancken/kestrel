import {
  DeployProjectSectionSchema,
  isDeployRepository,
  ProjectFileSchema,
  suiteError,
  type DeployEnvironmentSettings,
  type DeployMigrate,
  type DeployProjectSection,
  type DeployRecipe,
  type DeploySmoke,
  type DeployStrategy,
  type Project,
  type ProjectFacts,
} from '@suite/contracts';

import { readProjectFile, writeProjectFileSection } from '#core/projects/file';
import type { AppStore } from '#core/store/types';
import { invalidInput } from '#core/util/invalid-input';
import { refusal } from './refusals';
import type { ResolvedRecipe } from './runner/types';

// The recipe (deploy applet design §3.2): the `deploy` key of the local Project folder's project file (D4), read,
// suggested from the detected facts with no network, saved with the core's key-preserving rewrite, and resolved for one
// environment as it will run.

const SECTION = 'deploy';
const LARAVEL_MIGRATE: DeployMigrate = { run: 'php artisan migrate --force', preview: 'laravel' };
const COMPOSER_INSTALL = 'composer install --no-dev --prefer-dist --no-interaction --optimize-autoloader';

export type RecipeRead =
  | { state: 'ok'; section: DeployProjectSection }
  | { state: 'absent' }
  | { state: 'invalid'; error: { path: string; message: string } };

/**
 * The recipe one environment runs: the environment's overrides applied, and `repository` and `migrate` defaulted from
 * the Project's facts. `repository` is null when neither the recipe nor the facts name one the server could fetch.
 */
export interface ResolvedDeployRecipe extends Omit<ResolvedRecipe, 'repository'> {
  strategy: DeployStrategy;
  repository: string | null;
  /**
   * The upload source (deploy Phase 2 plan PR 18, Q7): the Project folder whose commit goes up as git's archive, in
   * place of a fetch on the Server. Only a recipe with `source: 'upload'` has it; absent, the Server fetches.
   */
  uploadFrom?: string;
  /**
   * The smoke checks (deploy Phase 4 plan §3.1.1): read-only checks the core runs after a deploy, approved with the
   * recipe. Only a recipe that lists some has them.
   */
  smoke?: DeploySmoke;
}

/**
 * The project file's `deploy` key as the core sees it now: the file in the Project folder, or its last valid copy
 * while the file is invalid or the folder is gone (as the code applet reads its section).
 */
export async function readRecipe(store: Pick<AppStore, 'projects'>, project: Project): Promise<RecipeRead> {
  const file = project.missing ? null : await readProjectFile(project.rootPath);
  const source =
    file?.state === 'ok'
      ? file.file
      : file === null || file.state === 'invalid'
        ? (store.projects.get(project.id)?.data.lastGoodFile ?? null)
        : null;
  const raw = (source as Record<string, unknown> | null)?.[SECTION];
  if (raw === undefined) return { state: 'absent' };
  const parsed = DeployProjectSectionSchema.safeParse(raw);
  if (parsed.success) return { state: 'ok', section: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    state: 'invalid',
    error: { path: issue?.path.map(String).join('.') ?? '', message: issue?.message ?? 'Invalid recipe' },
  };
}

/** The Project's git remote, when the server could fetch from it. */
const detectedRepository = (facts: ProjectFacts): string | null =>
  facts.gitRemote !== null && isDeployRepository(facts.gitRemote) ? facts.gitRemote : null;

/** deploy.recipe.suggest: from the detected facts only. Laravel answers /up, but the facts don't say where it lives. */
export function suggestRecipe(project: Project): DeployProjectSection {
  const facts = project.detected;
  const { laravel } = facts;
  const php = /(\d+)\.(\d+)/.exec(facts.phpConstraint ?? '');
  const repository = detectedRepository(facts);
  const slug =
    project.name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '') || 'app';
  const branch = facts.defaultBranch ?? 'main';
  const environments = Object.fromEntries(
    project.environments
      .filter((environment) => environment.tag !== 'local')
      .map((environment) => [
        environment.key,
        {
          path: environment.tag === 'production' ? `/var/www/${slug}` : `/var/www/${slug}-${environment.key}`,
          branch,
        },
      ]),
  );
  return DeployProjectSectionSchema.parse({
    recipe: {
      strategy: 'releases',
      ...(repository === null ? {} : { repository }),
      ...(php ? { php: `${php[1]}.${php[2]}` } : {}),
      build: [
        ...(laravel || facts.phpConstraint !== null ? [COMPOSER_INSTALL] : []),
        ...(laravel || facts.nodeEngines !== null ? ['npm ci && npm run build'] : []),
      ],
      migrate: laravel ? LARAVEL_MIGRATE : null,
      beforeSwitch: laravel ? ['php artisan optimize'] : [],
      afterSwitch: laravel ? ['php artisan queue:restart'] : [],
      healthCheck: null,
    },
    environments,
  });
}

/**
 * deploy.recipe.save: writes the `deploy` key and keeps every other one. No project file → INVALID_INPUT
 * `noProjectFile`; an invalid one → PROJECT_FILE_INVALID, so the edit never replaces it; a section the project file
 * may not hold (a secret-looking key at any depth) → INVALID_INPUT, with nothing written.
 */
export async function saveRecipe(project: Project, section: DeployProjectSection): Promise<void> {
  const file = project.missing ? null : await readProjectFile(project.rootPath);
  if (file?.state === 'invalid')
    throw suiteError('PROJECT_FILE_INVALID', file.message, {
      hint: 'Fix the project file first, so your edits don’t replace it.',
      data: { line: file.line },
    });
  if (file?.state !== 'ok')
    throw refusal(
      'INVALID_INPUT',
      'noProjectFile',
      `${project.name} has no readable project file`,
      'Write the project file first.',
    );
  const checked = ProjectFileSchema.safeParse({ ...file.file, [SECTION]: section });
  if (!checked.success) throw invalidInput('the project file', checked.error);
  await writeProjectFileSection(project.rootPath, SECTION, section);
}

/**
 * What one environment runs: its overrides applied, `repository` and `migrate` from the facts when absent, and for an
 * `upload` recipe the Project folder `root` it uploads from.
 */
export function resolveRecipe(
  recipe: DeployRecipe,
  settings: DeployEnvironmentSettings,
  facts: ProjectFacts,
  root: string,
): ResolvedDeployRecipe {
  const overrides = settings.overrides ?? {};
  return {
    strategy: recipe.strategy,
    repository: recipe.repository ?? detectedRepository(facts),
    php: recipe.php ?? null,
    keepReleases: recipe.keepReleases,
    shared: [...recipe.shared],
    build: [...(overrides.build ?? recipe.build)],
    migrate: recipe.migrate !== undefined ? recipe.migrate : facts.laravel ? LARAVEL_MIGRATE : null,
    beforeSwitch: [...(overrides.beforeSwitch ?? recipe.beforeSwitch)],
    afterSwitch: [...(overrides.afterSwitch ?? recipe.afterSwitch)],
    healthCheck: overrides.healthCheck !== undefined ? overrides.healthCheck : recipe.healthCheck,
    timeoutMinutes: recipe.timeoutMinutes,
    steps: [...recipe.steps],
    ...(recipe.source === 'upload' ? { uploadFrom: root } : {}),
    ...(recipe.smoke === undefined ? {} : { smoke: { checks: [...recipe.smoke.checks] } }),
  };
}

/** The command lines the recipe runs on the Server, in the order they run: what main's box lists. */
export function recipeCommands(recipe: ResolvedDeployRecipe): string[] {
  if (recipe.strategy === 'script') return [...recipe.steps];
  return [
    ...recipe.build,
    ...(recipe.migrate ? [recipe.migrate.run] : []),
    ...recipe.beforeSwitch,
    ...recipe.afterSwitch,
  ];
}
