import { z } from 'zod';

import { isRefName } from '#contracts/git';
import { ENVIRONMENT_KEY_PATTERN } from '#contracts/projects';
import { hasControl } from '#contracts/text';
import { DeploySmokeSchema, type DeploySmoke } from './smoke-checks';

// Deploy applet design §3.2: the recipe in the project file's `deploy` key. The team commits it; servers and secrets
// stay personal (the Server comes from the environment's shared/server link). Every value the core inserts into a
// server-side script goes through one shell-quoting builder, so these rules keep values sane rather than safe.

/** `releases`: zero downtime, a folder per release and an atomic `current` switch. `script`: steps in place (D1). */
export type DeployStrategy = 'releases' | 'script';

/**
 * How the plan previews migrations, on the server in the new release: Laravel's pretend mode, Doctrine Migrations'
 * dry run (a Symfony app, 2.66.0), Prisma's own migration files with the ones not yet applied (2.66.0), Rails'
 * migrations with the SQL they send recorded instead (2.81.0; PostgreSQL and SQLite: the preview refuses the other
 * databases), or no preview.
 */
export type DeployMigratePreview = 'laravel' | 'doctrine' | 'prisma' | 'rails' | 'none';

export interface DeployMigrate {
  run: string; // a command line, run in the release folder before the switch
  preview: DeployMigratePreview;
}

/** Checked on the server with curl against its own web server, never through DNS or a CDN. */
export interface DeployHealthCheck {
  url: string; // http or https, no user or password
  expectStatus: number;
  timeoutSeconds: number;
}

/** Where a release comes from (deploy Phase 2 plan §5.1): a fetch on the server, or an upload from this machine. */
export type DeploySource = 'fetch' | 'upload';

/** What one environment replaces in the recipe. */
export interface DeployOverrides {
  build?: string[];
  beforeSwitch?: string[];
  afterSwitch?: string[];
  healthCheck?: DeployHealthCheck | null;
}

/**
 * The recipe (§3.2). `repository` and `migrate` default from the Project's detected facts when absent: the git remote,
 * and Laravel's `migrate --force` with the `laravel` preview. `migrate: null` turns migrations off. Only `steps`,
 * `timeoutMinutes` and `php` apply to the `script` strategy. Keys this version doesn't know are kept.
 */
export interface DeployRecipe {
  strategy: DeployStrategy;
  source?: DeploySource; // absent: fetch; upload needs the releases strategy
  repository?: string;
  php?: string; // '8.3': a version on the server, linked first on PATH as `php`
  keepReleases: number;
  shared: string[]; // relative to the release, linked from shared/
  build: string[];
  migrate?: DeployMigrate | null;
  beforeSwitch: string[];
  afterSwitch: string[];
  healthCheck: DeployHealthCheck | null;
  timeoutMinutes: number; // per stage, enforced on the server
  steps: string[]; // the script strategy's command lines, run in `path`
  smoke?: DeploySmoke; // deploy Phase 4 plan §3.1.1: read-only checks after a deploy, approved with the recipe
  [key: string]: unknown;
}

/**
 * One of several Servers (deploy Phase 2 plan §3.7), matched by host with a linked Server, ignoring case: ids can't be
 * committed. `migrate` marks the Server that runs migrations; without one, it is the first linked Server by name.
 */
export interface DeployEnvironmentServer {
  host: string;
  migrate?: boolean;
}

/** The nginx site and PHP-FPM pool the Server page renders for the environment (deploy Phase 2 plan §3.4). */
export interface DeploySite {
  domains: string[];
  php?: string; // '8.3'; absent: the recipe's php
  tls: 'letsencrypt' | 'none';
  clientMaxBodySize: string; // nginx's client_max_body_size: '64m'
}

/** A Supervisor program run in `current` as the app's user; `name` is part of its file name. */
export interface DeployWorker {
  name: string;
  command: string;
  processes: number;
}

/** A cron line run in `current` as the app's user; `schedule` is five numeric fields. */
export interface DeployCronJob {
  name: string;
  schedule: string;
  command: string;
}

/**
 * One environment's entry. `branch` defaults to the detected default branch, else 'main'. Phase 2's keys are all
 * optional, and an environment without them reads back as written: `schedule` absent is false.
 */
