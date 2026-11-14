import { z } from 'zod';

import { boundedList } from '#contracts/bounded';
import { method, VoidResult } from '#contracts/catalog';
import { EnvironmentKeySchema } from '#contracts/projects';
import { LocalAbsolutePathSchema } from '#contracts/paths';
import { Sha256HexSchema } from '#contracts/protection';
import { hasControl, utf8Text } from '#contracts/text';
import { ServerAuditSchema } from './audit';
import {
  BACKUPS_MAX,
  BackupDumpNameSchema,
  BackupSlugSchema,
  HEARTBEATS_MAX,
  ServerBackupSchema,
  ServerHeartbeatSchema,
  withHeartbeatUrl,
} from './backups';
import {
  DeployCiActionSchema,
  DeployCiApplyResultSchema,
  DeployCiPlanSchema,
  DeployCiProviderSchema,
  DeployCiStatusSchema,
  DeployCiWorkflowPathSchema,
} from './ci';
import {
  DeployEnvChangedSinceSchema,
  DeployEnvChangesSchema,
  DeployEnvKeysSchema,
  DeployRepoKeySchema,
  DeployRepoKeyStateSchema,
  DeploySshFingerprintSchema,
} from './env';
import {
  PROVISION_RUNS_PAGE_MAX,
  ProvisionCheckSchema,
  ProvisionContextSchema,
  ProvisionIdSchema,
  ProvisionPlanSchema,
  ProvisionRunSchema,
  ProvisionRunSummarySchema,
} from './provision';
import { ProvisionProfileSchema } from './provision-profile';
import { DeployProjectSectionSchema, DeployRefSchema, DeployReleaseIdSchema } from './recipe';
import {
  DEPLOY_LOG_CHUNK_MAX_BYTES,
  DeployIdSchema,
  DeployPendingSchema,
  DeployPlanSchema,
  DeployRecordIdSchema,
  DeployRunSchema,
  DeployRunSummarySchema,
} from './runs';
import {
  SERVER_JOB_LOG_CHUNK_MAX_BYTES,
  SERVER_JOBS_PAGE_MAX,
  ServerChangeRequestSchema,
  ServerChangeSetSchema,
  ServerJobIdSchema,
  ServerJobSchema,
  ServerJobSummarySchema,
} from './changes';
import {
  DeployLogFollowIdSchema,
  DeployLogReadSchema,
  DeployLogSourceIdSchema,
  DeployLogSourceSchema,
  DEPLOY_LOG_SOURCES_MAX,
} from './logs';
import { ServerManagedStateSchema, ServerProbeSchema } from './server';
import { SMOKE_RUNS_KEPT, SmokeRunIdSchema, SmokeRunSchema, SmokeRunSummarySchema } from './smoke';
import {
  DEPLOY_HISTORY_MAX,
  DEPLOY_RELEASES_MAX,
  DeployCheckSchema,
  DeployHistoryEntrySchema,
  DeployReleaseSchema,
  DeployTargetSchema,
} from './targets';

// Deploy applet design §3.8. The core implements every method in WP 15.3 (the runner it drives is WP 15.2); until then
// they reject UNSUPPORTED, so a core without them fails closed. No method takes a host, a user or a command: the
// Server comes from the environment's link and the commands from the project file. Refusals carry `data.reason`
// (DEPLOY_REASONS, errors.ts).
//
// Deploy Phase 2 plan §5 (2.29.0): several Servers per environment, recent runs, the `.env` keys and the deploy key,
// and the Server page's probe, state, change sets and jobs. The core implements them in WPs 15.9 to 15.14; until then
// they reject UNSUPPORTED. `serverId` picks one of an environment's Servers, and defaults to the migrate Server (the
// only one, in a one-Server environment). No method takes a sudo password.
//
// Deploy Phase 3 plan §3.1–§3.3 and §5.2 (2.31.0): provisioning. The core implements it in WP 15.18 (Phase 3 PR 4);
// until then it rejects UNSUPPORTED. No method takes a password or a private key: only public keys.
//
// Deploy Phase 4 plan §3 and §5.2 (2.36.0): smoke checks, logs, the audit, backup and heartbeat timers (whose change
// sets are deploy.changes.*), and push-to-deploy. The core implements them in WPs 15.22 to 15.26; until then they
// reject UNSUPPORTED. No result carries a private key or a heartbeat URL: setUrl takes the URL write-only, and the CI
// key goes only to main's clipboard.

