import { z } from 'zod';

import { EnvironmentKeySchema } from '#contracts/projects';
import { SiteImageSchema, type SiteImage } from './images';
import { SiteShareSchema, type SiteShare } from './shares';

// Local sites design §4.2: a site, its processes, the runtimes that serve it, and what detection found. Phase 1 fills
// `origin: 'detected'` processes only; `branch` (§9.3) and `managers` (§10.3) arrive with Phase 2, and so do processes
// from the project file's recipe (`project`) and the user's own (`personal`, §10.1).

export const SITE_KINDS = ['laravel', 'php', 'node', 'unknown'] as const;
export type SiteKind = (typeof SITE_KINDS)[number];

/** web, vite, queue, schedule, dev, … */
export const PROCESS_KEY_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;
export type ProcessKey = string;

export const PROCESS_STATES = [
  'stopped',
  'starting',
  'running',
  'stopping',
  'restarting',
  'crashed',
] as const;
export type ProcessState = (typeof PROCESS_STATES)[number];

/** A site's state: its enabled processes' common state, or `partial` when some run and others don't. */
export type SiteState = ProcessState | 'partial';

export const SITE_PROBLEMS = [
  'folderMissing',
  'phpNotFound',
  'phpMismatch',
  'phpWrapper',
  'nodeNotFound',
  'pmNotFound',
  'vendorMissing',
  'nodeModulesMissing',
  'envMissing',
  'portInUse',
  'notReady',
  'crashLoop',
  'unsafeArgument',
  'notLocalEnvironment',
  // The health ladder (§10.4, 2.28.0)
  'appKeyMissing',
  'wslPath',
  'routerPortInUse',
  'localhostNotResolved',
  'migrationsPending',
  'notRunning',
  // Phase 3 (2.32.0)
  'proxiesNotTrusted', // the trustProxies rung: Laravel doesn't trust the router or a share's proxy
  'serviceNotInstalled', // a native service's runtime isn't installed yet
] as const;
export type SiteProblem = (typeof SITE_PROBLEMS)[number];

/** A script that runs the runtime in a container or VM: listed, never used to serve (§6.1, D11). */
export const RUNTIME_WRAPPERS = ['lerd', 'sail', 'container'] as const;
export type RuntimeWrapper = (typeof RUNTIME_WRAPPERS)[number];

export const PHP_SOURCES = [
  'path',
  'herd',
  'homebrew',
  'macports',
  'scoop',
  'laragon',
  'xampp',
  'system',
  'picked',
  'managed',
] as const;
export type PhpSource = (typeof PHP_SOURCES)[number];

// beyond spec §4.2: Node's source and wrapper are enums too (the spec left them strings), so the UI can label them.
export const NODE_SOURCES = [
  'path',
  'mise',
  'nvm',
  'fnm',
  'volta',
  'homebrew',
  'scoop',
  'programFiles',
  'system',
  'managed',
] as const;
export type NodeSource = (typeof NODE_SOURCES)[number];

export interface PhpRuntime {
  binary: string; // absolute path
  version: string; // PHP_VERSION
  source: PhpSource;
  wrapper: RuntimeWrapper | null;
  usable: boolean;
}

export interface NodeRuntime {
  binary: string;
  version: string; // without the leading v
  source: NodeSource;
  wrapper: RuntimeWrapper | null;
  usable: boolean;
}

export const PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun'] as const;
export type PackageManager = (typeof PACKAGE_MANAGERS)[number];

export interface SiteProcess {
  key: ProcessKey;
  argv: string[]; // as it will run, placeholders filled except {port}
  enabled: boolean; // starts with the site
  preferredPort: number | null; // null: the process takes no port
  origin: 'detected' | 'project' | 'personal'; // the top layer: detection, the project file's recipe, the user's own
  readiness: 'port' | 'spawned';
}

export interface SiteProcessRuntime {
  state: ProcessState;
  pid: number | null;
  port: number | null;
  since: string | null; // ISO time of the last state change
  restarts: number;
  exitCode: number | null;
  problem: SiteProblem | null;
  logPath: string; // under <dataDir>; for Reveal
}

