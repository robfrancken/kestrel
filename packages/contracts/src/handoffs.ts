import { z } from 'zod';

import { FINDING_ID_PATTERN } from './applets/review/findings';
import { GitRefNameSchema, GitShaSchema } from './applets/review/repos';
import { BranchNameSchema, BranchPullRequestSchema } from './applets/sites/branches';
import { SiteImageDigestSchema, SiteImageReferenceSchema } from './oci-image';
import { SITE_VIEW_TABS } from './applets/sites/sites';
import { DeployRefSchema } from './applets/deploy/recipe';
import { ProvisionModuleIdSchema } from './applets/deploy/provision';
import { DeployIdSchema } from './applets/deploy/runs';
import { MONITOR_SERVER_TABS, MonitorIdSchema } from './applets/monitor/servers';
import { EnvironmentKeySchema } from './projects';
import { ObjectRefSchema } from './objects';
import { SafetyReasonSchema } from './safety';
import { SNAPSHOT_ID_PATTERN, SNAPSHOT_TABLES_MAX } from './snapshots';
import { hasControl } from './text';
import { TimelineFilterSchema } from './timeline';
import { CellValueSchema } from './values';

// Suite principles and shell design §5.1 and §5.3: the hand-off commands that carry context between applets, and
// their payloads. beyond spec §9: the catalogue with payload schemas lives here because links are "validated against
// the command's argument schema" (§5.2) and only contracts have zod. A hand-off arrives pre-filled and never executes on arrival. F4 (WP 11.4) registers them as
// commands; each applet's own spec builds its side. Payloads carry ids that resolve through the recipient's own
// configuration, never secrets.

/** What a hand-off command runs with. Ids resolve through the recipient's own configuration; none are secrets. */
export interface HandoffEnvelope<P = unknown> {
  projectId?: string;
  environmentKey?: string;
  targetId?: string;
  payload: P;
}

export interface HandoffSpec {
  commandId: string;
  applet: string; // the receiving applet id, or 'shell'
  workflows: readonly number[]; // §5.3 rows; [] for shell-only commands
  link: boolean; // on the link allowlist (§5.2)
  target: { applet: string; kind: string } | null; // the Project link kind the receiver resolves targetId from
  // 2.51.0: the payload key that names the target itself; a link whose payload has it skips the target step, and the
  // receiver checks that what it names is in the envelope's Project environment.
  payloadTarget: string | null;
  payload: z.ZodType; // always strict
  provisional: boolean; // its applet's own spec may still change it (in its contract PR)
}

/** The envelope around a command's payload schema: the ids are optional, nothing else is allowed. */
export const HandoffEnvelopeSchema = <P extends z.ZodType>(payload: P) =>
  z.strictObject({
    projectId: z.string().optional(),
    environmentKey: EnvironmentKeySchema.optional(),
    targetId: z.string().optional(),
    payload,
  });

const MIB = 1024 * 1024;
const id = z.string().min(1).max(256);
const sql = z.string().max(MIB);
const bindings = z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).max(1000);
const table = z.strictObject(ObjectRefSchema.shape);
const cells = z.record(z.string(), CellValueSchema);
const connectionTarget = { applet: 'database', kind: 'connection' };
const siteTarget = { applet: 'sites', kind: 'site' };
const siteId = z.string().min(1).max(64);

/** One catalogue entry; the receiving applet is the command id's namespace. */
function handoff(
  commandId: string,
  options: Pick<HandoffSpec, 'workflows' | 'link'> & {
    payload: z.ZodType;
    target?: HandoffSpec['target'];
    payloadTarget?: string;
    provisional?: boolean;
  },
): HandoffSpec {
  return Object.freeze({
    commandId,
    applet: commandId.slice(0, commandId.indexOf('.')),
    workflows: Object.freeze([...options.workflows]),
    link: options.link,
    target: options.target ?? null,
    payloadTarget: options.payloadTarget ?? null,
    payload: options.payload,
    provisional: options.provisional ?? false,
  });
}

