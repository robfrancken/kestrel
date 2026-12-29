import { z } from 'zod';

import { EnvironmentTagSchema, type EnvironmentTag } from './connections';
import { SafetyFloorSchema, type SafetyFloor } from './protection';

// Suite integration design §3.1–§3.4 and §4.1: Projects, their environments and links, and the committed project
// file. The file's folder name comes from @suite/brand at runtime, so it isn't named here.

/** An environment's key: lowercase letters, digits and hyphens, starting with a letter. */
export const ENVIRONMENT_KEY_PATTERN = /^[a-z][a-z0-9-]*$/;

export const EnvironmentKeySchema = z.string().regex(ENVIRONMENT_KEY_PATTERN);

export interface ProjectEnvironment {
  key: string; // unique within the Project
  name: string;
  tag: EnvironmentTag;
}

/** Facts detected from the Project's folder. Read-only; detection runs no project code. */
export interface ProjectFacts {
  laravel: boolean;
  phpConstraint: string | null; // composer.json require.php
  nodeEngines: string | null; // package.json engines.node
  gitRemote: string | null;
  defaultBranch: string | null;
  // From .env; never the password. Only ever offered as a suggestion.
  envDatabase: {
    driver: string;
    host: string | null;
    port: number | null;
    database: string | null;
    username: string | null;
  } | null;
  /**
   * The folder holds a PHP app as {applet.sites} detects one: a Laravel app, or plain PHP (PHP files at its root, a
   * composer.json, or an index.php in public/ or web/). 2.83.0 (hunt 7, call 9); a core before it leaves it out.
   */
  php?: boolean;
}

export type ProjectFileState = 'absent' | 'ok' | 'invalid';

/**
 * What `projects.detect` returns: the folder's facts, and whether it already has a project file, so the open-folder
 * dialog knows before creating a Project whether the environments come from that file (2.52.0, UI clarity follow-up
 * from #568). Optional: a core before 2.52.0 leaves it out.
 */
export interface ProjectDetection extends ProjectFacts {
  fileState?: ProjectFileState;
}

export interface Project {
  id: string;
  name: string;
  rootPath: string; // absolute; unique across Projects
  color: string | null; // '#RRGGBB'
  environments: ProjectEnvironment[]; // from the file when fileState is 'ok', else local
  detected: ProjectFacts;
  missing: boolean; // rootPath doesn't exist
  fileState: ProjectFileState;
  fileError: { message: string; line: number | null } | null; // set when fileState is 'invalid'
  // beyond spec §9 (suite principles §5.2): the valid project file's `name`, if it has one; deep links match it.
  fileName?: string | null;
}

/** `projects.update`'s patch: absent fields are left as they are. */
export interface ProjectPatch {
  name?: string;
  color?: string | null;
  rootPath?: string;
  environments?: ProjectEnvironment[];
}

/**
 * The project file's core-owned `safety` key (suite principles §4.3): environment key → that environment's team
 * floor. Keys not in `environments` are ignored.
 */
export type ProjectSafety = Record<string, SafetyFloor>;

/**
 * The committed project file. The core owns `version`, `name`, `environments` and `safety`; every other top-level key
 * belongs to the applet with that id, and keys the core doesn't know are kept.
 */
export interface ProjectFile {
  version: 1;
  name?: string;
  environments: ProjectEnvironment[];
  safety?: ProjectSafety;
  [applet: string]: unknown;
}

/** Keys the project file may not contain at any depth (compared case-insensitively): personal or secret data. */
export const FORBIDDEN_FILE_KEYS: readonly string[] = [
  'password',
  'secret',
  'token',
  'passphrase',
  'privateKey',
  'user',
  'username',
  'connectionId',
  'serverId',
];

/**
 * Secret-looking key names that free-form data (timeline `data`) may not hold. `isSecretKeyName` matches them as a
 * suffix, ignoring case, separators and a plural s: accessToken, client_secret, DB_PASSWORD, X-Api-Key, cookies,
 * password_digest.
 * Notification text is never free-form.
 */