export interface SiteRuntime {
  state: SiteState;
  processes: Record<ProcessKey, SiteProcessRuntime>;
  // Phase 3 (2.32.0): stopped by idle-suspend; the next request through the router starts it. Absent means false.
  suspended?: boolean;
}

// beyond spec §9.3: the last run on a branch site, so after a reload `review` can tell "failed at migrate" from
// "stopped". A run that fails keeps its site, so its plan for remove can clean up.
export const BRANCH_RUN_STATES = ['running', 'done', 'failed', 'cancelled'] as const;
export type BranchRunState = (typeof BRANCH_RUN_STATES)[number];

export interface SiteBranchRun {
  runId: string;
  step: string; // the step running now, or the last one: a BranchStep, or setup.<n> / build.<n>
  state: BranchRunState;
}

/** A branch site's checkout (§9.3, Phase 2): null for a main site. */
export interface SiteBranch {
  name: string;
  slug: string;
  ref: string;
  head: { sha: string; subject: string; fetchedAt: string | null };
  mainSiteId: string;
  worktreePath: string;
  database: {
    engine: string;
    name: string;
    connectionId: string | null;
    file: string | null;
    createdBy: 'sites';
  } | null;
  run: SiteBranchRun | null;
  // Phase 3 (2.32.0): 'user' for a worktree made elsewhere and adopted, which {brand} never deletes. Absent means
  // 'sites'.
  worktreeOwner?: 'sites' | 'user';
}

/**
 * The site view's tabs (local sites design §11.1), which a `sites.openSite` link may name (2.51.0). `snapshots` shows
 * for branch sites only; a site without the tab shows its Overview.
 */
export const SITE_VIEW_TABS = [
  'overview',
  'logs',
  'requests',
  'settings',
  'recipe',
  'services',
  'snapshots',
] as const;
export type SiteViewTab = (typeof SITE_VIEW_TABS)[number];

export interface Site {
  id: string;
  name: string;
  slug: string; // used in host names (Phase 2)
  rootPath: string; // absolute; unique among main sites
  projectId: string | null;
  environmentKey: string | null;
  kind: SiteKind;
  docroot: string | null;
  php: { setting: string; runtime: PhpRuntime | null; problem: SiteProblem | null }; // setting '' = automatic
  node: { runtime: NodeRuntime | null; problem: SiteProblem | null } | null;
  processes: SiteProcess[];
  branch: SiteBranch | null;
  // The web process's URL: http://<slug>.localhost:<router port> while the router listens (§7.2), else directUrl.
  url: string | null;
  directUrl: string | null; // always http://127.0.0.1:<port>, one click away when *.localhost doesn't resolve
  missing: boolean;
  runtime: SiteRuntime;
  recipe: SiteRecipeSummary;
  share: SiteShare | null; // Phase 3 (2.32.0): the site's share while it lasts
  image: SiteImage | null; // 2.73.0: an image site's image (images.ts); null for any other site
}

/** The recipe at a glance (§10.1): whether the file's section parses, and whether the next start must ask first. */
export interface SiteRecipeSummary {
  state: 'ok' | 'absent' | 'invalid' | 'noProject';
  approval: 'notNeeded' | 'needed' | 'approved';
}

export const SITE_MANAGER_TOOLS = ['herd', 'valet', 'lerd', 'ddev', 'sail'] as const;

export interface SiteDetection {
  kind: SiteKind;
  docroot: string | null;
  laravel: boolean;
  phpConstraint: string | null;
  nodeConstraint: string | null;
  packageManager: PackageManager | null;
  devScript: string | null;
  vite: boolean;
  vendor: boolean;
  nodeModules: boolean;
  env: 'present' | 'exampleOnly' | 'missing';
  // From .env: never a username or password (§4.9).
  database: { driver: string; host: string | null; port: number | null; loopback: boolean } | null;
  processes: SiteProcess[];
  managers: { tool: (typeof SITE_MANAGER_TOOLS)[number]; url: string | null }[]; // Phase 2 fills it
}

