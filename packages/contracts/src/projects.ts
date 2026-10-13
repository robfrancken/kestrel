import { z } from 'zod';

import { EnvironmentTagSchema, type EnvironmentTag } from './connections';

// Suite integration design §3.1–§3.4 and §4.1: Projects, their environments and links, and the committed project
// file. The file's folder name comes from @suite/brand at runtime, so it isn't named here.

/** An environment's key: lowercase letters, digits and hyphens, starting with a letter. */
export const ENVIRONMENT_KEY_PATTERN = /^[a-z][a-z0-9-]*$/;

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
}

export type ProjectFileState = 'absent' | 'ok' | 'invalid';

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
}

/** `projects.update`'s patch: absent fields are left as they are. */
export interface ProjectPatch {
  name?: string;
  color?: string | null;
  rootPath?: string;
  environments?: ProjectEnvironment[];
}

/**
 * The committed project file. The core owns `version`, `name` and `environments`; every other top-level key belongs
 * to the applet with that id, and keys the core doesn't know are kept.
 */
export interface ProjectFile {
  version: 1;
  name?: string;
  environments: ProjectEnvironment[];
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
  key: z.string().regex(ENVIRONMENT_KEY_PATTERN),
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
});

export const ProjectFileStateSchema = z.enum(['absent', 'ok', 'invalid']);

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
});

export const ProjectPatchSchema = z.object({
  name: z.string().min(1).optional(),
  color: colorSchema.optional(),
  rootPath: z.string().optional(),
  environments: environmentsSchema.optional(),
});

const FORBIDDEN = new Set(FORBIDDEN_FILE_KEYS.map((key) => key.toLowerCase()));

/** The path of every forbidden key in a JSON value. */
function forbiddenKeyPaths(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (Array.isArray(value)) return value.flatMap((item, index) => forbiddenKeyPaths(item, [...path, index]));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, child]) =>
    FORBIDDEN.has(key.toLowerCase()) ? [[...path, key]] : forbiddenKeyPaths(child, [...path, key]),
  );
}

export const ProjectFileSchema = z
  .looseObject({
    version: z.literal(1),
    name: z.string().min(1).optional(),
    environments: environmentsSchema,
  })
  .superRefine((file, ctx) => {
    for (const path of forbiddenKeyPaths(file))
      ctx.addIssue({
        code: 'custom',
        message: `The project file may not contain "${path.join('.')}": keep personal and secret data out of it`,
        path,
      });
  });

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
