import { z } from 'zod';

import { PERSONA_PLACEHOLDER, PERSONAS_MAX, PersonaSchema, type Persona } from '#contracts/personas';
import { FORBIDDEN_FILE_KEYS, isSecretKeyName, keyPathsNamed } from '#contracts/projects';
import { BranchDatabaseModeSchema, type BranchDatabaseMode } from './branches';
import { IMAGE_RUN_ENV_KEYS, SiteImageHealthPathSchema } from './images';
import {
  isReservedProcessKey,
  MAX_SITE_PROCESSES,
  ProcessKeySchema,
  SiteArgvSchema,
  type ProcessKey,
} from './sites';

// Local sites design §4.3, §10.1 and §10.2 (WP 13.6, 2.28.0): the project file's `sites` section, the recipe. The file
// is committed, so anyone who can change the repository wrote it: nothing in it runs before main's "Run a program?" box
// approved that exact command list (§10.1), and the core and the recipe editor validate it with this one schema. Keys
// this version doesn't know are kept. Commands are argv, never shell strings.

export const MAX_RECIPE_PROCESSES = 16;
export const MAX_RECIPE_COMMANDS = 20;
export const MAX_RECIPE_ENV_KEYS = 64;
export const MAX_RECIPE_SERVICES = 32;
/** The whole section as JSON, in UTF-8: keys this version doesn't know are kept, so they are capped with the rest. */
export const MAX_RECIPE_SECTION_BYTES = 64 * 1024;

/** Keys a branch run writes itself: a recipe pointing a branch at another database could migrate the main one. */
export const BRANCH_RUN_ENV_KEYS: readonly string[] = [
  'APP_URL',
  'DB_CONNECTION',
  'DB_DATABASE',
  'DB_URL',
  'DATABASE_URL',
  'SESSION_DOMAIN',
];

export const RECIPE_PROCESS_STARTS = ['auto', 'manual'] as const;
export type RecipeProcessStart = (typeof RECIPE_PROCESS_STARTS)[number];

export interface SitesRecipeProcess {
  run: string[]; // argv; {php}, {pm} and {port} are filled when it runs
  port?: boolean; // takes a port: readiness 'port', and {port} is the process's port
  start?: RecipeProcessStart; // 'manual': off until the user starts it (default 'auto')
  [key: string]: unknown;
}

export interface SitesProjectSection {
  php?: string; // overrides composer.json's require.php for the runtime pick
  node?: string; // overrides .nvmrc, .node-version and engines.node
  docroot?: string; // relative to the site folder
  processes?: Record<ProcessKey, SitesRecipeProcess | null>; // replaces detected processes key by key; null removes one
  services?: { compose?: string; start?: string[]; [key: string]: unknown };
  branch?: {
    database?: BranchDatabaseMode;
    setup?: string[][];
    build?: string[][];
    env?: Record<string, string>; // non-secret values only
    [key: string]: unknown;
  };
  personas?: SitesPersonas;
  // 2.71.0: how an image site runs this Project's image (images.ts): its HTTP port (default 8080), non-secret env, and
  // the path its health check reads.
  image?: { port?: number; env?: Record<string, string>; healthPath?: string; [key: string]: unknown };
  [key: string]: unknown;
}

/**
 * Review Phase 3 plan §3.6 (2.65.0): the users a tester can sign in as, and the command that prints a one-time login
 * URL for one. `login` is argv with `{persona}` for the persona's id; it runs in the site's folder with its `.env`,
 * behind the recipe's approval (its line is one of the recipe's), and its output never leaves the core.
 */
export interface SitesPersonas {
  list: (Persona & { [key: string]: unknown })[];
  login: string[];
  [key: string]: unknown;
}

/** Where recipe import found something (§10.2). */
export const RECIPE_SOURCE_KINDS = [
  'detected',
  'personal',
  'composer',
  'herd',
  'lerd',
  'sail',
  'ddev',
  'mise',
  'toolVersions',
] as const;
export type RecipeSourceKind = (typeof RECIPE_SOURCE_KINDS)[number];

export interface RecipeSource {
  kind: RecipeSourceKind;
  file: string | null; // relative to the site folder, or under the home folder; null for detected and personal
  used: string[]; // dotted keys of the section it filled
  skipped: string[]; // `<what>: <reason code>`, e.g. `scripts.dev.pail: appLog`
}

/** sites.recipe.suggest: read from the folder's files, never executed, and written nowhere until the user saves. */
export interface SitesRecipeSuggestion {
  section: SitesProjectSection;
  sources: RecipeSource[];
}

/** sites.recipe.get: the section as the file has it, and what the next start would have to ask. */
export interface SitesRecipeState {
  state: 'ok' | 'absent' | 'invalid' | 'noProject';
  section: SitesProjectSection | null;
  error: { path: string; message: string } | null; // the first problem of an invalid section
  approval: 'notNeeded' | 'needed' | 'approved';
  commands: string[]; // the command lines main's box shows, `<key>: <command line>`; `personas: …` for the login
}

const NUL = /\0/;
const encoder = new TextEncoder();

/** `{php}`, `{pm}`, a program found on the site's PATH, or a relative path inside the checkout. */
export const isRecipeProgram = (program: string): boolean =>
  program === '{php}' ||
  program === '{pm}' ||
  (/^[A-Za-z0-9_.][A-Za-z0-9_./+-]*$/.test(program) && !program.split('/').includes('..'));

/** A command from the recipe or a personal process: argv whose first token is a recipe program. */
export const SiteCommandSchema = SiteArgvSchema.refine(
  (argv) => argv[0] !== undefined && isRecipeProgram(argv[0]),
  'A command starts with {php}, {pm}, a program name or a relative path inside the checkout',
);