export interface DeployEnvironmentSettings {
  path: string; // absolute POSIX path on the server
  branch?: string;
  overrides?: DeployOverrides;
  servers?: DeployEnvironmentServer[];
  site?: DeploySite;
  workers?: DeployWorker[];
  schedule?: boolean; // Laravel's scheduler, every minute
  cron?: DeployCronJob[];
  smokeAfterDeploy?: boolean; // deploy Phase 4 plan §3.1.2 (Q1): run the smoke checks after each successful deploy
  [key: string]: unknown;
}

/** The project file's `deploy` key. Keys this version doesn't know are kept. */
export interface DeployProjectSection {
  recipe: DeployRecipe;
  environments: Record<string, DeployEnvironmentSettings>;
  [key: string]: unknown;
}

export const DEPLOY_COMMAND_MAX_LENGTH = 2000;
export const DEPLOY_COMMANDS_MAX = 100;
/** Every command line one environment's recipe can run: build, migrate, before and after switch, and steps. */
export const DEPLOY_RECIPE_COMMANDS_MAX = 4 * DEPLOY_COMMANDS_MAX + 1;
export const DEPLOY_SHARED_MAX = 50;
export const DEPLOY_DEFAULT_SHARED: readonly string[] = ['.env', 'storage'];

/** A deploy path: absolute, at least two segments, only `[A-Za-z0-9._-]` in each, and no `.` or `..` segment. */
export const DEPLOY_PATH_PATTERN = /^(?:\/[A-Za-z0-9._-]+){2,}$/;
/** A release folder's name: UTC time and a short SHA (§3.3). Prune deletes only folders that match it. */
export const DEPLOY_RELEASE_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{7,40}$/;

const hasDotSegment = (path: string): boolean =>
  path.split('/').some((part) => part === '.' || part === '..');

export const DeployPathSchema = z
  .string()
  .max(1024)
  .regex(DEPLOY_PATH_PATTERN, 'Must be an absolute path of at least two folders, using A-Z a-z 0-9 . _ -')
  .refine((path) => !hasDotSegment(path), 'May not contain a . or .. segment');

/** A branch, a tag or a full SHA, by git's check-ref-format rules: never an option, a range or a refspec. */
export const DeployRefSchema = z
  .string()
  .min(1)
  .max(255)
  .refine(isRefName, 'Not a git branch, tag or commit');

export const DeployReleaseIdSchema = z.string().regex(DEPLOY_RELEASE_ID_PATTERN);

export const DeployCommandSchema = z
  .string()
  .min(1)
  .max(DEPLOY_COMMAND_MAX_LENGTH)
  .refine((line) => !hasControl(line), 'A command line may not contain control characters')
  .refine((line) => line.trim().length > 0, 'A command line may not be blank');

const commands = z.array(DeployCommandSchema).max(DEPLOY_COMMANDS_MAX);

/**
 * Relative to the release: no leading `/`, no `.` or `..` segment, only `[A-Za-z0-9._@+-]` in each segment, and no
 * segment that starts with `-`.
 */
export const DeploySharedPathSchema = z
  .string()
  .max(256)
  .regex(
    /^[A-Za-z0-9._@+][A-Za-z0-9._@+-]*(?:\/[A-Za-z0-9._@+][A-Za-z0-9._@+-]*)*$/,
    'Must be a path inside the release',
  )
  .refine((path) => !hasDotSegment(path), 'May not contain a . or .. segment');

/** No user or password in a URL the project file holds: credentials belong on the server. */
function hasUserInfo(url: URL): boolean {
  return url.username !== '' || url.password !== '';
}

function parsedUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

const SCP_LIKE = /^[A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:[A-Za-z0-9._~/-]+$/;
const SERVER_REPOSITORY = /^(?:\/[A-Za-z0-9._-]+)+$/;
const HOSTNAME = /^(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:.]+\])$/;

/**
 * Where the server fetches from: `user@host:path`, an `ssh://` URL, an `https://` URL with no password, or an absolute
 * path on the server. Never a git transport that runs a command (`ext::`), and never a host or user that starts with
 * `-`, which ssh would read as an option.
 */
export function isDeployRepository(value: string): boolean {
  if (value.length > 2048 || hasControl(value) || /\s/.test(value)) return false;
  if (SCP_LIKE.test(value)) return true;
  if (SERVER_REPOSITORY.test(value)) return !hasDotSegment(value);
  const url = parsedUrl(value);
  if (url === null || !HOSTNAME.test(url.hostname) || url.username.startsWith('-')) return false;
  if (url.protocol === 'ssh:') return url.password === '';
  return url.protocol === 'https:' && !hasUserInfo(url);
}