// beyond spec §4.2: SITES-6's checks need a shape, and the spec's Site has none. One row per check, in this order, the
// health ladder's (§10.4, 2.28.0): the UI shows the first row that isn't ok or skipped with its one action. `port`
// repeats per port-taking process; `migrations` runs only when sites.checks is asked for it (it boots the app).
export const SITE_CHECK_IDS = [
  'folder',
  'windowsPath',
  'php',
  'node',
  'vendor',
  'nodeModules',
  'env',
  'appKey',
  'appUrl',
  'trustProxies', // Phase 3 (2.32.0): Laravel only, while the URL is https or a share is on
  'port',
  'router',
  'localhostNames',
  'database',
  'migrations',
  'processes',
] as const;
export type SiteCheckId = (typeof SITE_CHECK_IDS)[number];

/**
 * What sites.fixCheck can do for a rung: {brand}-built commands, or a new `.env` from `.env.example`. Phase 3 (2.32.0):
 * installPhp and installNode start a managed install (the rung's values name it, and fixCheck answers its installId);
 * prepareEnv copies `.env.example` and runs `key:generate` only on the `.env` it just created.
 */
export const SITE_CHECK_ACTIONS = [
  'composerInstall',
  'packagesInstall',
  'copyEnvExample',
  'installPhp',
  'installNode',
  'prepareEnv',
] as const;
export type SiteCheckAction = (typeof SITE_CHECK_ACTIONS)[number];

export interface SiteCheck {
  id: SiteCheckId;
  process: ProcessKey | null; // the port check's process; null for the others
  state: 'ok' | 'warning' | 'problem' | 'skipped';
  problem: SiteProblem | null;
  // What the UI interpolates into the check's text: { version, constraint }, { appUrl, url }, { host, port }, …
  values: Record<string, string | number>;
  action: SiteCheckAction | null;
}

/**
 * The Laravel log's process key (§10.4): storage/logs/laravel.log, or the daily channel's newest file, beside the
 * processes. sites.logs.read, follow and unfollow take it on a Laravel site; clear refuses it (readOnlyLog).
 */
export const APP_LOG = 'app';

/** The fix tasks' process keys start with this (§10.4): task-vendor, task-packages. */
export const TASK_PROCESS_PREFIX = 'task-';

/** Keys no recipe or personal process may take: the Laravel log's and the fix tasks'. Detection never uses them. */
export const isReservedProcessKey = (key: string): boolean =>
  key === APP_LOG || key.startsWith(TASK_PROCESS_PREFIX);

// Error reasons (§4.2 "Errors"): no new error codes, a `data.reason` on the existing ones.
export const SITES_REASONS = [
  'notChosen', // INVALID_INPUT: a path the user never picked in a folder dialog
  'notLocalEnvironment', // INVALID_INPUT: the environment isn't tagged local, development or testing
  'unsafeArgument', // INVALID_INPUT
  'branchName', // INVALID_INPUT
  'phpNotFound', // TOOL_NOT_FOUND
  'nodeNotFound',
  'pmNotFound',
  'gitNotFound',
  'containerRuntimeNotFound',
  'portInUse', // IO_ERROR
  'spawnFailed',
  'folderMissing',
  // 2.28.0
  'noProject', // INVALID_INPUT: sites.recipe.save on a site without a Project
  'noProjectFile', // INVALID_INPUT: the Project has no project file yet (projects.writeFile first)
  'readOnlyLog', // INVALID_INPUT: sites.logs.clear on the Laravel log
  'noComposeFile', // INVALID_INPUT: sites.services.start with no compose file
  'unknownService', // INVALID_INPUT: a service the compose file doesn't have
  'lanPorts', // INVALID_INPUT: ports would be reachable from other computers, and allowLan wasn't set
  'containerRuntimeDown', // IO_ERROR: docker or podman is installed, but its engine doesn't answer
  // 2.32.0
  'notAvailableHere', // INVALID_INPUT: the manifest has no build of that runtime for this OS and CPU
  'runtimeInUse', // INVALID_INPUT: a running site process or native service uses that runtime
  'notSharable', // INVALID_INPUT: the site has no running web process to share
  'notCreatedHere', // INVALID_INPUT: an adopted worktree's database {brand} didn't create
  'serviceNotInstalled', // INVALID_INPUT: a native service whose runtime isn't installed yet
  // 2.37.0
  'targetExists', // INVALID_INPUT: a branch's copy of the main database would replace a database that exists
  // 2.73.0: image sites (images.ts)
  'imagePullFailed', // TOOL_FAILED: the container runtime couldn't pull the image by its digest
  'imageUnhealthy', // TOOL_FAILED: the container didn't answer on its port, or its health path, in time
  // 2.76.0: a native service's entities (native.ts, B8)
  'serviceNotRunning', // INVALID_INPUT: its entities are read and changed through the running instance
  'entityExists', // INVALID_INPUT: a bucket with that name exists
  'entityNotFound', // NOT_FOUND: no bucket with that name
  'serviceRefused', // IO_ERROR: the instance answered with an error; the message names its code
] as const;
export type SitesReason = (typeof SITES_REASONS)[number];