export const SECRET_KEY_NAMES: readonly string[] = [
  'password',
  'passwd',
  'passphrase',
  'secret',
  'token',
  'privateKey',
  'apiKey',
  'authorization',
  'cookie',
  'credential',
  'appKey',
  'secretKey',
  'secretAccessKey',
  'passwordDigest', // a password's stored hash (Rails' has_secure_password), as the review of #433 asked
  'passwordHash',
];

/**
 * Short secret names that `isSecretKeyName` matches only as the key's last word, where words split at separators and
 * camelCase humps: DB_PASS, dbPass and SENTRY_DSN match, BYPASS and DB_PASS_FILE don't.
 */
export const SECRET_KEY_WORDS: readonly string[] = ['pass', 'dsn'];

export interface ProjectLinkRef {
  projectId: string;
  environmentKey: string;
  applet: string; // 'shared' for Servers, else an applet id
  kind: string; // e.g. 'server', 'connection', 'scratchpad', 'site'
  targetId: string;
}

/** A link resolved to a summary of its target (`projects.resolve`). */
export interface ResolvedLink {
  applet: string;
  kind: string;
  targetId: string;
  name: string;
  environment: EnvironmentTag | null; // the target's own tag, when it has one
}

export interface ResolvedEnvironment {
  project: Project;
  environment: ProjectEnvironment;
  links: ResolvedLink[];
}

/** A window's active Project and environment (WorkspaceState.activeProject). */
export interface ActiveProject {
  projectId: string;
  environmentKey: string;
}

const colorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .nullable();

export const ProjectEnvironmentSchema = z.object({
  key: EnvironmentKeySchema,
  name: z.string().min(1),
  tag: EnvironmentTagSchema,
});

const environmentsSchema = z.array(ProjectEnvironmentSchema).superRefine((environments, ctx) => {
  const seen = new Set<string>();
  environments.forEach((environment, index) => {
    if (seen.has(environment.key))
      ctx.addIssue({
        code: 'custom',
        message: `Duplicate environment key "${environment.key}"`,
        path: [index, 'key'],
      });
    seen.add(environment.key);
  });
});

export const ProjectFactsSchema = z.object({
  laravel: z.boolean(),
  phpConstraint: z.string().nullable(),
  nodeEngines: z.string().nullable(),
  gitRemote: z.string().nullable(),
  defaultBranch: z.string().nullable(),
  envDatabase: z
    .object({
      driver: z.string(),
      host: z.string().nullable(),
      port: z.number().int().nullable(),
      database: z.string().nullable(),
      username: z.string().nullable(),
    })
    .nullable(),
  php: z.boolean().optional(),
});

export const ProjectFileStateSchema = z.enum(['absent', 'ok', 'invalid']);

export const ProjectDetectionSchema = ProjectFactsSchema.extend({
  fileState: ProjectFileStateSchema.optional(),
});

export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  rootPath: z.string(),
  color: colorSchema,
  environments: z.array(ProjectEnvironmentSchema),
  detected: ProjectFactsSchema,
  missing: z.boolean(),
  fileState: ProjectFileStateSchema,
  fileError: z.object({ message: z.string(), line: z.number().int().nullable() }).nullable(),
  fileName: z.string().nullable().optional(),
});

export const ProjectPatchSchema = z.object({
  name: z.string().min(1).optional(),
  color: colorSchema.optional(),
  rootPath: z.string().optional(),
  environments: environmentsSchema.optional(),
});

type KeyPath = (string | number)[];

/**
 * The path of every key in a JSON value that `matches`, at any depth. A matching key's children aren't searched. A key
 * at an `exempt` path is never reported, but its children are searched.
 */
function keyPathsWhere(
  value: unknown,
  matches: (key: string) => boolean,
  exempt: (path: readonly (string | number)[]) => boolean = () => false,
): KeyPath[] {
  const walk = (node: unknown, path: KeyPath): KeyPath[] => {
    if (Array.isArray(node)) return node.flatMap((item, index) => walk(item, [...path, index]));
    if (typeof node !== 'object' || node === null) return [];
    return Object.entries(node).flatMap(([key, child]) => {
      const at = [...path, key];
      return matches(key) && !exempt(at) ? [at] : walk(child, at);
    });
  };
  return walk(value, []);
}

