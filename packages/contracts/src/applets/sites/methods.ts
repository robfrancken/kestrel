import { z } from 'zod';

import { method, VoidResult } from '#contracts/catalog';
import { EnvironmentKeySchema } from '#contracts/projects';
import { Sha256HexSchema } from '#contracts/protection';
import { MAX_RUNTIMES, PhpRuntimeSchema } from '#contracts/runtimes';
import { BranchNameSchema, BranchPlanRequestSchema, BranchPlanSchema, BranchRefsSchema } from './branches';
import { ImagePlanRequestSchema, ImagePlanSchema } from './image-runs';
import { SITE_LOG_PAGE_LINES, SiteLogOffsetSchema, SiteLogPageSchema } from './logs';
import {
  InstallIdSchema,
  MAX_MANAGED_RUNTIMES,
  ManagedRuntimeKindSchema,
  ManagedRuntimeSchema,
  ManagedVersionSchema,
} from './managed';
import {
  BucketNameSchema,
  MAX_NATIVE_ENTITIES,
  NativeEntityKindSchema,
  NativeEntitySchema,
  NativeServiceSchema,
  NewBucketNameSchema,
} from './native';
import { SiteParitySchema } from './parity';
import {
  ComposeServiceSchema,
  MAX_RECIPE_SERVICES,
  RecipeProcessKeySchema,
  SiteCommandSchema,
  SitesProjectSectionSchema,
  SitesRecipeStateSchema,
  SitesRecipeSuggestionSchema,
} from './recipe';
import {
  NativeServiceIdSchema,
  SERVICE_KINDS,
  SERVICE_LOG_LINES,
  ServiceEnvLineSchema,
  ServiceKindSchema,
  SiteServiceLogsSchema,
  SiteServicesSchema,
} from './services';
import {
  ShareLinkSchema,
  ShareStartParamsSchema,
  ShareStartResultSchema,
  ShareToolsSchema,
  TunnelTokenKindSchema,
  TunnelTokenSchema,
} from './shares';
import {
  MAX_SITES,
  NodeRuntimeSchema,
  perProcess,
  isReservedProcessKey,
  ProcessKeySchema,
  SITE_CHECK_ACTIONS,
  SiteCheckSchema,
  SiteDetectionSchema,
  SiteRuntimeSchema,
  SiteSchema,
} from './sites';
import {
  SystemChangeKindSchema,
  SystemChangeSchema,
  SystemPreviewSchema,
  SYSTEM_CHANGE_KINDS,
} from './system';

// Local sites design §4.2. The sites work packages are numbered 13.x: the core implements Phase 1 in WP 13.3, run branch
// in WP 13.7, and the rest of Phase 2 in WPs 13.8–13.10 (2.28.0); until then the core answers UNSUPPORTED and the mock
// answers.

const bySite = z.object({ siteId: z.string() });
// The methods 2.28.0 adds bound the site id (a site's id is a UUID); the older ones keep z.string(), as they shipped.
const siteId = z.string().min(1).max(64);
const byBoundedSite = z.object({ siteId });
const byProcess = z.object({ siteId: z.string(), process: ProcessKeySchema });
const bySiteProcess = z.object({ siteId: z.string(), process: ProcessKeySchema.optional() });
const rootPath = z.string().min(1).max(4096);
// Phase 3 (2.32.0) bounds its new ids too.
const projectId = z.string().min(1).max(64);
const byNative = z.object({ id: NativeServiceIdSchema });
const byEntityTyped = z.object({
  id: NativeServiceIdSchema,
  kind: NativeEntityKindSchema,
  name: BucketNameSchema,
  typed: z.string().max(256),
});
const byManaged = z.object({ kind: ManagedRuntimeKindSchema, version: ManagedVersionSchema });
const name = z.string().trim().min(1).max(200);
// '' = automatic; else a detected runtime's path, or a binary picked in the file dialog (approved once, §6.2).
const phpSetting = z.string().max(4096);

