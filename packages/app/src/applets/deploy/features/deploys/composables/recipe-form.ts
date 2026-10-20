import {
  DeployProjectSectionSchema,
  type DeployHealthCheck,
  type DeployMigratePreview,
  type DeployProjectSection,
  type DeployRecipe,
  type DeployStrategy,
} from '@suite/contracts';

// The Recipe tab's form (deploy applet design §3.2, §4.1 "Recipe") as text fields, and the project file's `deploy` key
// it writes. Saving starts from the section as it was read, so keys this version doesn't know and each environment's
// overrides stay as they are. Validation is the contract's own schema; each refused field gets its locale message.

export interface EnvironmentForm {
  path: string;
  branch: string;
}

export interface RecipeForm {
  strategy: DeployStrategy;
  repository: string;
  php: string;
  keepReleases: string;
  /** Each list one line per entry. */
  shared: string;
  build: string;
  beforeSwitch: string;
  afterSwitch: string;
  steps: string;
  migrateOn: boolean;
  /** Blank: the detected default (`php artisan migrate --force` for Laravel). */
  migrateRun: string;
  migratePreview: DeployMigratePreview;
  healthOn: boolean;
  healthUrl: string;
  healthStatus: string;
  healthTimeout: string;
  timeoutMinutes: string;
  environments: Record<string, EnvironmentForm>;
}

const DEFAULT_HEALTH = { expectStatus: 200, timeoutSeconds: 30 };

const lines = (list: readonly string[]): string => list.join('\n');
const unlines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
/** A number field as typed: blank is no number, so the schema refuses it. */
const numberOf = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

export function toForm(section: DeployProjectSection): RecipeForm {
  const { recipe } = section;
  const health = recipe.healthCheck;
  return {
    strategy: recipe.strategy,
    repository: recipe.repository ?? '',
    php: recipe.php ?? '',
    keepReleases: String(recipe.keepReleases),
    shared: lines(recipe.shared),
    build: lines(recipe.build),
    beforeSwitch: lines(recipe.beforeSwitch),
    afterSwitch: lines(recipe.afterSwitch),
    steps: lines(recipe.steps),
    migrateOn: recipe.migrate !== null,
    migrateRun: recipe.migrate?.run ?? '',
    migratePreview: recipe.migrate?.preview ?? 'laravel',
    healthOn: health !== null,
    healthUrl: health?.url ?? '',
    healthStatus: String(health?.expectStatus ?? DEFAULT_HEALTH.expectStatus),
    healthTimeout: String(health?.timeoutSeconds ?? DEFAULT_HEALTH.timeoutSeconds),
    timeoutMinutes: String(recipe.timeoutMinutes),
    environments: Object.fromEntries(
      Object.entries(section.environments).map(([key, env]) => [
        key,
        { path: env.path, branch: env.branch ?? '' },
      ]),
    ),
  };
}

/** Sets an optional key, or removes it when the value is undefined (absent keys default in the core). */
function optional<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
  if (value === undefined) delete target[key];
  else target[key] = value;
}

export function fromForm(form: RecipeForm, base: DeployProjectSection): DeployProjectSection {
  const health: DeployHealthCheck | null = form.healthOn
    ? {
        url: form.healthUrl.trim(),
        expectStatus: numberOf(form.healthStatus),
        timeoutSeconds: numberOf(form.healthTimeout),
      }
    : null;
  const recipe: DeployRecipe = {
    ...base.recipe,
    strategy: form.strategy,
    keepReleases: numberOf(form.keepReleases),
    shared: unlines(form.shared),
    build: unlines(form.build),
    beforeSwitch: unlines(form.beforeSwitch),
    afterSwitch: unlines(form.afterSwitch),
    healthCheck: health,
    timeoutMinutes: numberOf(form.timeoutMinutes),
    steps: unlines(form.steps),
  };
  optional(recipe, 'repository', form.repository.trim() || undefined);
  optional(recipe, 'php', form.php.trim() || undefined);
  const run = form.migrateRun.trim();
  optional(
    recipe,
    'migrate',
    !form.migrateOn ? null : run === '' ? undefined : { run, preview: form.migratePreview },
  );

  const environments = { ...base.environments };
  for (const [key, env] of Object.entries(form.environments)) {
    const path = env.path.trim();
    const known = base.environments[key];
    if (path === '' && known === undefined) {
      delete environments[key];
      continue;
    }
    const next = { ...known, path };
    optional(next, 'branch', env.branch.trim() || undefined);
    environments[key] = next;
  }
  return { ...base, recipe, environments };
}

/** The form field a schema issue's path points at (`recipe.healthCheck.url` is healthUrl). */
function fieldOf(path: readonly PropertyKey[]): string | null {
  const [root, key, sub] = path.map(String);
  if (root === 'environments' && key !== undefined && (sub === 'path' || sub === 'branch'))
    return `environments.${key}.${sub}`;
  if (root !== 'recipe' || key === undefined) return null;
  if (key === 'migrate') return 'migrateRun';
  if (key === 'healthCheck')
    return sub === 'expectStatus' ? 'healthStatus' : sub === 'timeoutSeconds' ? 'healthTimeout' : 'healthUrl';
  return key;
}

/**
 * The fields the contract refuses, each with the i18n key of its message (`deploy.recipe.invalid.<field>`, an
 * environment's under `path` and `branch`). Empty when the form saves as it is.
 */
export function formErrors(form: RecipeForm, base: DeployProjectSection): Record<string, string> {
  const parsed = DeployProjectSectionSchema.safeParse(fromForm(form, base));
  if (parsed.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const field = fieldOf(issue.path);
    if (field === null || field in errors) continue;
    const message = field.startsWith('environments.') ? (field.split('.').at(-1) ?? field) : field;
    errors[field] = `deploy.recipe.invalid.${message}`;
  }
  return errors;
}
