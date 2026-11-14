import { z } from 'zod';

import { event, method, NoParams, VoidResult, type ParamsOf, type ResultOf } from './catalog';
import { PRE_CONNECT_LIMITS } from './connections';
import {
  DEPLOY_COMMAND_MAX_LENGTH,
  DEPLOY_CRON_MAX,
  DEPLOY_RECIPE_COMMANDS_MAX,
  DEPLOY_WORKERS_MAX,
} from './applets/deploy/recipe';
import {
  SMOKE_CHECKS_MAX,
  SMOKE_NAME_MAX_LENGTH,
  SMOKE_TEXT_MAX_LENGTH,
} from './applets/deploy/smoke-checks';
import { LedgerEntrySchema } from './egress';
import { ConfirmPluginParamsSchema } from './plugins';
import {
  BROWSER_HOSTS_MAX,
  BROWSER_LOOPBACK_MAX,
  BrowserChangeSchema,
  BrowserHostSchema,
  BrowserNavigationSchema,
  BrowserUrlSchema,
  LoopbackOriginSchema,
  OverlayFields,
} from './applets/review/browser';
import { CompareSideSchema, MainCaptureSchema } from './applets/review/captures';
import { EVIDENCE_MIMES } from './applets/review/evidence';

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
  // archives ("Uploads from"). Deploy Phase 4 plan §3.1.1: `smoke` lists the recipe's smoke checks, each verbatim
  // ("Checks after a deploy"), since a code check runs on the Server too. 2.38.0 (review of #404): `smokeAfterDeploy`
  // says the environment runs them after each deploy that succeeds ("Run after each deploy"), only beside checks.
  // siteCommand (local sites design D8, WP 13.6): a Project's branch recipe (the project file's sites.branch setup and
  // build commands); `name` is the Project's, `program` its folder, and `args` the command lines, one per command.
  // siteRecipe (2.37.0, 02 §5.an): a main site's own recipe, as siteCommand but run in the site's own folder, which
  // main words apart from branch checkouts; `name` is the site's.
  'main.confirmProgram': method(
    z
      .object({
        windowId: z.string().nullable(), // parents the dialog; a wrong id only misplaces it
        // Main words the dialog from it. ssmPlugin (WP 4.1 for 5.19): the AWS Session Manager plugin a tunnel runs.
        // awsCli, kubectl and azCli (2.45.0): the cloud tools a tunnel or sign-in runs. cloudSqlProxy (2.75.0): Google's
        // Cloud SQL Auth Proxy, for Cloud SQL sign-in.
        use: z.enum([
          'dumpTool',
          'restoreTool',
          'php',
          'editor',
          'ssmPlugin',
          'awsCli',
          'kubectl',
          'azCli',
          'cloudSqlProxy',
          'deployRecipe',
          'siteCommand',
          'siteRecipe',
        ]),
        name: z.string().max(100), // the tool's name ('pg_dump'); '' for php, editor and deployRecipe
        program: z.string(), // the resolved absolute path
        args: z.array(z.string()).max(40), // the editor: [its command template]; site uses: its lines; [] otherwise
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
            smoke: z
              .array(
                z.object({
                  kind: z.enum(['sql', 'code']),
                  name: z.string().max(SMOKE_NAME_MAX_LENGTH),
                  text: z.string().max(SMOKE_TEXT_MAX_LENGTH),
                }),
              )
              .max(SMOKE_CHECKS_MAX)
              .optional(),
            smokeAfterDeploy: z.boolean().optional(),
          })
          .refine(
            (recipe) =>
              recipe.commands.length > 0 ||
              recipe.repository !== null ||
              (recipe.processes?.length ?? 0) > 0 ||
              (recipe.uploadFrom ?? null) !== null ||
              (recipe.smoke?.length ?? 0) > 0,
            {
              message: 'A recipe that fetches nothing and runs no command line has nothing to approve',
              path: ['commands'],
            },
          )
          .refine((recipe) => recipe.smokeAfterDeploy !== true || (recipe.smoke?.length ?? 0) > 0, {
            message: 'Checks run after each deploy only when the recipe lists some',
            path: ['smokeAfterDeploy'],
          })
          .optional(),
      })
      .refine((params) => (params.use === 'deployRecipe') === (params.recipe !== undefined), {
        message: 'A deploy recipe, and only a deploy recipe, names its recipe',
        path: ['recipe'],
      }),
    ConfirmedSchema,
    '10.5',
  ),

  // WP 5.2 (2.48.0): the trust prompt before a driver is installed or updated, asked only by the core. Main words it
  // from these fields: the publisher (or "an unknown publisher" for a file), the claims, the conformance summary, and
  // what changed since the previous version's prompt.
  'main.confirmPlugin': method(ConfirmPluginParamsSchema, ConfirmedSchema, '5.2'),

  // Deploy Phase 4 plan §3.6 (approval note, PR 10): the CI deploy key's private half, put on the clipboard once
  // and never shown in a window, which has no route here. Main clears the clipboard after 60 s if it still holds the
  // key, and logs nothing of it. The field is `secret` so both redactors scrub it from any log by mistake. `copied`
  // is false when the clipboard couldn't take it.
  'main.copySecret': method(
    z.strictObject({ secret: z.string().min(1).max(4096) }),
    z.object({ copied: z.boolean() }),
    '15.26',
  ),

  // Review Phase 3 plan §3.1 (WP 14.15): the review window. Main shows the site in a sandboxed view with its own
  // in-memory session and no preload, sends every connection through the core's proxy (whose credentials it answers
  // the proxy's challenge with, and never logs), and captures through the DevTools Protocol. Only the core calls these.
  // §3.6 (2.65.0): `url`, and `base.url`, may be a persona's one-time login URL, a credential main never logs; what
  // main reports of it, the core elides before any renderer sees it. `base` adds the base site's view beside the
  // branch's, in a partition of its own.
  'main.reviewWindow.open': method(
    z.strictObject({
      browserId: z.string().min(1).max(256),
      ownerWindowId: z.string().max(256).nullable(), // parents the window; a wrong id only misplaces it
      title: z.string().max(200),
      url: BrowserUrlSchema,
      base: z.strictObject({ url: BrowserUrlSchema }).optional(),
      proxy: z.strictObject({
        port: z.number().int().min(1).max(65_535),
        username: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
        password: z.string().regex(/^[A-Za-z0-9_-]{43}$/), // 32 random bytes, base64url
      }),
      loopback: z.array(LoopbackOriginSchema).max(BROWSER_LOOPBACK_MAX),
      hosts: z.array(BrowserHostSchema).max(BROWSER_HOSTS_MAX),
    }),
    VoidResult,
    '14.15',
  ),
  'main.reviewWindow.navigate': method(
    z.strictObject({ browserId: z.string().min(1).max(256), to: BrowserNavigationSchema }),
    VoidResult,
    '14.15',
  ),
  // The window's lists change (the tester allowed a host): main's request filter follows them.
  'main.reviewWindow.allow': method(
    z.strictObject({
      browserId: z.string().min(1).max(256),
      loopback: z.array(LoopbackOriginSchema).max(BROWSER_LOOPBACK_MAX),
      hosts: z.array(BrowserHostSchema).max(BROWSER_HOSTS_MAX),
    }),
    VoidResult,
    '14.15',
  ),
  // The visible viewport as a PNG, and the console and network since the last capture; the buffers are cleared.
  // `side` (2.65.0) picks a side-by-side window's view; the branch's when absent.
  'main.reviewWindow.capture': method(
    z.strictObject({ browserId: z.string().min(1).max(256), side: CompareSideSchema.optional() }),
    MainCaptureSchema,
    '14.15',
  ),
  // §3.6 (2.65.0): the other view of a side-by-side window loads the path and query `from`'s view is at, on its own
  // origin. Navigating, and every request after it, goes through the window's filter as any navigation does.
  'main.reviewWindow.sync': method(
    z.strictObject({ browserId: z.string().min(1).max(256), from: CompareSideSchema }),
    VoidResult,
    '14.16',
  ),
  // A mock-up over the site, already sniffed by the core, with its type; or the overlay off.
  'main.reviewWindow.overlay': method(
    z.union([
      z.strictObject({
        browserId: z.string().min(1).max(256),
        ...OverlayFields,
        mime: z.enum(EVIDENCE_MIMES),
      }),
      z.strictObject({ browserId: z.string().min(1).max(256), off: z.literal(true) }),
    ]),
    VoidResult,
    '14.15',
  ),
  'main.reviewWindow.close': method(
    z.strictObject({ browserId: z.string().min(1).max(256) }),
    VoidResult,
    '14.15',
  ),
} as const;

/** Review Phase 3 plan §3.1.8: what happened in a review window; the core passes it to the window that opened it. */
export const MAIN_EVENTS = {
  'main.reviewWindow.changed': event(BrowserChangeSchema, 'broadcast'),
} as const;

export type MainMethodName = keyof typeof MAIN_METHODS;
export type MainMethods = {
  [M in MainMethodName]: {
    params: ParamsOf<typeof MAIN_METHODS, M>;
    result: ResultOf<typeof MAIN_METHODS, M>;
  };
};