export const MAX_ARGV_TOKENS = 64;
export const MAX_ARGV_TOKEN_LENGTH = 4096;
export const MAX_SITE_PROCESSES = 32;
export const MAX_SITES = 1000;
export const MAX_RUNTIMES = 64;

const NUL = /\0/;
const ISO = z.string().min(1).max(64);
const port = z.number().int().min(1).max(65_535);
const path = z.string().min(1).max(4096);
const label = z.string().max(200);

export const SiteKindSchema = z.enum(SITE_KINDS);
export const ProcessKeySchema = z.string().regex(PROCESS_KEY_PATTERN);
export const ProcessStateSchema = z.enum(PROCESS_STATES);
export const SiteStateSchema = z.union([ProcessStateSchema, z.literal('partial')]);
export const SiteProblemSchema = z.enum(SITE_PROBLEMS);
export const RuntimeWrapperSchema = z.enum(RUNTIME_WRAPPERS);
export const PackageManagerSchema = z.enum(PACKAGE_MANAGERS);
export const SitesReasonSchema = z.enum(SITES_REASONS);
export const SitesReasonDataSchema = z.object({ reason: SitesReasonSchema });

/** A lowercase DNS label: letters, digits and inner hyphens, at most 40 characters. */
// beyond spec §4.2: no leading or trailing hyphen, so the slug is always a valid host-name label (Phase 2).
export const SiteSlugSchema = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/);

/** Argv as the core runs it: never a shell string, at most 64 tokens of 4,096 characters, no NUL bytes (§4.3). */
export const SiteArgvSchema = z
  .array(
    z
      .string()
      .max(MAX_ARGV_TOKEN_LENGTH)
      .refine((token) => !NUL.test(token), 'No NUL bytes'),
  )
  .min(1)
  .max(MAX_ARGV_TOKENS);

export const PhpRuntimeSchema = z.object({
  binary: path,
  version: label,
  source: z.enum(PHP_SOURCES),
  wrapper: RuntimeWrapperSchema.nullable(),
  usable: z.boolean(),
});

export const NodeRuntimeSchema = z.object({
  binary: path,
  version: label,
  source: z.enum(NODE_SOURCES),
  wrapper: RuntimeWrapperSchema.nullable(),
  usable: z.boolean(),
});

export const SiteProcessSchema = z.object({
  key: ProcessKeySchema,
  argv: SiteArgvSchema,
  enabled: z.boolean(),
  preferredPort: port.nullable(),
  origin: z.enum(['detected', 'project', 'personal']),
  readiness: z.enum(['port', 'spawned']),
});

export const SiteProcessRuntimeSchema = z.object({
  state: ProcessStateSchema,
  pid: z.number().int().positive().nullable(),
  port: port.nullable(),
  since: ISO.nullable(),
  restarts: z.number().int().nonnegative(),
  exitCode: z.number().int().nullable(),
  problem: SiteProblemSchema.nullable(),
  logPath: path,
});

/** A record keyed by process, at most MAX_SITE_PROCESSES entries. */
export const perProcess = <S extends z.ZodType>(value: S) =>
  z.record(ProcessKeySchema, value).refine((record) => Object.keys(record).length <= MAX_SITE_PROCESSES, {
    message: `At most ${MAX_SITE_PROCESSES} processes`,
  });