// `provisional` marks entries whose applet has no spec yet (coordinator decision 7): the maintainer may strike or
// reshape them, and the owning applet's contract PR finalises them. Commands that take a local path, or act on a
// run or a job, are never on the link allowlist.
const ENTRIES: readonly HandoffSpec[] = [
  handoff('database.openSqlWithPlan', {
    workflows: [1],
    link: true,
    target: connectionTarget,
    payload: z.strictObject({ sql, bindings, mode: z.literal('plan') }),
  }),
  handoff('database.openSqlAtError', {
    workflows: [2],
    link: true,
    target: connectionTarget,
    payload: z.strictObject({
      sql,
      bindings,
      // Editor coordinates: 1-based line and column.
      position: z
        .strictObject({
          offset: z.number().int().nonnegative(),
          line: z.number().int().min(1),
          column: z.number().int().min(1),
        })
        .nullable(),
    }),
  }),
  // Query lens §4: the captured query at `queryIndex` of the run.
  handoff('code.explainInDatabase', {
    workflows: [1],
    link: false,
    payload: z.strictObject({ runId: id, queryIndex: z.number().int().nonnegative() }),
  }),
  handoff('code.openFailingSql', { workflows: [2], link: false, payload: z.strictObject({ runId: id }) }),
  handoff('code.newScratchpad', {
    workflows: [3, 4, 9],
    link: true,
    payload: z.strictObject({
      code: z.string().max(MIB).optional(),
      level: z.enum(['readOnly', 'dryRun', 'write']).optional(),
      name: z.string().min(1).max(200).optional(),
      // Local sites design §6.3 (2.28.0): "Tinker here" on a branch site runs in that site's folder with its PHP.
      siteId: siteId.optional(),
    }),
  }),
  handoff('database.inspectRowAsModel', {
    workflows: [3],
    link: false,
    payload: z.strictObject({ table, key: cells }),
  }),
  handoff('database.fixThroughApp', {
    workflows: [4],
    link: false,
    payload: z.strictObject({ table, where: sql, changes: cells }),
  }),
  // A local path: never from a link. Opens Add site, pre-filled with the folder (local sites design §4.6).
  handoff('sites.openProject', {
    workflows: [5],
    link: false,
    payload: z.strictObject({ rootPath: z.string().min(1) }),
  }),
  // 2.84.0: {applet.database}'s connection form, filled from the root `.env` of the envelope's Project
  // (connections.fromEnv { projectId }), from the Project page's `.env` notice. Nothing runs or saves on arrival, and it
  // isn't a link: it reads a local file. Without the envelope's projectId it does nothing.
  handoff('database.createConnectionFromEnv', {
    workflows: [5],
    link: false,
    payload: z.strictObject({}),
  }),
  handoff('sites.openRequest', {
    workflows: [6],
    link: true,
    payload: z.strictObject({ requestId: id }),
  }),
  // A pull request's URL, or its number as text with the envelope's projectId (parsePullText). Opens the pull
  // request's panel; it starts no session and no run (review design §3.9). 2.74.0: `target: 'image'` (a link for
  // designers) offers Run image first, for the image CI built from the head; it still starts nothing.
  handoff('review.testPullRequest', {
    workflows: [7],
    link: true,
    payload: z.strictObject({ pr: z.string().min(1).max(2048), target: z.literal('image').optional() }),
  }),
  // Opens the Run branch dialog with its plan; the user presses Run (local sites design §9). A pull request's run
  // carries its ref (refs/pull/<n>/head) and the pull request, so the plan can warn about a fork (review design §3.4).
  handoff('sites.runBranch', {
    workflows: [7],
    link: true,
    payload: z.strictObject({
      branch: BranchNameSchema,
      remoteRef: BranchNameSchema.optional(),
      pullRequest: BranchPullRequestSchema.optional(),
    }),
  }),
  // 2.73.0: opens the Run image dialog with its plan for a pull request's image, by digest only (images.ts); the user
  // presses Run. The envelope's projectId is the Project it runs in. Nothing runs on arrival.
  handoff('sites.runImage', {
    workflows: [7],
    link: true,
    payload: z.strictObject({
      reference: SiteImageReferenceSchema,
      digest: SiteImageDigestSchema,
      pullRequest: BranchPullRequestSchema.optional(),
    }),
  }),
  // The site's view; targetId is a site id: a main site's sites/site link, or the branch site a run returned. 2.51.0:
  // `siteId` names a site of the envelope's Project environment instead (a branch site, which no link names), so a
  // link with it skips the sites/site step; `tab` is the view's tab. A site outside that environment is refused, like
  // an unknown one.
  handoff('sites.openSite', {
    workflows: [7],
    link: true,
    target: siteTarget,
    payloadTarget: 'siteId',
    payload: z.strictObject({ siteId: siteId.optional(), tab: z.enum(SITE_VIEW_TABS).optional() }),
  }),
  // The reset dialog for the branch site a run returned (Phase 2); sites asks its own confirmation. Destructive, so
  // never from a link.
  handoff('sites.resetBranchDatabase', {
    workflows: [7],
    link: false,
    payload: z.strictObject({ siteId: id }),
  }),
  // WP 14.14a (2.35.0): final. It opens a finding's pieces in their applets (the request in sites, the step diff in
  // database), so it stays off the link allowlist: a link from outside never opens what a finding holds.
  handoff('review.openFinding', {
    workflows: [7],
    link: false,
    payload: z.strictObject({ findingId: z.string().regex(FINDING_ID_PATTERN) }),
  }),
  // Deploy applet design §3.10: opens the run's plan at its migrations.
  handoff('deploy.previewMigrations', {
    workflows: [8],
    link: true,
    payload: z.strictObject({ deployId: DeployIdSchema }),
  }),
  // Deploy Phase 2 plan §1.2 edit 6: final, and not a link. It carries SQL, and a link must never put SQL on screen under
  // "This SQL runs on deploy": the link form is deploy.previewMigrations.
  handoff('database.openSqlReview', {
    workflows: [8],
    link: false,
    target: connectionTarget,
    payload: z.strictObject({
      sql,
      flags: z
        .array(z.strictObject({ statement: z.number().int().nonnegative(), reason: SafetyReasonSchema }))
        .max(1000),
    }),
  }),
  // Two environment keys of the Project.
  handoff('database.compareSchemas', {
    workflows: [8],
    link: true,
    provisional: true,
    payload: z.strictObject({ environments: z.tuple([EnvironmentKeySchema, EnvironmentKeySchema]) }),
  }),
  // Opens the run at its failing step; it reads the run, it never acts on it.
  handoff('deploy.openFailedDeploy', {
    workflows: [9],
    link: true,
    payload: z.strictObject({ deployId: DeployIdSchema }),
  }),
  handoff('database.openConnection', {
    workflows: [9],
    link: true,
    target: connectionTarget,
    // Local sites design §9.4 (2.28.0): open the connection on this database (a branch site's).
    payload: z.strictObject({
      database: z
        .string()
        .min(1)
        .max(128)
        .refine((database) => !hasControl(database), 'No control characters')
        .optional(),
    }),
  }),
  // Deploy applet design §3.6 and §3.10: the envelope's environment, with the Deploy sheet pre-filled (`review`'s
  // "Deploy this" passes the signed-off SHA). It never starts a deploy.
  handoff('deploy.deploy', {
    workflows: [10],
    link: true,
    payload: z.strictObject({ ref: DeployRefSchema.optional() }),
  }),
  // Opens a run (notifications link here).
  handoff('deploy.openDeploy', {
    workflows: [],
    link: true,
    payload: z.strictObject({ deployId: DeployIdSchema }),
  }),
  // Deploy Phase 2 plan §3.8: opens the Server page, at a job when given (job notifications link here). It reads the
  // job, it never acts on it. Deploy Phase 3 plan §3.3: or at a provisioning run, which it never continues by itself.
  // Monitor applet design §4.14 (2.58.0): `fix` opens the Provision tab with that module's fields set, as the audit's
  // Fix does; it applies nothing.
  handoff('deploy.openServer', {
    workflows: [],
    link: true,
    payload: z.strictObject({
      serverId: id,
      jobId: DeployIdSchema.optional(),
      provisionId: DeployIdSchema.optional(),
      fix: ProvisionModuleIdSchema.optional(),
    }),
  }),
  // Deploy Phase 4 plan §3.1.2 (2.36.0): opens the deploy's smoke checks with their Run button, and runs nothing on
  // arrival, so a link may open it, as deploy.openDeploy.
  handoff('deploy.runSmokeChecks', {
    workflows: [10],
    link: true,
    payload: z.strictObject({ deployId: DeployIdSchema }),
  }),
  // Review Phase 2 plan §3.8 and §6.6: the approval view for a commit or a branch (deploy's plan row, a merge
  // notification). It reads only. `sha` wins when both are given.
  handoff('review.approvalFor', {
    workflows: [10],
    link: true,
    payload: z
      .strictObject({
        branch: GitRefNameSchema.optional(),
        sha: GitShaSchema.optional(),
        // Review Phase 3 plan §3.4: the commit live on the environment; the view lists the range's pull requests.
        since: GitShaSchema.nullable().optional(),
      })
      .refine((payload) => payload.branch !== undefined || payload.sha !== undefined, 'Give branch or sha'),
  }),
  // Capture and snapshot design §10.2 and §16.4 (2.34.0): the envelope's Project; opens database's clone dialog with
  // the plan, masked by the project file's rules (§13). It never runs on arrival.
  handoff('database.cloneTables', {
    workflows: [11],
    link: false,
    payload: z.strictObject({
      fromEnv: EnvironmentKeySchema,
      toEnv: EnvironmentKeySchema,
      tables: z.array(z.string().min(1).max(256)).min(1).max(SNAPSHOT_TABLES_MAX),
      masking: z.literal('project'),
    }),
  }),
  // §14 and §16.4: database's diff view of a step diff, which review's finding and sites' snapshot list open.
  handoff('database.openSnapshotDiff', {
    workflows: [7],
    link: false,
    payload: z.strictObject({ diffId: z.string().regex(SNAPSHOT_ID_PATTERN) }),
  }),
  // §5.3's environmentKey is the envelope's.
  handoff('sites.compareEnvironment', {
    workflows: [12],
    link: true,
    payload: z.strictObject({}),
  }),
  // Server observability (2.64.0): a database service the monitor finds on a server opens {applet.database}'s Server
  // activity on the connection linked to the same Project environment; with none, the new-connection form opens,
  // empty. Neither runs anything on arrival: the monitor never runs SQL.
  handoff('database.openServerActivity', {
    workflows: [],
    link: true,
    target: connectionTarget,
    payload: z.strictObject({}),
  }),
  handoff('database.newConnection', {
    workflows: [],
    link: true,
    payload: z.strictObject({}),
  }),
  // B7 (2.72.0; WP 13.23): {applet.database}'s connection form, filled from the site's `.env` (connections.fromEnv),
  // from a site's page or its Project environment's. It never saves on arrival, and isn't a link: it reads a local file.
  handoff('database.connectionFromEnv', {
    workflows: [],
    link: false,
    target: siteTarget,
    payload: z.strictObject({}),
  }),
  // Monitor applet design §4.13 (2.58.0): a watched server's page at a tab, an alert (notifications link here) and an
  // error group. None of them acts on arrival: a check, a snooze or a status change waits for the user.
  handoff('monitor.openServer', {
    workflows: [],
    link: true,
    payload: z.strictObject({
      serverId: MonitorIdSchema,
      tab: z.enum(MONITOR_SERVER_TABS).optional(),
    }),
  }),
  handoff('monitor.openAlert', {
    workflows: [],
    link: true,
    payload: z.strictObject({ alertId: MonitorIdSchema }),
  }),
  handoff('monitor.openErrorGroup', {
    workflows: [],
    link: true,
    payload: z.strictObject({ groupId: MonitorIdSchema }),
  }),
  // Monitor applet design §4.13 Phase 2 (2.59.0): a vulnerability finding, and the envelope's Project's dependencies.
  // Neither acts on arrival.
  handoff('monitor.openVulnerability', {
    workflows: [],
    link: true,
    payload: z.strictObject({ findingId: MonitorIdSchema }),
  }),
  handoff('monitor.openDependencies', {
    workflows: [],
    link: true,
    payload: z.strictObject({}),
  }),
  // The user's editor command (setting shell.editorCommand); a local path, so never from a link.
  handoff('shell.openInEditor', {
    workflows: [9],
    link: false,
    payload: z.strictObject({
      path: z.string().min(1),
      line: z.number().int().min(1).optional(),
      column: z.number().int().min(1).optional(),
      remoteRoot: z.string().min(1).optional(),
    }),
  }),
  // The Project is the envelope's projectId.
  handoff('shell.openTimeline', {
    workflows: [],
    link: true,
    payload: z.strictObject({ filter: TimelineFilterSchema.optional() }),
  }),
];

export const HANDOFF_CATALOGUE: Readonly<Record<string, HandoffSpec>> = Object.freeze(
  Object.fromEntries(ENTRIES.map((spec) => [spec.commandId, spec])),
);

/** The catalogue entry for a command id, or null (never an inherited property). */
export function handoffSpec(commandId: string): HandoffSpec | null {
  return Object.hasOwn(HANDOFF_CATALOGUE, commandId) ? (HANDOFF_CATALOGUE[commandId] ?? null) : null;
}
