import {
  DeployProjectSectionSchema,
  isDeployRepository,
  ProjectFileSchema,
  suiteError,
  type DeployEnvironmentSettings,
  type DeployMigrate,
  type DeployProjectSection,
  type DeployRecipe,
  type Project,
  type ProjectFacts,
} from '@suite/contracts';

import { projectFileAt, projectRecord, projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { invalidInput } from '#mock-core/runtime/timeline';
import { refusal } from './refusals';
import type { ResolvedRecipe } from './store';

// The recipe (deploy applet design §3.2): the `deploy` key of the Project's (fake) project file, read, suggested from
// the detected facts and written with the same rules as the core.

export type RecipeRead =
  | { state: 'ok'; section: DeployProjectSection }
  | { state: 'absent' }
  | { state: 'invalid'; error: { path: string; message: string } };

const LARAVEL_MIGRATE: DeployMigrate = { run: 'php artisan migrate --force', preview: 'laravel' };
const COMPOSER_INSTALL = 'composer install --no-dev --prefer-dist --no-interaction --optimize-autoloader';

/** The project file's `deploy` key; a project file that is missing or unreadable has none. */
export function readRecipe(mock: MockState, project: Project): RecipeRead {
  const file = projectFileAt(mock, project.rootPath);
  if (file.state !== 'ok' || file.file['deploy'] === undefined) return { state: 'absent' };
  const parsed = DeployProjectSectionSchema.safeParse(file.file['deploy']);
  if (parsed.success) return { state: 'ok', section: parsed.data };
  const issue = parsed.error.issues[0];
  return {
    state: 'invalid',
    error: { path: issue?.path.map(String).join('.') ?? '', message: issue?.message ?? 'Invalid recipe' },
  };
}

/** deploy.recipe.get. */
export function recipeState(mock: MockState, projectId: string) {
  const read = readRecipe(mock, projectView(mock, projectRecord(mock, projectId)));
  return {
    section: read.state === 'ok' ? read.section : null,
    state: read.state,
    error: read.state === 'invalid' ? read.error : null,
  };
}

/** The Project's git remote, when the server could fetch from it. */
const detectedRepository = (facts: ProjectFacts): string | null =>
  facts.gitRemote !== null && isDeployRepository(facts.gitRemote) ? facts.gitRemote : null;

/** deploy.recipe.suggest: from the detected facts only, nothing written. */
export function suggestRecipe(mock: MockState, projectId: string): DeployProjectSection {
  const project = projectView(mock, projectRecord(mock, projectId));
  const facts = project.detected;
  const laravel = facts.laravel;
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
      // Laravel answers /up, but the facts don't say where the site lives.
      healthCheck: null,
    },
    environments,
  });
}

/**
 * deploy.recipe.save: writes the `deploy` key and keeps every other one. No project file → INVALID_INPUT
 * `noProjectFile` (write it first); an invalid one → PROJECT_FILE_INVALID, so the edit never replaces it. A recipe that
 * changes what an environment runs needs deploy.recipe.approve again (target.ts).
 */
export function saveRecipe(mock: MockState, projectId: string, section: DeployProjectSection): void {
  const project = projectView(mock, projectRecord(mock, projectId));
  const file = projectFileAt(mock, project.rootPath);
  if (file.state === 'invalid')
    throw suiteError('PROJECT_FILE_INVALID', file.message, {
      hint: 'Fix the project file first, so your edits don’t replace it.',
      data: { line: file.line },
    });
  if (project.missing || file.state !== 'ok')
    throw refusal(
      'INVALID_INPUT',
      'noProjectFile',
      `${project.name} has no readable project file`,
      'Write the project file first.',
    );
  const next = { ...file.file, deploy: structuredClone(section) };
  const checked = ProjectFileSchema.safeParse(next);
  if (!checked.success) throw invalidInput('the project file', checked.error);
  mock.projectFiles.set(project.rootPath, next);
  mock.persist('projects');
  mock.events.broadcast('projects.changed', { projectId, reason: 'file' });
}

/** What one environment runs: its overrides applied, and `repository` and `migrate` from the facts when absent. */
export function resolveRecipe(
  recipe: DeployRecipe,
  settings: DeployEnvironmentSettings,
  facts: ProjectFacts,
): ResolvedRecipe {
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
    smoke: structuredClone(recipe.smoke?.checks ?? []),
  };
}