export const DeployRepositorySchema = z
  .string()
  .refine(
    isDeployRepository,
    'Must be user@host:path, ssh://…, https://… without a password, or a path on the server',
  );

// Deploy Phase 2 plan §4.2: the values the Server page writes into server-side files. Each schema refuses what would
// break out of its file format, as the renderer does again, so the Recipe form validates exactly as the renderer.

/** A domain nginx and certbot take: lowercase LDH labels, at least one dot, no wildcard, at most 253 characters. */
export const DEPLOY_DOMAIN_PATTERN =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** A worker's or cron job's name: part of a file and a Supervisor program name. */
export const DEPLOY_PROCESS_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const DEPLOY_SERVERS_MAX = 16;
export const DEPLOY_DOMAINS_MAX = 20;
export const DEPLOY_WORKERS_MAX = 20;
export const DEPLOY_CRON_MAX = 20;
export const DEPLOY_WORKER_PROCESSES_MAX = 32;

export const DeployDomainSchema = z
  .string()
  .regex(DEPLOY_DOMAIN_PATTERN, 'Must be a lowercase domain name such as shop.example.com');

/**
 * Supervisor's configparser reads any whitespace before `;` or `#` as the start of an inline comment, Unicode spaces
 * and U+0085 included (review of #263). The Server page's renderer refuses a worker command with the same rule.
 */
