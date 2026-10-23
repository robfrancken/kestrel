import {
  DeployProjectSectionSchema,
  type DeployCronJob,
  type DeployEnvironmentServer,
  type DeployEnvironmentSettings,
  type DeployHealthCheck,
  type DeployMigratePreview,
  type DeployProjectSection,
  type DeployRecipe,
  type DeploySource,
  type DeployStrategy,
  type DeployWorker,
} from '@suite/contracts';

// The Recipe tab's form (deploy applet design §3.2, §4.1 "Recipe") as text fields, and the project file's `deploy` key
// it writes. Saving starts from the section as it was read, so keys this version doesn't know and each environment's
// overrides stay as they are. Validation is the contract's own schema; each refused field gets its locale message.
// Phase 2's environment settings (deploy Phase 2 plan §3.4, §3.7) are lines too: a Server's host, `migrate` after the
// one that runs migrations; a worker's name, process count and command; a cron job's name, five fields and command.
// A line the form can't split reaches the schema as it is, so it is refused like any other bad value. The source
// (deploy Phase 2 plan PR 18) is a fetch unless the recipe says `upload`: the form writes `upload` only when chosen.

export interface EnvironmentForm {
  path: string;
  branch: string;
  servers: string;
  siteOn: boolean;
  domains: string;
  sitePhp: string;
  tls: boolean;
  bodySize: string;
  workers: string;
  schedule: boolean;
  cron: string;
}

export const blankEnvironment = (): EnvironmentForm => ({
  path: '',
  branch: '',
  servers: '',
  siteOn: false,
  domains: '',
  sitePhp: '',
  tls: false,
  bodySize: '',
  workers: '',
  schedule: false,
  cron: '',
});