/**
 * Per process: switch it on or off, change its preferred port. Since 2.28.0 also a personal process (§10.1): `run` sets
 * the user's own command for that key, over the detected and the recipe's, and `run: null` drops it again; `port` says
 * whether it takes a port. Personal commands run only after main's "Run a program?" box approved them.
 */
export const SiteProcessPatchesSchema = perProcess(
  z.strictObject({
    enabled: z.boolean().optional(),
    preferredPort: z.number().int().min(1024).max(65_535).optional(),
    run: SiteCommandSchema.nullable().optional(),
    port: z.boolean().optional(),
  }),
).superRefine((patches, ctx) => {
  // A personal process never takes the Laravel log's key or a fix task's (RecipeProcessKeySchema).
  for (const [key, patch] of Object.entries(patches))
    if (patch.run != null && isReservedProcessKey(key))
      ctx.addIssue({
        code: 'custom',
        path: [key, 'run'],
        message: RecipeProcessKeySchema.safeParse(key).error?.issues[0]?.message ?? 'Reserved process name',
      });
});

const services = z.array(ComposeServiceSchema).max(MAX_RECIPE_SERVICES);

export const SitePatchSchema = z.strictObject({
  name: name.optional(),
  environmentKey: EnvironmentKeySchema.optional(),
  phpSetting: phpSetting.optional(),
  processes: SiteProcessPatchesSchema.optional(),
});

