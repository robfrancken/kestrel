import { z } from 'zod';

import { method, NoParams, type ParamsOf, type ResultOf } from './catalog';
import { PRE_CONNECT_LIMITS } from './connections';
import {
  DEPLOY_COMMAND_MAX_LENGTH,
  DEPLOY_CRON_MAX,
  DEPLOY_RECIPE_COMMANDS_MAX,
  DEPLOY_WORKERS_MAX,
} from './applets/deploy/recipe';
import { LedgerEntrySchema } from './egress';

// Spec 02 §5.21: methods the core calls on the main process over its parent port. The renderer cannot reach them.

export const SecretStorageStatusSchema = z.object({
  available: z.boolean(),
  backend: z.string(),
  weak: z.boolean(),
});

/** A native confirmation's answer: `true` only when the user chose Run. */
const ConfirmedSchema = z.object({ confirmed: z.boolean() });

export const MAIN_METHODS = {
  'main.secrets.encrypt': method(
    z.object({ plaintext: z.string() }),
    z.object({ ciphertext: z.string() }),
    '1.8',
  ),
  'main.secrets.decrypt': method(
    z.object({ ciphertext: z.string() }),
    z.object({ plaintext: z.string() }),
    '1.8',
  ),
  'main.secrets.status': method(NoParams, SecretStorageStatusSchema, '1.8'),
  // beyond spec §9 (suite principles §3.4): the main process's own ledger rows (the update check), which the core
  // merges into egress.ledger.
  'main.egress.ledger': method(NoParams, z.array(LedgerEntrySchema), '11.2'),
  // Database 1.x amendment 2: a native dialog approves the first run of a new or changed pre-connect command, so a
  // compromised renderer can't. Renderers have no route to main.*; the core asks, and stores the approval itself.
  'main.confirmCommand': method(
    z.object({
      windowId: z.string().nullable(), // parents the dialog; a wrong id only misplaces it
      connectionName: z.string().max(200),
      destination: z.string().max(1_000), // 'user@host:port/database', for context only
      program: z.string(), // the resolved absolute path
      args: z.array(z.string()).max(PRE_CONNECT_LIMITS.args), // after placeholders
      env: z.record(z.string(), z.string()), // the user's variables
      cwd: z.string(),
    }),
    ConfirmedSchema,
    '10.5',
  ),
  // ROB-121: the same approval for a configured program (a transfer tool, the PHP binary, the editor command) before
  // its first run. Programs the core finds itself (PATH, the usual install folders) never ask.
  // deployRecipe (deploy applet design §3.2, review of #147): the command lines a Project environment's deploy recipe
  // runs on its Server, exactly as they will run, before any of them does; `recipe` says where, and `program` is the
  // deploy path on the Server. Review of #154: the box also shows what the server fetches (`repository`) and the URL it
  // checks after the switch (`healthCheckUrl`), null when the recipe fetches nothing (the script strategy) or checks
  // nothing. A recipe that fetches code is approved even with no command line, since the code it fetches runs too.
  // Deploy Phase 2 plan §5.2: `processes` are the worker, scheduler and cron lines the Server page installs, which run
  // on the Server too ("Keeps running", "On a schedule"); `uploadFrom` is the local Project folder an `upload` recipe
  // archives ("Uploads from").
  // siteCommand (local sites design D8, WP 13.6): a Project's branch recipe (the project file's sites.branch setup and
  // build commands); `name` is the Project's, `program` its folder, and `args` the command lines, one per command.
  'main.confirmProgram': method(
    z
      .object({
        windowId: z.string().nullable(), // parents the dialog; a wrong id only misplaces it
        // Main words the dialog from it. ssmPlugin (WP 4.1 for 5.19): the AWS Session Manager plugin a tunnel runs.
        use: z.enum(['dumpTool', 'restoreTool', 'php', 'editor', 'ssmPlugin', 'deployRecipe', 'siteCommand']),
        name: z.string().max(100), // the tool's name ('pg_dump'); '' for php, editor and deployRecipe
        program: z.string(), // the resolved absolute path
        args: z.array(z.string()).max(40), // the editor: [its command template]; siteCommand: its lines; [] otherwise
        recipe: z
          .object({
            project: z.string().max(200),
            environment: z.string().max(200), // the environment's name
            server: z.string().max(200), // the Server's name
            repository: z.string().max(2048).nullable(), // what the server fetches from, as the recipe resolves it
            healthCheckUrl: z.string().max(2048).nullable(),
            commands: z.array(z.string().max(DEPLOY_COMMAND_MAX_LENGTH)).max(DEPLOY_RECIPE_COMMANDS_MAX),
            processes: z
              .array(
                z.object({
                  kind: z.enum(['worker', 'cron']),
                  name: z.string().max(100),
                  command: z.string().max(DEPLOY_COMMAND_MAX_LENGTH),
                  schedule: z.string().max(100).nullable(), // null for a worker
                }),
              )
              .max(DEPLOY_WORKERS_MAX + DEPLOY_CRON_MAX + 1) // and the scheduler
              .optional(),
            uploadFrom: z.string().max(4096).nullable().optional(),
          })
          .refine(
            (recipe) =>
              recipe.commands.length > 0 ||
              recipe.repository !== null ||
              (recipe.processes?.length ?? 0) > 0 ||
              (recipe.uploadFrom ?? null) !== null,
            {
              message: 'A recipe that fetches nothing and runs no command line has nothing to approve',
              path: ['commands'],
            },
          )
          .optional(),
      })
      .refine((params) => (params.use === 'deployRecipe') === (params.recipe !== undefined), {
        message: 'A deploy recipe, and only a deploy recipe, names its recipe',
        path: ['recipe'],
      }),
    ConfirmedSchema,
    '10.5',
  ),
} as const;

/** The main process exposes no events to the core. */
export const MAIN_EVENTS = {} as const;

export type MainMethodName = keyof typeof MAIN_METHODS;
export type MainMethods = {
  [M in MainMethodName]: {
    params: ParamsOf<typeof MAIN_METHODS, M>;
    result: ResultOf<typeof MAIN_METHODS, M>;
  };
};
