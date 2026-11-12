import {
  DeployProjectSectionSchema,
  type DeployCronJob,
  type DeployEnvironmentServer,
  type DeployEnvironmentSettings,
  type DeployHealthCheck,
  type DeployMigratePreview,
  type DeployOverrides,
  type DeployProjectSection,
  type DeployRecipe,
  type DeploySmokeCheck,
  type DeploySource,
  type DeployStrategy,
  type DeployWorker,
  type SmokeScalarOp,
} from '@suite/contracts';

// The Recipe tab's form (deploy applet design §3.2, §4.1 "Recipe") as text fields, and the project file's `deploy` key
// it writes. Saving starts from the section as it was read, so keys this version doesn't know stay as they are. Validation is the contract's own schema; each refused field gets its locale message.
// Phase 2's environment settings (deploy Phase 2 plan §3.4, §3.7) are lines too: a Server's host, `migrate` after the
// one that runs migrations; a worker's name, process count and command; a cron job's name, five fields and command.
// A line the form can't split reaches the schema as it is, so it is refused like any other bad value. The source
// (deploy Phase 2 plan PR 18) is a fetch unless the recipe says `upload`: the form writes `upload` only when chosen.
// The smoke checks (deploy Phase 4 plan §3.1.1, WP 15.22) are a list of checks, each with the schema's fields; none
// leaves the `smoke` key out. Each environment's overrides (WP 15.5) are its own lists and health check: an empty list
// uses the recipe's, and the health check is the recipe's, off, or the environment's own.

/** What an environment does about the recipe's health check: uses it, turns it off, or checks its own URL. */
export type HealthOverride = 'recipe' | 'off' | 'on';

export interface OverridesForm {
  /** Each list one line per entry; empty uses the recipe's. */
  build: string;
  beforeSwitch: string;
  afterSwitch: string;
  health: HealthOverride;
  healthUrl: string;
  healthStatus: string;
  healthTimeout: string;
}