export const SiteRuntimeSchema = z.object({
  state: SiteStateSchema,
  processes: perProcess(SiteProcessRuntimeSchema),
  suspended: z.boolean().optional(),
});

/** `fetch`, `migrate`, … or `setup.<n>` / `build.<n>` (local sites design §9.1). */
export const BranchStepIdSchema = z.string().regex(/^[a-z][A-Za-z]{0,31}(?:\.[1-9][0-9]{0,2})?$/);

export const SiteBranchRunSchema = z.object({
  runId: z.string(),
  step: BranchStepIdSchema,
  state: z.enum(BRANCH_RUN_STATES),
});

export const SiteBranchSchema = z.object({
  name: z.string().min(1).max(256),
  slug: SiteSlugSchema,
  ref: z.string().min(1).max(256),
  head: z.object({
    sha: z.string().regex(/^[0-9a-f]{40,64}$/),
    subject: z.string().max(1000),
    fetchedAt: ISO.nullable(),
  }),
  mainSiteId: z.string(),
  worktreePath: path,
  database: z
    .object({
      engine: z.string(),
      name: z.string().min(1).max(128),
      connectionId: z.string().nullable(),
      file: path.nullable(),
      createdBy: z.literal('sites'),
    })
    .nullable(),
  run: SiteBranchRunSchema.nullable(),
  worktreeOwner: z.enum(['sites', 'user']).optional(),
});

export const SiteSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(200),
  slug: SiteSlugSchema,
  rootPath: path,
  projectId: z.string().nullable(),
  environmentKey: EnvironmentKeySchema.nullable(),
  kind: SiteKindSchema,
  docroot: path.nullable(),
  php: z.object({
    setting: z.string().max(4096),
    runtime: PhpRuntimeSchema.nullable(),
    problem: SiteProblemSchema.nullable(),
  }),
  node: z.object({ runtime: NodeRuntimeSchema.nullable(), problem: SiteProblemSchema.nullable() }).nullable(),
  processes: z.array(SiteProcessSchema).max(MAX_SITE_PROCESSES),
  branch: SiteBranchSchema.nullable(),
  url: z.string().max(2048).nullable(),
  directUrl: z.string().max(2048).nullable(),
  missing: z.boolean(),
  runtime: SiteRuntimeSchema,
  recipe: z.object({
    state: z.enum(['ok', 'absent', 'invalid', 'noProject']),
    approval: z.enum(['notNeeded', 'needed', 'approved']),
  }),
  share: SiteShareSchema.nullable().default(null),
  image: SiteImageSchema.nullable().default(null),
});

export const SiteDetectionSchema = z.object({
  kind: SiteKindSchema,
  docroot: path.nullable(),
  laravel: z.boolean(),
  phpConstraint: label.nullable(),
  nodeConstraint: label.nullable(),
  packageManager: PackageManagerSchema.nullable(),
  devScript: z.string().max(4096).nullable(),
  vite: z.boolean(),
  vendor: z.boolean(),
  nodeModules: z.boolean(),
  env: z.enum(['present', 'exampleOnly', 'missing']),
  database: z
    .object({
      driver: label,
      host: z.string().max(255).nullable(),
      port: port.nullable(),
      loopback: z.boolean(),
    })
    .nullable(),
  processes: z.array(SiteProcessSchema).max(MAX_SITE_PROCESSES),
  managers: z
    .array(z.object({ tool: z.enum(SITE_MANAGER_TOOLS), url: z.string().max(2048).nullable() }))
    .max(16),
});

export const SiteCheckSchema = z.object({
  id: z.enum(SITE_CHECK_IDS),
  process: ProcessKeySchema.nullable(),
  state: z.enum(['ok', 'warning', 'problem', 'skipped']),
  problem: SiteProblemSchema.nullable(),
  values: z
    .record(z.string().max(64), z.union([z.string().max(4096), z.number()]))
    .refine((values) => Object.keys(values).length <= 16, { message: 'At most 16 values' }),
  action: z.enum(SITE_CHECK_ACTIONS).nullable(),
});