export interface RecipeForm {
  strategy: DeployStrategy;
  source: DeploySource;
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

function environmentForm(env: DeployEnvironmentSettings): EnvironmentForm {
  const site = env.site;
  return {
    path: env.path,
    branch: env.branch ?? '',
    servers: lines(
      (env.servers ?? []).map((server) => (server.migrate ? `${server.host} migrate` : server.host)),
    ),
    siteOn: site !== undefined,
    domains: lines(site?.domains ?? []),
    sitePhp: site?.php ?? '',
    tls: site?.tls === 'letsencrypt',
    bodySize: site?.clientMaxBodySize ?? '',
    workers: lines((env.workers ?? []).map((w) => `${w.name} ${w.processes} ${w.command}`)),
    schedule: env.schedule === true,
    cron: lines((env.cron ?? []).map((job) => `${job.name} ${job.schedule} ${job.command}`)),
  };
}

function serverOf(line: string): DeployEnvironmentServer {
  const match = /^(\S+)\s+migrate$/.exec(line);
  return match ? { host: match[1] ?? '', migrate: true } : { host: line };
}

/** `name processes command`; anything else stays whole in `name`, which the schema refuses. */
function workerOf(line: string): DeployWorker {
  const match = /^(\S+)\s+(\d+)\s+(.+)$/.exec(line);
  return match
    ? { name: match[1] ?? '', processes: Number(match[2]), command: match[3] ?? '' }
    : { name: line, processes: Number.NaN, command: '' };
}

/** `name m h dom mon dow command`. */
function cronOf(line: string): DeployCronJob {
  const match = /^(\S+)\s+(\S+ \S+ \S+ \S+ \S+)\s+(.+)$/.exec(line);
  return match
    ? { name: match[1] ?? '', schedule: match[2] ?? '', command: match[3] ?? '' }
    : { name: line, schedule: '', command: '' };
}

/** Writes the form's Phase 2 settings into an environment's entry, removing the ones left empty. */
function applyPhase2(next: DeployEnvironmentSettings, env: EnvironmentForm): void {
  const list = <T>(text: string, of: (line: string) => T): T[] | undefined => {
    const entries = unlines(text).map(of);
    return entries.length > 0 ? entries : undefined;
  };
  optional(next, 'servers', list(env.servers, serverOf));
  optional(
    next,
    'site',
    env.siteOn
      ? {
          domains: unlines(env.domains),
          ...(env.sitePhp.trim() === '' ? {} : { php: env.sitePhp.trim() }),
          tls: env.tls ? 'letsencrypt' : 'none',
          clientMaxBodySize: env.bodySize.trim() || '64m',
        }
      : undefined,
  );
  optional(next, 'workers', list(env.workers, workerOf));
  optional(next, 'schedule', env.schedule ? true : undefined);
  optional(next, 'cron', list(env.cron, cronOf));
}

export function toForm(section: DeployProjectSection): RecipeForm {
  const { recipe } = section;
  const health = recipe.healthCheck;
  return {
    strategy: recipe.strategy,
    source: recipe.source ?? 'fetch',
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
      Object.entries(section.environments).map(([key, env]) => [key, environmentForm(env)]),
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
  // Absent is a fetch: a fetch the file named stays named, and upload is written only when chosen.
  optional(
    recipe,
    'source',
    form.source === 'upload' ? 'upload' : base.recipe.source === 'fetch' ? 'fetch' : undefined,
  );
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
    const next: DeployEnvironmentSettings = { ...known, path };
    optional(next, 'branch', env.branch.trim() || undefined);
    applyPhase2(next, env);
    environments[key] = next;
  }
  return { ...base, recipe, environments };
}

const SITE_FIELDS: Readonly<Record<string, string>> = { php: 'sitePhp', clientMaxBodySize: 'bodySize' };

/** An environment's field a schema issue points at, and the name of its message. */
function environmentFieldOf(key: string, path: readonly string[]): { field: string; message: string } | null {
  const [sub, part] = path;
  if (sub === 'path' || sub === 'branch') return { field: `environments.${key}.${sub}`, message: sub };
  if (sub === 'servers' || sub === 'workers' || sub === 'cron')
    return { field: `${sub}.${key}`, message: sub };
  if (sub !== 'site') return null;
  const message = SITE_FIELDS[part ?? ''] ?? 'domains';
  return { field: `site.${key}.${message === 'sitePhp' ? 'php' : message}`, message };
}

/** The form field a schema issue's path points at (`recipe.healthCheck.url` is healthUrl), and its message's name. */
function fieldOf(path: readonly PropertyKey[]): { field: string; message: string } | null {
  const [root, key, sub, ...rest] = path.map(String);
  if (root === 'environments' && key !== undefined) return environmentFieldOf(key, [sub ?? '', ...rest]);
  if (root !== 'recipe' || key === undefined) return null;
  if (key === 'migrate') return { field: 'migrateRun', message: 'migrateRun' };
  if (key === 'healthCheck') {
    const field =
      sub === 'expectStatus' ? 'healthStatus' : sub === 'timeoutSeconds' ? 'healthTimeout' : 'healthUrl';
    return { field, message: field };
  }
  return { field: key, message: key };
}

/**
 * The fields the contract refuses, each with the i18n key of its message (`deploy.recipe.invalid.<name>`). An
 * environment's path and branch are `environments.<key>.path`; its Phase 2 settings are `servers.<key>`,
 * `site.<key>.domains`, `site.<key>.php`, `site.<key>.bodySize`, `workers.<key>` and `cron.<key>`. Empty when the form
 * saves as it is.
 */
export function formErrors(form: RecipeForm, base: DeployProjectSection): Record<string, string> {
  const parsed = DeployProjectSectionSchema.safeParse(fromForm(form, base));
  if (parsed.success) return {};
  const errors: Record<string, string> = {};
  for (const issue of parsed.error.issues) {
    const found = fieldOf(issue.path);
    if (found === null || found.field in errors) continue;
    errors[found.field] = `deploy.recipe.invalid.${found.message}`;
  }
  return errors;
}