const project = { projectId: z.string() };
const environment = { projectId: z.string(), environmentKey: EnvironmentKeySchema };
const serverId = DeployRecordIdSchema;
const onServer = { ...environment, serverId: serverId.optional() };
const byDeploy = z.object({ deployId: DeployIdSchema });
const started = z.object({ deployId: DeployIdSchema });
const byJob = z.object({ jobId: ServerJobIdSchema });
const byProvision = z.object({ provisionId: ProvisionIdSchema });
const bySmokeRun = z.object({ smokeRunId: SmokeRunIdSchema });
const byFollow = z.object({ followId: DeployLogFollowIdSchema });
const byCiPlan = z.object({ planId: DeployRecordIdSchema });
const onCi = { ...onServer, provider: DeployCiProviderSchema.optional() };
const logChunk = (maxBytes: number) =>
  z.object({
    text: utf8Text(maxBytes, 'A log chunk'),
    nextOffset: z.number().int().nonnegative(),
    complete: z.boolean(),
  });

export const DEPLOY_RUNS_PAGE_MAX = 200;
export const DEPLOY_RECENT_RUNS_MAX = 20;

export const DEPLOY_METHODS = {
  // state 'absent': no `deploy` key; 'invalid': it doesn't validate, and `error` names the first problem's path.
  'deploy.recipe.get': method(
    z.object(project),
    z.object({
      section: DeployProjectSectionSchema.nullable(),
      state: z.enum(['ok', 'absent', 'invalid']),
      error: z.object({ path: z.string(), message: z.string() }).nullable(),
    }),
    '15.3',
  ),
  // From the detected facts only: no network, nothing written.
  'deploy.recipe.suggest': method(z.object(project), DeployProjectSectionSchema, '15.3'),
  // Writes the `deploy` key with the core's key-preserving rewrite. A Project without a project file needs
  // projects.writeFile first (INVALID_INPUT `noProjectFile`; PROJECT_FILE_INVALID for a file that doesn't parse), as
  // code.environments.save does. Saving asks nothing, but a changed recipe needs deploy.recipe.approve again.
  'deploy.recipe.save': method(
    z.object({ ...project, section: DeployProjectSectionSchema }),
    VoidResult,
    '15.3',
  ),
  // Review of #147 (security, part of D3): nothing in a recipe runs on a Server until main's "Run a program?" box has
  // approved the exact command list for that Project environment on this machine (main.confirmProgram, use
  // `deployRecipe`). The core resolves the recipe as it will run, asks, and remembers the approval per environment
  // and recipe hash. PROMPT_CANCELLED when the user declines; DEPLOY_TARGET_INVALID for any other target problem. A
  // recipe with no command lines (only the built-in steps) has nothing to approve, and never asks.
  'deploy.recipe.approve': method(z.object(environment), VoidResult, '15.3'),
  'deploy.targets.list': method(z.object(project), z.array(DeployTargetSchema), '15.3'),
  // Read-only checks on the server; DEPLOY_TARGET_INVALID when the environment can't reach one.
  'deploy.inspect': method(z.object(onServer), z.array(DeployCheckSchema), '15.3'),
  // Starts the prepare stage (or, for the script strategy, builds the plan straight away). `ref` defaults to the
  // environment's branch. DEPLOY_TARGET_INVALID `recipeNotApproved` until deploy.recipe.approve; DEPLOY_LOCKED when
  // another deploy holds the server lock.
  'deploy.start': method(z.object({ ...environment, ref: DeployRefSchema.optional() }), started, '15.3'),
  // Builds the rollback's plan straight away; it runs after deploy.approve, like a deploy. Exactly one of: `releaseId`
  // (that release, on one Server); `undoDeployId`, every Server back to its release from before that deploy (Roll back
  // all); `toDeployId`, every Server to its release from that deploy (deploy Phase 2 plan §3.7).
  'deploy.rollback': method(
    z
      .object({
        ...environment,
        releaseId: DeployReleaseIdSchema.optional(),
        undoDeployId: DeployIdSchema.optional(),
        toDeployId: DeployIdSchema.optional(),
      })
      .refine(
        (params) =>
          [params.releaseId, params.undoDeployId, params.toDeployId].filter((value) => value !== undefined)
            .length === 1,
        'Roll back to a release, undo a deploy, or return to one: exactly one',
      ),
    started,
    '15.3',
  ),
  // Walks the `deploy` rung for the plan the user saw, deploys and rollbacks alike: `planHash` is that plan's `hash`.
  // PREVIEW_REQUIRED (`mismatch`) when the plan has changed since, (`expired`) past its expiresAt; INVALID_INPUT
  // `notWaiting` for a run that isn't waiting. Then activation runs. `overrideReason` (WP 15.8): why the user deploys
  // past an unmet `required` release gate, recorded in the timeline; INVALID_INPUT `overrideReasonRequired` without it.
  'deploy.approve': method(
    z.object({
      deployId: DeployIdSchema,
      planHash: Sha256HexSchema,
      overrideReason: z
        .string()
        .min(1)
        .max(500)
        .refine((reason) => !hasControl(reason), 'One line of text')
        .optional(),
    }),
    z.object({ approvalId: z.string() }),
    '15.3',
  ),
  // A plan past expiresAt: re-checks the prepared release, previews migrations again and registers the new hash.
  'deploy.refreshPlan': method(byDeploy, DeployPlanSchema, '15.3'),
  // Stops either stage; a run in awaitingApproval is discarded.
  'deploy.cancel': method(byDeploy, VoidResult, '15.3'),
  // Local runs, newest first; `nextCursor` is the `cursor` of the following page.
  'deploy.runs.list': method(
    z.object({
      ...project,
      environmentKey: EnvironmentKeySchema.optional(),
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(DEPLOY_RUNS_PAGE_MAX).default(50),
    }),
    z.object({ runs: z.array(DeployRunSummarySchema), nextCursor: z.string().nullable() }),
    '15.3',
  ),
  // Re-attaches a detached run first.
  'deploy.runs.get': method(byDeploy, DeployRunSchema, '15.3'),
  // Routes the run's output and step events to the calling window.
  'deploy.runs.watch': method(byDeploy, VoidResult, '15.3'),
  'deploy.runs.unwatch': method(byDeploy, VoidResult, '15.3'),
  // The full log from the server, at most DEPLOY_LOG_CHUNK_MAX_BYTES a call. It is masked on the server and by the
  // core's redactor, but it is the server's own output and may still hold a secret: show it, never log it.
  'deploy.runs.log': method(
    z.object({
      deployId: DeployIdSchema,
      offset: z.number().int().nonnegative(),
      serverId: serverId.optional(),
    }),
    logChunk(DEPLOY_LOG_CHUNK_MAX_BYTES),
    '15.3',
  ),
  // Home's Recent deploys (deploy Phase 2 plan §3.9): this machine's newest runs across Projects.
  'deploy.runs.recent': method(
    z.object({ limit: z.number().int().min(1).max(DEPLOY_RECENT_RUNS_MAX).default(5) }),
    z.object({ runs: z.array(DeployRunSummarySchema).max(DEPLOY_RECENT_RUNS_MAX) }),
    '15.9',
  ),
  // Read from the server: the live release, its releases (newest first) and its history from every machine (newest
  // first). `truncated` says the server had more.
  'deploy.releases.list': method(
    z.object(onServer),
    z.object({
      current: z.string().nullable(),
      releases: boundedList(DeployReleaseSchema, DEPLOY_RELEASES_MAX),
      history: boundedList(DeployHistoryEntrySchema, DEPLOY_HISTORY_MAX),
    }),
    '15.3',
  ),
  // Read-only (UI-8): the commits on the environment's branch, in this machine's Project folder, that aren't live on
  // its Server yet, each with the migrations it adds and whether one looks destructive. Reads the Server's live release
  // as deploy.releases.list does, and runs no recipe line. INVALID_INPUT `noReleases` for the script strategy.
  'deploy.pending': method(z.object(onServer), DeployPendingSchema, '15.3'),
  // `deployId` must name the lock's owner, and the lock must be breakable; walks the `write` rung, with the lock's
  // details as its preview.
  'deploy.lock.break': method(z.object({ ...onServer, deployId: DeployIdSchema }), VoidResult, '15.3'),

  // ── The .env keys and the deploy key (deploy Phase 2 plan §3.6) ──────────────────────────────────────────────
  // Names and emptiness only, parsed on the Server; values never leave it. NOT_FOUND `envMissing` is never raised
  // here: a missing file is `exists: false`.
  'deploy.env.keys': method(z.object(onServer), DeployEnvKeysSchema, '15.10'),
  // Walks the `write` rung (the summary names the keys only), then sends the values on the script's stdin. Answers
  // nothing, and no error names a value: INVALID_INPUT `unsupportedEnvValue` names the key.
  'deploy.env.set': method(z.object({ ...onServer, changes: DeployEnvChangesSchema }), VoidResult, '15.10'),
  // The keys whose values differ from the snapshot of the release that was live before the run, by name.
  'deploy.env.changedSince': method(
    z.object({ deployId: DeployIdSchema, serverId: serverId.optional() }),
    DeployEnvChangedSinceSchema,
    '15.10',
  ),
  'deploy.repoKey.get': method(z.object(onServer), DeployRepoKeyStateSchema, '15.10'),
  // Walks the `write` rung, runs ssh-keygen on the Server and answers the public half; INVALID_INPUT `repoKeyExists`.
  'deploy.repoKey.create': method(z.object(onServer), DeployRepoKeySchema, '15.10'),
  // Walks the `write` rung, scans the git host again and appends only the key with the fingerprint the user saw;
  // INVALID_INPUT `hostKeyChanged` when it changed between the two scans.
  'deploy.repoKey.trustHost': method(
    z.object({ ...onServer, fingerprint: DeploySshFingerprintSchema }),
    VoidResult,
    '15.10',
  ),

  // ── The Server page (deploy Phase 2 plan §3.1–§3.5) ──────────────────────────────────────────────────────────
  'deploy.servers.probe': method(z.object({ serverId }), ServerProbeSchema, '15.11'),
  'deploy.servers.state': method(z.object({ serverId }), ServerManagedStateSchema, '15.11'),
  // Reads the Server, renders and diffs, and registers the change set as the approval's preview. INVALID_INPUT
  // `sudoRequired` before anything else without root or passwordless sudo; `firewallLockout` (with the address and
  // port) for a rule set that wouldn't keep this machine's SSH session reachable; `provisionOnly` for a `provision`
  // step, which only deploy.provision.plan plans (deploy Phase 3, review of #315).
  'deploy.changes.plan': method(
    z.object({ serverId, request: ServerChangeRequestSchema }),
    ServerChangeSetSchema,
    '15.11',
  ),
  // Walks the change set's rung for the change set the user saw (`hash`; PREVIEW_REQUIRED `mismatch` or `expired`),
  // then starts the job on the Server.
  'deploy.changes.apply': method(
    z.object({ changeSetId: DeployRecordIdSchema, hash: Sha256HexSchema }),
    z.object({ jobId: ServerJobIdSchema }),
    '15.11',
  ),
  'deploy.changes.discard': method(z.object({ changeSetId: DeployRecordIdSchema }), VoidResult, '15.11'),
  // The Server's jobs from every Project, newest first.
  'deploy.jobs.list': method(
    z.object({
      serverId,
      cursor: DeployRecordIdSchema.optional(),
      limit: z.number().int().min(1).max(SERVER_JOBS_PAGE_MAX).default(50),
    }),
    z.object({
      jobs: z.array(ServerJobSummarySchema).max(SERVER_JOBS_PAGE_MAX),
      nextCursor: DeployRecordIdSchema.nullable(),
    }),
    '15.11',
  ),
  // Re-attaches a detached job first.
  'deploy.jobs.get': method(byJob, ServerJobSchema, '15.11'),
  'deploy.jobs.watch': method(byJob, VoidResult, '15.11'),
  'deploy.jobs.unwatch': method(byJob, VoidResult, '15.11'),
  // Allowed at any time: before `files` it changes nothing; after, the job restores the backups, reloads and ends
  // `cancelled`, reverted. INVALID_INPUT `alreadyFinished` for a finished job.
  'deploy.jobs.cancel': method(byJob, VoidResult, '15.11'),
  // Redacted by the core, but the server's own output: show it, never log it.
  'deploy.jobs.log': method(
    z.object({ jobId: ServerJobIdSchema, offset: z.number().int().nonnegative() }),
    logChunk(SERVER_JOB_LOG_CHUNK_MAX_BYTES),
    '15.11',
  ),

  // ── Provisioning (deploy Phase 3 plan §3.1–§3.3) ──────────────────────────────────────────────────────────────
  // Read-only: the preconditions, the provisioning login's public keys, the profile the Server records, and facts.
  'deploy.provision.check': method(z.object({ serverId }), ProvisionCheckSchema, '15.18'),
  // Checks every module and plans its change sets over one session, then registers the plan as the approval's
  // preview. INVALID_INPUT for a failed precondition (`unsupportedOs`, `noSystemd`, `noApt`, `sudoRequired`,
  // `keyLoginRequired`) or a profile value the Server can't take (`rootLoginInUse`, `noAuthorizedKeys`,
  // `deployUserSystem`, `swapUnsupported`, `timezoneUnknown`, `phpUnavailable`). `context` must be a Project
  // environment linked to this Server or to another record of the same machine.
  'deploy.provision.plan': method(
    z.object({ serverId, profile: ProvisionProfileSchema, context: ProvisionContextSchema.optional() }),
    ProvisionPlanSchema,
    '15.18',
  ),
  // Walks the `provision` rung for the plan the user saw (`hash`; PREVIEW_REQUIRED `mismatch` or `expired`), then
  // starts the run. INVALID_INPUT `provisionRunning` while this machine already provisions that Server.
  'deploy.provision.apply': method(
    z.object({ planId: DeployRecordIdSchema, hash: Sha256HexSchema }),
    z.object({ provisionId: ProvisionIdSchema }),
    '15.18',
  ),
  'deploy.provision.discard': method(z.object({ planId: DeployRecordIdSchema }), VoidResult, '15.18'),
  // Read-only, as deploy.openServer's link calls it (review of #315): it follows the run's current job again, as
  // deploy.jobs.get does, and never starts the next one. A run this core lost reads `detached`.
  'deploy.provision.get': method(byProvision, ProvisionRunSchema, '15.18'),
  // An explicit Continue for a `detached` run: plans each module still to run again (one now in place is skipped),
  // then applies what the approval covered. It never approves anything. INVALID_INPUT `alreadyFinished` for a
  // finished run, `notWaiting` for one that isn't detached; a change set that differs from the approved one stops the
  // run (`changedSincePlan`).
  'deploy.provision.resume': method(byProvision, ProvisionRunSchema, '15.18'),
  // The Server's provisioning runs from this machine, newest first.
  'deploy.provision.list': method(
    z.object({
      serverId,
      cursor: DeployRecordIdSchema.optional(),
      limit: z.number().int().min(1).max(PROVISION_RUNS_PAGE_MAX).default(20),
    }),
    z.object({
      runs: z.array(ProvisionRunSummarySchema).max(PROVISION_RUNS_PAGE_MAX),
      nextCursor: DeployRecordIdSchema.nullable(),
    }),
    '15.18',
  ),
  // Cancels the current module's job (deploy.jobs.cancel's rules) and ends the run `cancelled`; the modules before it
  // stay applied. INVALID_INPUT `alreadyFinished` for a finished run.
  'deploy.provision.cancel': method(byProvision, VoidResult, '15.18'),

  // ── Smoke checks (deploy Phase 4 plan §3.1) ──────────────────────────────────────────────────────────────────────
  // Runs the recipe's checks against the deploy's environment, one at a time (30 s each, 3 minutes in all), and never
  // rolls back. INVALID_INPUT `notCurrent` unless the deploy's release is live, `noSmokeChecks` for a recipe without
  // any; DEPLOY_TARGET_INVALID `recipeNotApproved` until main approved the checks with the recipe.
  'deploy.smoke.run': method(
    z.object({ deployId: DeployIdSchema }),
    z.object({ smokeRunId: SmokeRunIdSchema }),
    '15.22',
  ),
  'deploy.smoke.get': method(bySmokeRun, SmokeRunSchema, '15.22'),
  // The environment's runs, newest first: the last SMOKE_RUNS_KEPT.
  'deploy.smoke.list': method(
    z.object(environment),
    z.object({ runs: z.array(SmokeRunSummarySchema).max(SMOKE_RUNS_KEPT) }),
    '15.22',
  ),

  // ── Logs (deploy Phase 4 plan §3.2) ──────────────────────────────────────────────────────────────────────────────
  // The environment's sources and whether each can be read; nothing is read yet.
  'deploy.logs.sources': method(
    z.object(onServer),
    z.object({ sources: z.array(DeployLogSourceSchema).max(DEPLOY_LOG_SOURCES_MAX) }),
    '15.23',
  ),
  // The lines before byte `before` (absent: the end), at most DEPLOY_LOG_READ_MAX_BYTES. INVALID_INPUT
  // `sourceUnavailable` for a source that can't be read. Masked on the Server and redacted by the core, but the
  // Server's own text: show it, never log it.
  'deploy.logs.read': method(
    z.object({
      ...onServer,
      source: DeployLogSourceIdSchema,
      before: z.number().int().nonnegative().optional(),
    }),
    DeployLogReadSchema,
    '15.23',
  ),
  // New lines go to the calling window as deploy.logs.lines until unfollow, the window closes, or the follow's time
  // runs out. INVALID_INPUT `followLimit` past DEPLOY_LOG_FOLLOWS_MAX.
  'deploy.logs.follow': method(
    z.object({ ...onServer, source: DeployLogSourceIdSchema }),
    z.object({ followId: DeployLogFollowIdSchema }),
    '15.23',
  ),
  'deploy.logs.unfollow': method(byFollow, VoidResult, '15.23'),

  // ── The audit (deploy Phase 4 plan §3.3) ─────────────────────────────────────────────────────────────────────────
  // Read-only; it changes nothing on the Server, and keeps the result as the Server's last audit.
  'deploy.audit.run': method(z.object({ serverId }), ServerAuditSchema, '15.24'),
  'deploy.audit.last': method(z.object({ serverId }), ServerAuditSchema.nullable(), '15.24'),

  // ── Backup and heartbeat timers (deploy Phase 4 plan §3.4, §3.5): their change sets are deploy.changes.* ─────────
  'deploy.backups.list': method(
    z.object({ serverId }),
    z.object({ backups: z.array(ServerBackupSchema).max(BACKUPS_MAX) }),
    '15.25',
  ),
  // 2.67.0 (WP 15.28): a dump, copied as it is (gzip) to the file the user picked in main's save dialog, which the core
  // writes only with that pick's grant. Root reads the dump on the Server; nothing else of it is kept.
  'deploy.backups.download': method(
    z.object({
      serverId,
      slug: BackupSlugSchema,
      dump: BackupDumpNameSchema,
      beforeRestore: z.boolean().default(false),
      path: LocalAbsolutePathSchema.max(4096).regex(/\.gz$/i, 'The file must end in .gz'),
    }),
    z.object({ bytes: z.number().int().nonnegative() }),
    '15.28',
  ),
  'deploy.heartbeats.list': method(
    z.object({ serverId }),
    z.object({ heartbeats: z.array(ServerHeartbeatSchema).max(HEARTBEATS_MAX) }),
    '15.25',
  ),
  // Write-only: the core encrypts the URL and answers nothing; a heartbeat change set then writes it on the Server.
  // The change set's hash binds a salted digest of the URL at plan time, so the URL the user approved is the one
  // written: a setUrl after the plan makes its apply PREVIEW_REQUIRED `mismatch`. The core forgets the URL once the
  // heartbeat's `remove` job succeeds (2.41.0, the review of #416); a failed remove keeps it, as the Server still pings.
  'deploy.heartbeats.setUrl': method(
    withHeartbeatUrl({ serverId, slug: BackupSlugSchema }),
    VoidResult,
    '15.25',
  ),

  // ── Push-to-deploy (deploy Phase 4 plan §3.6) ────────────────────────────────────────────────────────────────────
  // `provider` (2.69.0): the CI the workflow is for, GitHub when left out.
  'deploy.ci.status': method(z.object(onCi), DeployCiStatusSchema, '15.26'),
  // Renders the script, the key line (a new pair for install and rotate, held in core memory only) and the workflow,
  // and registers them as the approval's preview. INVALID_INPUT `ciNeedsDirectSsh` behind a jump host the CI can't
  // take. 2.69.0: for every Server of the environment and every jump host login on their routes, one key for all.
  'deploy.ci.plan': method(z.object({ ...onCi, action: DeployCiActionSchema }), DeployCiPlanSchema, '15.26'),
  // Walks the `deploy` rung for the plan the user saw (`hash`; PREVIEW_REQUIRED `mismatch` or `expired`), writes the
  // script and the key line, hands the private key to main.copySecret and drops it. Each apply leaves a `ciKey`
  // timeline entry (DeployCiTimelineData, 2.41.0).
  'deploy.ci.apply': method(
    z.object({ planId: DeployRecordIdSchema, hash: Sha256HexSchema }),
    DeployCiApplyResultSchema,
    '15.26',
  ),
  'deploy.ci.discard': method(byCiPlan, VoidResult, '15.26'),
  // Writes the workflow file into the Project folder, on the user's press only: INVALID_INPUT `ciNotInstalled` before
  // the key is on the Server, `workflowForeign` over a file {brand} didn't write. The user commits it. `hash` is the
  // text the user saw (DeployCiStatus.workflow.hash, or the plan's workflow): PREVIEW_REQUIRED `mismatch` when the
  // render differs now.
  'deploy.ci.writeWorkflow': method(
    z.object({ ...onCi, hash: Sha256HexSchema }),
    z.object({ path: DeployCiWorkflowPathSchema }),
    '15.26',
  ),
} as const;