export interface EnvironmentForm {
  path: string;
  overrides: OverridesForm;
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

const DEFAULT_HEALTH = { expectStatus: 200, timeoutSeconds: 30 };

export const blankOverrides = (): OverridesForm => ({
  build: '',
  beforeSwitch: '',
  afterSwitch: '',
  health: 'recipe',
  ...healthFields(null),
});

export const blankEnvironment = (): EnvironmentForm => ({
  path: '',
  overrides: blankOverrides(),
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

/** What a smoke check expects: a SQL check's rows, no rows or a comparison, or a code check's outcome. */
export type SmokeExpectForm = 'rows' | 'noRows' | 'compare' | 'noException' | 'truthy';

export interface SmokeCheckForm {
  id: string;
  name: string;
  kind: 'sql' | 'code';
  /** The SQL or the code. */
  text: string;
  expect: SmokeExpectForm;
  /** A comparison's operator and value as typed: a number, true or false, else text. */
  op: SmokeScalarOp;
  value: string;
}

export const blankSmokeCheck = (): SmokeCheckForm => ({
  id: '',
  name: '',
  kind: 'sql',
  text: '',
  expect: 'rows',
  op: 'eq',
  value: '',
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
  smoke: SmokeCheckForm[];
  environments: Record<string, EnvironmentForm>;
}

const lines = (list: readonly string[]): string => list.join('\n');
const unlines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
/** A number field as typed: blank is no number, so the schema refuses it. */
const numberOf = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

/** A health check's fields as text, the defaults without one. */
type HealthFields = Pick<OverridesForm, 'healthUrl' | 'healthStatus' | 'healthTimeout'>;

function healthFields(health: DeployHealthCheck | null | undefined): HealthFields {
  return {
    healthUrl: health?.url ?? '',
    healthStatus: String(health?.expectStatus ?? DEFAULT_HEALTH.expectStatus),
    healthTimeout: String(health?.timeoutSeconds ?? DEFAULT_HEALTH.timeoutSeconds),
  };
}

/** A health check from its fields as typed. */
const healthOf = (fields: HealthFields): DeployHealthCheck => ({
  url: fields.healthUrl.trim(),
  expectStatus: numberOf(fields.healthStatus),
  timeoutSeconds: numberOf(fields.healthTimeout),
});

/** The command lists an environment can override. */
export const OVERRIDE_LISTS = ['build', 'beforeSwitch', 'afterSwitch'] as const;

function overridesForm(overrides: DeployOverrides | undefined): OverridesForm {
  const health = overrides?.healthCheck;
  return {
    build: lines(overrides?.build ?? []),
    beforeSwitch: lines(overrides?.beforeSwitch ?? []),
    afterSwitch: lines(overrides?.afterSwitch ?? []),
    health: health === undefined ? 'recipe' : health === null ? 'off' : 'on',
    ...healthFields(health),
  };
}

/** The overrides the form sets, leaving out the empty ones; undefined with none. */
function overridesOf(form: OverridesForm): DeployOverrides | undefined {
  const overrides: DeployOverrides = {};
  for (const list of OVERRIDE_LISTS) {
    const entries = unlines(form[list]);
    if (entries.length > 0) overrides[list] = entries;
  }
  if (form.health !== 'recipe') overrides.healthCheck = form.health === 'off' ? null : healthOf(form);
  return Object.keys(overrides).length > 0 ? overrides : undefined;
}

function environmentForm(env: DeployEnvironmentSettings): EnvironmentForm {
  const site = env.site;
  return {
    path: env.path,
    overrides: overridesForm(env.overrides),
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

function smokeCheckForm(check: DeploySmokeCheck): SmokeCheckForm {
  const base = { ...blankSmokeCheck(), id: check.id, name: check.name };
  if (check.kind === 'code') return { ...base, kind: 'code', text: check.code, expect: check.expect };
  const { expect } = check;
  return typeof expect === 'object'
    ? { ...base, text: check.sql, expect: 'compare', op: expect.op, value: String(expect.value) }
    : { ...base, text: check.sql, expect };
}

/** A compared value as typed: a number, true or false, else the text itself. */
function scalarOf(text: string): string | number | boolean {
  const trimmed = text.trim();
  if (trimmed === 'true' || trimmed === 'false') return trimmed === 'true';
  return trimmed !== '' && Number.isFinite(Number(trimmed)) ? Number(trimmed) : text;
}

/** A check as the schema reads it; an expectation that doesn't fit its kind reaches the schema, which refuses it. */
function smokeCheckOf(check: SmokeCheckForm): DeploySmokeCheck {
  const base = { id: check.id.trim(), name: check.name.trim() };
  const text = check.text.trim();
  if (check.kind === 'code')
    return { ...base, kind: 'code', code: text, expect: check.expect as 'noException' };
  const expect =
    check.expect === 'compare'
      ? { op: check.op, value: scalarOf(check.value) }
      : (check.expect as 'rows' | 'noRows');
  return { ...base, kind: 'sql', sql: text, expect };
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
    healthOn: recipe.healthCheck !== null,
    ...healthFields(recipe.healthCheck),
    timeoutMinutes: String(recipe.timeoutMinutes),
    smoke: (recipe.smoke?.checks ?? []).map(smokeCheckForm),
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
  const health: DeployHealthCheck | null = form.healthOn ? healthOf(form) : null;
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
  optional(recipe, 'smoke', form.smoke.length > 0 ? { checks: form.smoke.map(smokeCheckOf) } : undefined);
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
    optional(next, 'overrides', overridesOf(env.overrides));
    applyPhase2(next, env);
    environments[key] = next;
  }
  return { ...base, recipe, environments };
}

const SITE_FIELDS: Readonly<Record<string, string>> = { php: 'sitePhp', clientMaxBodySize: 'bodySize' };

/** The form field of a health check's part (`url` is healthUrl), which names its message too. */
const healthField = (part: string | undefined): string =>
  part === 'expectStatus' ? 'healthStatus' : part === 'timeoutSeconds' ? 'healthTimeout' : 'healthUrl';

/** An environment's field a schema issue points at, and the name of its message. */
function environmentFieldOf(key: string, path: readonly string[]): { field: string; message: string } | null {
  const [sub, part, detail] = path;
  if (sub === 'path' || sub === 'branch') return { field: `environments.${key}.${sub}`, message: sub };
  if (sub === 'overrides' && part !== undefined) {
    const message = part === 'healthCheck' ? healthField(detail) : part;
    return { field: `overrides.${key}.${message}`, message };
  }
  if (sub === 'servers' || sub === 'workers' || sub === 'cron')
    return { field: `${sub}.${key}`, message: sub };
  if (sub !== 'site') return null;
  const message = SITE_FIELDS[part ?? ''] ?? 'domains';
  return { field: `site.${key}.${message === 'sitePhp' ? 'php' : message}`, message };
}

const SMOKE_FIELDS: Readonly<Record<string, string>> = {
  id: 'id',
  name: 'name',
  sql: 'text',
  code: 'text',
  expect: 'value',
};

/** A smoke check's field (`smoke.<index>.<field>`) a schema issue points at; the list itself (ids repeated) is `smoke`. */
function smokeFieldOf(path: readonly string[]): { field: string; message: string } {
  const [, index, part] = path;
  const field = SMOKE_FIELDS[part ?? ''];
  if (index === undefined || field === undefined) return { field: 'smoke', message: 'smoke' };
  return {
    field: `smoke.${index}.${field}`,
    message: `smoke${field.charAt(0).toUpperCase()}${field.slice(1)}`,
  };
}

/** The form field a schema issue's path points at (`recipe.healthCheck.url` is healthUrl), and its message's name. */
function fieldOf(path: readonly PropertyKey[]): { field: string; message: string } | null {
  const [root, key, sub, ...rest] = path.map(String);
  if (root === 'environments' && key !== undefined) return environmentFieldOf(key, [sub ?? '', ...rest]);
  if (root !== 'recipe' || key === undefined) return null;
  if (key === 'smoke') return smokeFieldOf([sub ?? '', ...rest]);
  if (key === 'migrate') return { field: 'migrateRun', message: 'migrateRun' };
  if (key === 'healthCheck') {
    const field = healthField(sub);
    return { field, message: field };
  }
  return { field: key, message: key };
}

/**
 * The fields the contract refuses, each with the i18n key of its message (`deploy.recipe.invalid.<name>`). An
 * environment's path and branch are `environments.<key>.path`; its overrides are `overrides.<key>.<list>` and
 * `overrides.<key>.healthUrl` (`healthStatus`, `healthTimeout`); its Phase 2 settings are `servers.<key>`,
 * `site.<key>.domains`, `site.<key>.php`, `site.<key>.bodySize`, `workers.<key>` and `cron.<key>`; a smoke check's are
 * `smoke.<index>.id`, `.name`, `.text` and `.value`, and the list's own (ids repeated) is `smoke`. Empty when the form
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