const constraint = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[0-9^~<>=*.|, -]+$/, 'Must be a version constraint such as ^8.3');

/** Relative to the site folder and inside it: no leading separator, drive, '..' segment or NUL. */
const inside = z
  .string()
  .min(1)
  .max(255)
  .refine(
    (path) => !/^(?:[\\/]|[A-Za-z]:)/.test(path) && !path.split(/[\\/]/).includes('..') && !NUL.test(path),
    'Must be a path inside the site folder',
  );

/** A compose file: inside the site folder, and a .yml or .yaml file, never .env or anything else. */
const composeFile = inside.refine((path) => /\.ya?ml$/i.test(path), 'Must be a .yml or .yaml file');

/** A recipe or personal process's key: never the Laravel log's (`app`) or a fix task's (`task-*`). */
export const RecipeProcessKeySchema = ProcessKeySchema.refine(
  (key) => !isReservedProcessKey(key),
  'This process name is kept for the Laravel log and the fix tasks',
);

/** A Compose service name (Compose's own pattern, bounded): it ends up in a docker compose command line. */
export const ComposeServiceSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/);

const commands = z.array(SiteCommandSchema).max(MAX_RECIPE_COMMANDS);

/** Non-secret env for a run, without the keys the run sets itself (`reserved`). */
const runEnvSchema = (reserved: readonly string[], what: string) =>
  z
    .record(
      z
        .string()
        .regex(/^[A-Z_][A-Z0-9_]*$/)
        .max(128)
        .refine((key) => !isSecretKeyName(key), 'Secret values never go in the project file')
        .refine((key) => !reserved.includes(key), `The ${what} sets this key itself`),
      z
        .string()
        .max(4096)
        .refine((value) => !/[\r\n\0]/.test(value), 'A value is one line'),
    )
    .refine((env) => Object.keys(env).length <= MAX_RECIPE_ENV_KEYS, `At most ${MAX_RECIPE_ENV_KEYS} keys`);
const BranchEnvSchema = runEnvSchema(BRANCH_RUN_ENV_KEYS, 'branch run');

/** 2.71.0: the project file's `sites.image` (images.ts). */
export const SitesRecipeImageSchema = z.looseObject({
  port: z.number().int().min(1).max(65_535).optional(),
  env: runEnvSchema(IMAGE_RUN_ENV_KEYS, 'image run').optional(),
  healthPath: SiteImageHealthPathSchema.optional(),
});

export const SitesRecipeProcessSchema = z.looseObject({
  run: SiteCommandSchema,
  port: z.boolean().optional(),
  start: z.enum(RECIPE_PROCESS_STARTS).optional(),
});

export const SitesRecipeBranchSchema = z.looseObject({
  database: BranchDatabaseModeSchema.optional(),
  setup: commands.optional(),
  build: commands.optional(),
  env: BranchEnvSchema.optional(),
});

export const SitesPersonasSchema = z.looseObject({
  list: z
    .array(z.looseObject(PersonaSchema.shape))
    .min(1)
    .max(PERSONAS_MAX)
    .refine(
      (list) => new Set(list.map((persona) => persona.id)).size === list.length,
      'Each persona id once',
    ),
  login: SiteCommandSchema.refine(
    (argv) => argv.some((arg) => arg.includes(PERSONA_PLACEHOLDER)),
    `The login command takes the persona as ${PERSONA_PLACEHOLDER}`,
  ),
});

export const SitesProjectSectionSchema = z
  .looseObject({
    php: constraint.optional(),
    node: constraint.optional(),
    docroot: inside.optional(),
    processes: z
      .record(RecipeProcessKeySchema, SitesRecipeProcessSchema.nullable())
      .refine(
        (processes) => Object.keys(processes).length <= MAX_RECIPE_PROCESSES,
        `At most ${MAX_RECIPE_PROCESSES} processes`,
      )
      .optional(),
    services: z
      .looseObject({
        compose: composeFile.optional(),
        start: z.array(ComposeServiceSchema).max(MAX_RECIPE_SERVICES).optional(),
      })
      .optional(),
    branch: SitesRecipeBranchSchema.optional(),
    personas: SitesPersonasSchema.optional(),
    image: SitesRecipeImageSchema.optional(),
  })
  .superRefine((section, ctx) => {
    if (encoder.encode(JSON.stringify(section)).length > MAX_RECIPE_SECTION_BYTES)
      ctx.addIssue({
        code: 'custom',
        message: `The sites section may be at most ${MAX_RECIPE_SECTION_BYTES / 1024} KiB`,
      });
    for (const path of keyPathsNamed(section, FORBIDDEN_FILE_KEYS))
      ctx.addIssue({
        code: 'custom',
        message: `The project file may not contain "${path.join('.')}": keep personal and secret data out of it`,
        path,
      });
  });

export const RecipeSourceSchema = z.object({
  kind: z.enum(RECIPE_SOURCE_KINDS),
  file: z.string().min(1).max(4096).nullable(),
  used: z.array(z.string().max(256)).max(64),
  skipped: z.array(z.string().max(256)).max(64),
});

export const SitesRecipeSuggestionSchema = z.object({
  section: SitesProjectSectionSchema,
  sources: z.array(RecipeSourceSchema).max(16),
});

export const SitesRecipeStateSchema = z.object({
  state: z.enum(['ok', 'absent', 'invalid', 'noProject']),
  section: SitesProjectSectionSchema.nullable(),
  error: z.object({ path: z.string().max(512), message: z.string().max(1000) }).nullable(),
  approval: z.enum(['notNeeded', 'needed', 'approved']),
  // Each process's line, and (2.65.0) the personas' login command as `personas: <command line>`.
  commands: z.array(z.string().max(1024 * 1024)).max(MAX_SITE_PROCESSES + 1),
});