export const SUPERVISOR_COMMENT_PATTERN = /[\s\u0085][;#]/u;

/** Supervisor expands `%(…)s`, and reads whitespace before `;` or `#` as the start of a comment. */
export const DeployWorkerCommandSchema = DeployCommandSchema.refine(
  (line) => !line.includes('%'),
  'A worker command may not contain % (Supervisor expands it)',
).refine(
  (line) => !SUPERVISOR_COMMENT_PATTERN.test(line),
  'A worker command may not contain " ;" or " #" (Supervisor reads a comment)',
);

/** cron reads `%` as a newline. */
export const DeployCronCommandSchema = DeployCommandSchema.refine(
  (line) => !line.includes('%'),
  'A cron command may not contain % (cron reads it as a new line)',
);

/** Each field's range: minute, hour, day of month, month, day of week (0 and 7 are Sunday). */
const CRON_FIELDS: readonly (readonly [number, number])[] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

/** One field: `*`, or a comma list of `n`, `n-m`, `*\/s` and `n-m/s`, every number in range. */
function isCronField(field: string, [min, max]: readonly [number, number]): boolean {
  if (field === '*') return true;
  return field.split(',').every((part) => {
    const match = /^(?:(\*)|(\d{1,2})(?:-(\d{1,2}))?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return false;
    const [, star, from, to, step] = match;
    if (step !== undefined && (Number(step) < 1 || Number(step) > max)) return false;
    if (star !== undefined) return step !== undefined;
    const low = Number(from);
    const high = to === undefined ? low : Number(to);
    if (step !== undefined && to === undefined) return false;
    return low >= min && high <= max && low <= high;
  });
}

export const DeployCronScheduleSchema = z
  .string()
  .max(100)
  .refine((schedule) => {
    const fields = schedule.split(' ');
    return fields.length === 5 && fields.every((field, n) => isCronField(field, CRON_FIELDS[n]!));
  }, 'Must be five cron fields of numbers, such as 0 3 * * 1-5');

const SERVER_HOST = /^(?:[A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:.]+\]|[0-9A-Fa-f]*:[0-9A-Fa-f:.]+)$/;

export const DeployEnvironmentServerSchema = z.strictObject({
  host: z.string().max(253).regex(SERVER_HOST, 'Must be a host name or IP address'),
  migrate: z.boolean().optional(),
});

export const DeploySiteSchema = z.strictObject({
  domains: z
    .array(DeployDomainSchema)
    .min(1)
    .max(DEPLOY_DOMAINS_MAX)
    .refine((domains) => new Set(domains).size === domains.length, 'Each domain once'),
  php: z
    .string()
    .regex(/^\d{1,2}\.\d{1,2}$/, "Must be a PHP version such as '8.3'")
    .optional(),
  tls: z.enum(['letsencrypt', 'none']).default('none'),
  clientMaxBodySize: z
    .string()
    .regex(/^[1-9][0-9]{0,3}[km]$/, "Must be a size such as '64m'")
    .default('64m'),
});

export const DeployWorkerSchema = z.strictObject({
  name: z.string().regex(DEPLOY_PROCESS_NAME_PATTERN, 'Must be lowercase letters, digits and -'),
  command: DeployWorkerCommandSchema,
  processes: z.number().int().min(1).max(DEPLOY_WORKER_PROCESSES_MAX).default(1),
});

export const DeployCronJobSchema = z.strictObject({
  name: z.string().regex(DEPLOY_PROCESS_NAME_PATTERN, 'Must be lowercase letters, digits and -'),
  schedule: DeployCronScheduleSchema,
  command: DeployCronCommandSchema,
});

/** Names must be unique in their list: they name files and programs. */
const uniqueNames = <T extends { name: string }>(items: T[]): boolean =>
  new Set(items.map((item) => item.name)).size === items.length;

export const DeploySourceSchema = z.enum(['fetch', 'upload']);
export const DeployStrategySchema = z.enum(['releases', 'script']);
export const DeployMigratePreviewSchema = z.enum(['laravel', 'doctrine', 'prisma', 'rails', 'none']);

export const DeployMigrateSchema = z.strictObject({
  run: DeployCommandSchema,
  preview: DeployMigratePreviewSchema,
});

export const DeployHealthCheckSchema = z.strictObject({
  url: z
    .string()
    .max(2048)
    .refine((value) => {
      const url = parsedUrl(value);
      return url !== null && (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
    }, 'Must be an http or https URL')
    .refine((value) => {
      const url = parsedUrl(value);
      return url === null || !hasUserInfo(url);
    }, 'May not contain a user or password'),
  expectStatus: z.number().int().min(100).max(599).default(200),
  timeoutSeconds: z.number().int().min(1).max(300).default(30),
});

export const DeployOverridesSchema = z.strictObject({
  build: commands.optional(),
  beforeSwitch: commands.optional(),
  afterSwitch: commands.optional(),
  healthCheck: DeployHealthCheckSchema.nullable().optional(),
});

export const DeployRecipeSchema = z
  .looseObject({
    strategy: DeployStrategySchema.default('releases'),
    source: DeploySourceSchema.optional(),
    repository: DeployRepositorySchema.optional(),
    php: z
      .string()
      .regex(/^\d+\.\d+$/, "Must be a PHP version such as '8.3'")
      .optional(),
    keepReleases: z.number().int().min(2).max(50).default(5),
    shared: z
      .array(DeploySharedPathSchema)
      .max(DEPLOY_SHARED_MAX)
      .default(() => [...DEPLOY_DEFAULT_SHARED]),
    build: commands.default(() => []),
    migrate: DeployMigrateSchema.nullable().optional(),
    beforeSwitch: commands.default(() => []),
    afterSwitch: commands.default(() => []),
    healthCheck: DeployHealthCheckSchema.nullable().default(null),
    timeoutMinutes: z.number().int().min(1).max(240).default(30),
    steps: commands.default(() => []),
    smoke: DeploySmokeSchema.optional(),
  })
  .superRefine((recipe, ctx) => {
    if (recipe.strategy === 'script' && recipe.steps.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['steps'],
        message: 'The script strategy needs at least one step',
      });
    if (recipe.strategy === 'script' && recipe.source === 'upload')
      ctx.addIssue({
        code: 'custom',
        path: ['source'],
        message: 'Uploading a release needs the releases strategy',
      });
  });

export const DeployEnvironmentSettingsSchema = z.looseObject({
  path: DeployPathSchema,
  branch: DeployRefSchema.optional(),
  overrides: DeployOverridesSchema.optional(),
  servers: z
    .array(DeployEnvironmentServerSchema)
    .max(DEPLOY_SERVERS_MAX)
    .refine(
      (servers) => new Set(servers.map((server) => server.host.toLowerCase())).size === servers.length,
      'Each host once',
    )
    .refine((servers) => servers.filter((server) => server.migrate).length <= 1, 'At most one migrate Server')
    .optional(),
  site: DeploySiteSchema.optional(),
  workers: z
    .array(DeployWorkerSchema)
    .max(DEPLOY_WORKERS_MAX)
    .refine(uniqueNames, 'Each name once')
    .optional(),
  schedule: z.boolean().optional(),
  cron: z.array(DeployCronJobSchema).max(DEPLOY_CRON_MAX).refine(uniqueNames, 'Each name once').optional(),
  smokeAfterDeploy: z.boolean().optional(),
});

export const DeployProjectSectionSchema = z.looseObject({
  recipe: DeployRecipeSchema,
  environments: z
    .record(z.string().regex(ENVIRONMENT_KEY_PATTERN), DeployEnvironmentSettingsSchema)
    .default(() => ({})),
});