export const SITES_METHODS = {
  // That Project's sites first, then the rest; a branch site comes right after its main site.
  'sites.list': method(
    z.object({ projectId: z.string().optional() }),
    z.array(SiteSchema).max(MAX_SITES),
    '13.3',
  ),
  'sites.get': method(bySite, SiteSchema, '13.3'),
  // Reads files only. rootPath must be a Project's root or a folder granted by main's dialog (purpose 'project').
  'sites.detect': method(z.object({ rootPath }), SiteDetectionSchema, '13.3'),
  // Links sites/site to the environment (by default the first tagged local) when projectId is set.
  'sites.create': method(
    z.object({
      rootPath,
      name: name.optional(),
      projectId: z.string().optional(),
      environmentKey: EnvironmentKeySchema.optional(),
      phpSetting: phpSetting.optional(),
      processes: SiteProcessPatchesSchema.optional(),
    }),
    SiteSchema,
    '13.3',
  ),
  'sites.update': method(z.object({ siteId: z.string(), patch: SitePatchSchema }), SiteSchema, '13.3'),
  // Stops the site and forgets the record and its link; touches no file. A branch site needs sites.branches.plan.
  'sites.remove': method(bySite, VoidResult, '13.3'),
  // Answer once spawned; readiness and trouble arrive as sites.state (a process's `problem`), never as a rejection.
  'sites.start': method(bySiteProcess, SiteRuntimeSchema, '13.3'),
  'sites.restart': method(bySiteProcess, SiteRuntimeSchema, '13.3'),
  'sites.stop': method(bySiteProcess, VoidResult, '13.3'),
  // Pages backwards from `before` (default: the end), at most 2,000 lines and 1 MB.
  'sites.logs.read': method(
    z.object({
      siteId: z.string(),
      process: ProcessKeySchema,
      before: SiteLogOffsetSchema.optional(),
      limit: z.number().int().min(1).max(SITE_LOG_PAGE_LINES).default(500),
    }),
    SiteLogPageSchema,
    '13.3',
  ),
  // sites.log events go to the windows that follow; a window's follows end when it closes.
  'sites.logs.follow': method(byProcess, z.object({ end: SiteLogOffsetSchema }), '13.3'),
  'sites.logs.unfollow': method(byProcess, VoidResult, '13.3'),
  'sites.logs.clear': method(byProcess, VoidResult, '13.3'),
  // Every host runtime found, with versions; cached for the core's lifetime unless refresh is set.
  'sites.runtimes': method(
    z.object({ refresh: z.boolean().optional() }),
    z.object({
      php: z.array(PhpRuntimeSchema).max(MAX_RUNTIMES),
      node: z.array(NodeRuntimeSchema).max(MAX_RUNTIMES),
    }),
    '13.3',
  ),
  // beyond spec §4.2: SITES-6's checks, in SITE_CHECK_IDS order: the health ladder since 2.28.0. Probes loopback ports
  // only. `migrations` runs `artisan migrate:status` (it boots the app, so only when the user asks) and returns a count.
  'sites.checks': method(
    z.object({ siteId: z.string(), migrations: z.boolean().optional() }),
    z.array(SiteCheckSchema).max(64),
    '13.3',
  ),
  // §10.4: a rung's one action. composerInstall and packagesInstall run as a task process (its key is returned, to
  // follow in the logs); copyEnvExample writes `.env` from `.env.example` only when `.env` doesn't exist.
  // Phase 3 (2.32.0): installPhp and installNode start the rung's managed install and answer its installId.
  'sites.fixCheck': method(
    z.object({ siteId, action: z.enum(SITE_CHECK_ACTIONS) }),
    z.object({ process: ProcessKeySchema.nullable(), installId: InstallIdSchema.optional() }),
    '13.9',
  ),

  // §4.3 and §10.1–§10.2 (2.28.0): the project file's `sites` section. get reads it (state 'invalid' names the first
  // problem); suggest imports from the folder's files, never executed and written nowhere; save writes the key with the
  // core's key-preserving rewrite and never stages or commits (INVALID_INPUT `noProject`, `noProjectFile`;
  // PROJECT_FILE_INVALID for a file that doesn't parse).
  'sites.recipe.get': method(byBoundedSite, SitesRecipeStateSchema, '13.8'),
  'sites.recipe.suggest': method(byBoundedSite, SitesRecipeSuggestionSchema, '13.8'),
  'sites.recipe.save': method(z.object({ siteId, section: SitesProjectSectionSchema }), SiteSchema, '13.8'),

  // §8 (2.28.0): the site's compose services, through the user's own docker or podman. A missing runtime is a state in
  // the answer, not a rejection. start asks requireApproval (execute) and moves published ports to 127.0.0.1; where
  // this Compose can't, it rejects INVALID_INPUT `lanPorts` unless allowLan is set. Without services, every one (start:
  // the recipe's services.start, else all but a Sail app's).
  'sites.services.list': method(byBoundedSite, SiteServicesSchema, '13.10'),
  'sites.services.start': method(
    z.object({ siteId, services: services.optional(), allowLan: z.literal(true).optional() }),
    SiteServicesSchema,
    '13.10',
  ),
  'sites.services.stop': method(
    z.object({ siteId, services: services.optional() }),
    SiteServicesSchema,
    '13.10',
  ),
  // Writes {brand}'s own compose file under <dataDir> (never into the repository): 127.0.0.1 ports, no credentials.
  // Returns the .env lines to use, which the user copies; {brand} never writes them.
  'sites.services.add': method(
    z.object({
      siteId,
      kinds: z
        .array(ServiceKindSchema)
        .min(1)
        .max(SERVICE_KINDS.length)
        .refine((kinds) => new Set(kinds).size === kinds.length, 'Each kind once'),
    }),
    z.object({ services: SiteServicesSchema, env: z.array(ServiceEnvLineSchema).max(32) }),
    '13.10',
  ),
  // B8 (2.78.0): the .env lines a native instance or a generated service shows, put on the clipboard whole. The core
  // fills each hidden line with the value it holds (the local S3 secret key) and hands the text to main.copySecret,
  // which clears it after 60 s, so the secret never reaches a window. A hidden key the core holds no value for is
  // INVALID_INPUT. `copied` is false when the clipboard couldn't take it.
  'sites.services.copyEnv': method(
    z.object({ lines: z.array(ServiceEnvLineSchema).min(1).max(32) }),
    z.object({ copied: z.boolean() }),
    '13.25',
  ),
  'sites.services.logs': method(
    z.object({
      siteId,
      service: ComposeServiceSchema,
      tail: z.number().int().min(1).max(SERVICE_LOG_LINES).optional(),
    }),
    SiteServiceLogsSchema,
    '13.10',
  ),

  // §9.2: the plan reads only (no fetch, no writes); apply rebuilds it, rejects PREVIEW_REQUIRED when it changed,
  // asks requireApproval, and runs. Progress arrives as sites.branches.progress and sites.branches.finished.
  'sites.branches.plan': method(BranchPlanRequestSchema, BranchPlanSchema, '13.7'),
  'sites.branches.apply': method(
    z.object({ planId: Sha256HexSchema, typed: z.string().max(256).optional() }),
    z.object({ runId: z.string(), siteId: z.string() }),
    '13.7',
  ),
  // Only the window that applied the plan may cancel its run: another origin gets NOT_FOUND.
  'sites.branches.cancel': method(z.object({ runId: z.string() }), VoidResult, '13.7'),

  // 2.73.0 (images.ts; review Phase 3 plan §3.5): an image site, as a branch run is. The plan reads only (the image's
  // digest, the runtime, the port, the env that goes in) and pulls nothing; apply rebuilds it, rejects PREVIEW_REQUIRED
  // when it changed, asks requireApproval at `execute`, at least `confirm`, and runs: pull by digest, start, health.
  // Progress arrives as sites.images.progress and sites.images.finished. `sites.remove` removes an image site's
  // container and its volume.
  'sites.images.plan': method(ImagePlanRequestSchema, ImagePlanSchema, '13.24'),
  'sites.images.apply': method(
    z.object({ planId: Sha256HexSchema, typed: z.string().max(256).optional() }),
    z.object({ runId: z.string(), siteId: z.string() }),
    '13.24',
  ),
  // Only the window that applied the plan may cancel its run: another origin gets NOT_FOUND.
  'sites.images.cancel': method(z.object({ runId: z.string() }), VoidResult, '13.24'),
  // The branch site of that Project's branch, or null: how `review` finds what it ran (§4.6).
  'sites.branches.get': method(
    z.object({ projectId: z.string(), branch: BranchNameSchema }),
    SiteSchema.nullable(),
    '13.7',
  ),
  // beyond spec §9.1: the branches the Run branch dialog suggests (BranchRefs). Reads the Project's repository only, with
  // no fetch. A folder that isn't a git repository has none; TOOL_NOT_FOUND (gitNotFound) without git.
  'sites.branches.refs': method(z.object({ projectId: z.string() }), BranchRefsSchema, '13.12'),

  // Phase 3 plan §3.6 (2.32.0): the Project's git worktrees made elsewhere, and adopting one as a branch site. adopt
  // takes only a path git lists for that repository at that moment; {brand} never deletes an adopted worktree or drops
  // a database it didn't create.
  'sites.branches.worktrees': method(
    z.object({ projectId }),
    z
      .array(
        z.object({
          path: rootPath,
          branch: z.string().max(256).nullable(),
          head: z.string().regex(/^[0-9a-f]{40,64}$/),
          siteId: z.string().max(64).nullable(),
        }),
      )
      .max(100),
    '13.22',
  ),
  'sites.branches.adopt': method(
    z.object({ projectId, path: rootPath.refine((p) => !p.includes('\0'), 'No NUL bytes') }),
    SiteSchema,
    '13.22',
  ),

  // Phase 3 plan §3.1 (2.32.0): managed runtimes from the pinned manifest. install takes a kind and a version only;
  // progress arrives as sites.managed.progress. remove refuses a version in use (INVALID_INPUT `runtimeInUse`).
  'sites.managed.list': method(
    z.object({}),
    z.array(ManagedRuntimeSchema).max(MAX_MANAGED_RUNTIMES),
    '13.15',
  ),
  'sites.managed.install': method(byManaged, z.object({ installId: InstallIdSchema }), '13.15'),
  'sites.managed.cancel': method(z.object({ installId: InstallIdSchema }), VoidResult, '13.15'),
  'sites.managed.remove': method(byManaged, VoidResult, '13.15'),

  // Phase 3 plan §3.2 (2.32.0): .test names, the local CA's trust, and ports 80/443. preview shows the exact steps
  // and their hash; apply and undo re-plan, reject PREVIEW_REQUIRED when the hash differs, ask requireApproval
  // (provision), then exactly one OS prompt. check re-reads after the user ran a manual script, and records the Undo
  // of the preview it names, so the record matches the script the user ran.
  'sites.system.list': method(
    z.object({}),
    z.array(SystemChangeSchema).max(SYSTEM_CHANGE_KINDS.length),
    '13.16',
  ),
  'sites.system.preview': method(
    z.object({ kind: SystemChangeKindSchema, undo: z.literal(true).optional() }),
    SystemPreviewSchema,
    '13.16',
  ),
  'sites.system.apply': method(
    z.object({ kind: SystemChangeKindSchema, previewHash: Sha256HexSchema }),
    SystemChangeSchema,
    '13.16',
  ),
  'sites.system.undo': method(
    z.object({ kind: SystemChangeKindSchema, previewHash: Sha256HexSchema }),
    SystemChangeSchema,
    '13.16',
  ),
  'sites.system.check': method(
    z.object({ kind: SystemChangeKindSchema, previewHash: Sha256HexSchema }),
    SystemChangeSchema,
    '13.16',
  ),

  // Phase 3 plan §3.3 (2.32.0): native services, shared by every site. start asks requireApproval (execute); remove
  // with data is destructive and needs the id typed.
  'sites.native.list': method(z.object({}), z.array(NativeServiceSchema).max(16), '13.17'),
  'sites.native.start': method(byNative, NativeServiceSchema, '13.17'),
  'sites.native.stop': method(byNative, NativeServiceSchema, '13.17'),
  'sites.native.logs': method(
    z.object({ id: NativeServiceIdSchema, tail: z.number().int().min(1).max(SERVICE_LOG_LINES).optional() }),
    SiteServiceLogsSchema,
    '13.17',
  ),
  'sites.native.remove': method(
    z.object({ id: NativeServiceIdSchema, data: z.boolean(), typed: z.string().max(256).optional() }),
    VoidResult,
    '13.17',
  ),
  // B8 (2.76.0): a running instance's entities, an S3 service's buckets, through its loopback listener. create asks
  // requireApproval (execute); empty, and remove with everything in it, are destructive and need the name typed.
  'sites.native.entities.list': method(
    byNative,
    z.array(NativeEntitySchema).max(MAX_NATIVE_ENTITIES),
    '13.25',
  ),
  'sites.native.entities.create': method(
    z.object({ id: NativeServiceIdSchema, kind: NativeEntityKindSchema, name: NewBucketNameSchema }),
    NativeEntitySchema,
    '13.25',
  ),
  'sites.native.entities.empty': method(byEntityTyped, VoidResult, '13.25'),
  'sites.native.entities.remove': method(byEntityTyped, VoidResult, '13.25'),

  // Phase 3 plan §3.4 (2.32.0): sharing one running site. start checks the tool and its token, then asks
  // requireApproval (deploy) with `atLeast: 'confirm'`, so a share asks even where local's deploy rung is allow (Q14).
  // It needs an expiry; a LAN share listens on the private address given. The share rides on Site.share and
  // sites.changed, with a keyless URL; start and link return the key as `shareSecret`. setToken is write-only: no
  // result carries a token.
  'sites.shares.tools': method(z.object({}), ShareToolsSchema, '13.18'),
  'sites.shares.start': method(ShareStartParamsSchema, ShareStartResultSchema, '13.18'),
  'sites.shares.link': method(byBoundedSite, ShareLinkSchema, '13.18'),
  'sites.shares.stop': method(byBoundedSite, VoidResult, '13.18'),
  'sites.shares.setToken': method(
    z.object({ kind: TunnelTokenKindSchema, token: TunnelTokenSchema.nullable() }),
    VoidResult,
    '13.18',
  ),

  // Phase 3 plan §3.5 (2.32.0): the Project's main site (or siteId) against the environment's server: key names and
  // PHP only, never a value. Trouble is a problem in the answer.
  'sites.parity': method(
    z.object({ projectId, environmentKey: EnvironmentKeySchema, siteId: siteId.optional() }),
    SiteParitySchema,
    '13.21',
  ),
} as const;
