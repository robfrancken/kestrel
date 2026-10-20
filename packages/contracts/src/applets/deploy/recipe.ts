import { z } from 'zod';

import { ENVIRONMENT_KEY_PATTERN } from '#contracts/projects';

// Deploy applet design §3.2: the recipe in the project file's `deploy` key. The team commits it; servers and secrets
// stay personal (the Server comes from the environment's shared/server link). Every value the core inserts into a
// server-side script goes through one shell-quoting builder, so these rules keep values sane rather than safe.

/** `releases`: zero downtime, a folder per release and an atomic `current` switch. `script`: steps in place (D1). */
export type DeployStrategy = 'releases' | 'script';

/** How the plan previews migrations: Laravel's pretend mode on the server, or no preview. */
export type DeployMigratePreview = 'laravel' | 'none';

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

/** What one environment replaces in the recipe. */
export interface DeployOverrides {
  build?: string[];
  beforeSwitch?: string[];
  afterSwitch?: string[];
  healthCheck?: DeployHealthCheck | null;
}

/**
 * The recipe (§3.2). `repository` and `migrate` default from the Project's detected facts when absent: the git remote,
 * and Laravel's `migrate --force` with the `laravel` preview. `migrate: null` turns migrations off. Only `steps` and
 * `timeoutMinutes` apply to the `script` strategy. Keys this version doesn't know are kept.
 */
export interface DeployRecipe {
  strategy: DeployStrategy;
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
  [key: string]: unknown;
}

/** One environment's entry. `branch` defaults to the detected default branch, else 'main'. */
export interface DeployEnvironmentSettings {
  path: string; // absolute POSIX path on the server
  branch?: string;
  overrides?: DeployOverrides;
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
export const DEPLOY_SHARED_MAX = 50;
export const DEPLOY_DEFAULT_SHARED: readonly string[] = ['.env', 'storage'];

/** A deploy path: absolute, at least two segments, only `[A-Za-z0-9._-]` in each, and no `.` or `..` segment. */
export const DEPLOY_PATH_PATTERN = /^(?:\/[A-Za-z0-9._-]+){2,}$/;
/** A git branch, tag or full SHA: no leading `-` and no `..` (also checked separately). */
export const DEPLOY_REF_PATTERN = /^[A-Za-z0-9._/][A-Za-z0-9._/-]*$/;
/** A release folder's name: UTC time and a short SHA (§3.3). Prune deletes only folders that match it. */
export const DEPLOY_RELEASE_ID_PATTERN = /^\d{8}-\d{6}-[0-9a-f]{7,40}$/;

const hasDotSegment = (path: string): boolean =>
  path.split('/').some((part) => part === '.' || part === '..');
/** C0 controls and DEL: a recipe line is one line of text, with no NUL, \n or \r to end it early. */
const hasControl = (text: string): boolean =>
  [...text].some((char) => {
    const code = char.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });

export const DeployPathSchema = z
  .string()
  .max(1024)
  .regex(DEPLOY_PATH_PATTERN, 'Must be an absolute path of at least two folders, using A-Z a-z 0-9 . _ -')
  .refine((path) => !hasDotSegment(path), 'May not contain a . or .. segment');

export const DeployRefSchema = z
  .string()
  .min(1)
  .max(255)
  .regex(DEPLOY_REF_PATTERN, 'Must be a git ref: A-Z a-z 0-9 . _ / -, not starting with -')
  .refine((ref) => !ref.includes('..'), 'May not contain ..');

export const DeployReleaseIdSchema = z.string().regex(DEPLOY_RELEASE_ID_PATTERN);

export const DeployCommandSchema = z
  .string()
  .min(1)
  .max(DEPLOY_COMMAND_MAX_LENGTH)
  .refine((line) => !hasControl(line), 'A command line may not contain control characters')
  .refine((line) => line.trim().length > 0, 'A command line may not be blank');

const commands = z.array(DeployCommandSchema).max(DEPLOY_COMMANDS_MAX);

/** Relative to the release: no leading `/`, no `.` or `..` segment, only `[A-Za-z0-9._@+-]` in each segment. */
export const DeploySharedPathSchema = z
  .string()
  .max(256)
  .regex(/^[A-Za-z0-9._@+-]+(?:\/[A-Za-z0-9._@+-]+)*$/, 'Must be a path inside the release')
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

export const DeployStrategySchema = z.enum(['releases', 'script']);
export const DeployMigratePreviewSchema = z.enum(['laravel', 'none']);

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
  })
  .superRefine((recipe, ctx) => {
    if (recipe.strategy === 'script' && recipe.steps.length === 0)
      ctx.addIssue({
        code: 'custom',
        path: ['steps'],
        message: 'The script strategy needs at least one step',
      });
  });

export const DeployEnvironmentSettingsSchema = z.looseObject({
  path: DeployPathSchema,
  branch: DeployRefSchema.optional(),
  overrides: DeployOverridesSchema.optional(),
});

export const DeployProjectSectionSchema = z.looseObject({
  recipe: DeployRecipeSchema,
  environments: z
    .record(z.string().regex(ENVIRONMENT_KEY_PATTERN), DeployEnvironmentSettingsSchema)
    .default(() => ({})),
});