/**
 * The path of every key in a JSON value whose name is in `names` (case-insensitively), at any depth, except at the
 * `exempt` paths.
 */
export function keyPathsNamed(
  value: unknown,
  names: readonly string[],
  exempt?: (path: readonly (string | number)[]) => boolean,
): KeyPath[] {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  return keyPathsWhere(value, (key) => wanted.has(key.toLowerCase()), exempt);
}

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[\s_.-]/g, '');
const SECRET_SUFFIXES = SECRET_KEY_NAMES.map(normalizeKey);
const lastWord = (key: string): string =>
  (key.split(/[\s_.-]|(?<=[a-z0-9])(?=[A-Z])/).at(-1) ?? '').toLowerCase();

/** True when a key looks like it holds a secret (SECRET_KEY_NAMES as a suffix, SECRET_KEY_WORDS as its last word). */
export function isSecretKeyName(key: string): boolean {
  const normalized = normalizeKey(key).replace(/s$/, '');
  return (
    SECRET_SUFFIXES.some((suffix) => normalized.endsWith(suffix)) || SECRET_KEY_WORDS.includes(lastWord(key))
  );
}

/** The path of every secret-looking key in a JSON value, at any depth. */
export function secretKeyPaths(value: unknown): (string | number)[][] {
  return keyPathsWhere(value, isSecretKeyName);
}

/** Suite principles §4.3: environment key → team floor. */
export const ProjectSafetySchema = z.record(EnvironmentKeySchema, SafetyFloorSchema);

/**
 * Capture and snapshot design §13.1 (review of #352): `database.masking` names tables and columns as keys
 * (`tables.<table>`, `tables.<table>.<column>`, `columns.<column>`), and their values are only masking functions, so a
 * `user` table or a `username` column is no personal data. Anything nested under one is checked as usual.
 */
function isMaskingRuleName(path: readonly (string | number)[]): boolean {
  const [applet, section, kind] = path;
  if (applet !== 'database' || section !== 'masking') return false;
  return (
    (kind === 'tables' && (path.length === 4 || path.length === 5)) ||
    (kind === 'columns' && path.length === 4)
  );
}

/**
 * The project file's rule, for the whole file or an applet's section of it (`at`, its key path in the file): no
 * FORBIDDEN_FILE_KEYS at any depth, except where a masking rule names a table or a column.
 */
export function refuseForbiddenFileKeys(
  value: unknown,
  ctx: z.RefinementCtx,
  at: readonly string[] = [],
): void {
  for (const path of keyPathsNamed(value, FORBIDDEN_FILE_KEYS, (rest) => isMaskingRuleName([...at, ...rest])))
    ctx.addIssue({
      code: 'custom',
      message: `The project file may not contain "${path.join('.')}": keep personal and secret data out of it`,
      path,
    });
}

export const ProjectFileSchema = z
  .looseObject({
    version: z.literal(1),
    name: z.string().min(1).optional(),
    environments: environmentsSchema,
    safety: ProjectSafetySchema.optional(),
  })
  .superRefine((file, ctx) => refuseForbiddenFileKeys(file, ctx));

export const ProjectLinkRefSchema = z.object({
  projectId: z.string(),
  environmentKey: z.string(),
  applet: z.string().min(1),
  kind: z.string().min(1),
  targetId: z.string(),
});

export const ResolvedLinkSchema = z.object({
  applet: z.string(),
  kind: z.string(),
  targetId: z.string(),
  name: z.string(),
  environment: EnvironmentTagSchema.nullable(),
});

export const ResolvedEnvironmentSchema = z.object({
  project: ProjectSchema,
  environment: ProjectEnvironmentSchema,
  links: z.array(ResolvedLinkSchema),
});

export const ActiveProjectSchema = z.object({
  projectId: z.string(),
  environmentKey: z.string(),
});
