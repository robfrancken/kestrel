import { z } from 'zod';

import { method, VoidResult } from '#contracts/catalog';
import { EnvironmentKeySchema } from '#contracts/projects';
import { utf8Text } from '#contracts/text';
import { DeployProjectSectionSchema, DeployRefSchema, DeployReleaseIdSchema } from './recipe';
import {
  DEPLOY_LOG_CHUNK_MAX_BYTES,
  DeployIdSchema,
  DeployPlanSchema,
  DeployRunSchema,
  DeployRunSummarySchema,
} from './runs';
import {
  DEPLOY_HISTORY_MAX,
  DeployCheckSchema,
  DeployHistoryEntrySchema,
  DeployReleaseSchema,
  DeployTargetSchema,
} from './targets';

// Deploy applet design §3.8. The core implements every method in WP 15.3 (the runner it drives is WP 15.2); until then
// they reject UNSUPPORTED, so a core without them fails closed.

const project = { projectId: z.string() };
const environment = { projectId: z.string(), environmentKey: EnvironmentKeySchema };
const byDeploy = z.object({ deployId: DeployIdSchema });
const started = z.object({ deployId: DeployIdSchema });

export const DEPLOY_RUNS_PAGE_MAX = 200;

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
  // projects.writeFile first (INVALID_INPUT otherwise; PROJECT_FILE_INVALID for a file that doesn't parse), as
  // code.environments.save does.
  'deploy.recipe.save': method(
    z.object({ ...project, section: DeployProjectSectionSchema }),
    VoidResult,
    '15.3',
  ),
  'deploy.targets.list': method(z.object(project), z.array(DeployTargetSchema), '15.3'),
  // Read-only checks on the server; DEPLOY_TARGET_INVALID when the environment can't reach one.
  'deploy.inspect': method(z.object(environment), z.array(DeployCheckSchema), '15.3'),
  // Starts the prepare stage (or, for the script strategy, builds the plan straight away). `ref` defaults to the
  // environment's branch. DEPLOY_LOCKED when another deploy holds the server lock.
  'deploy.start': method(z.object({ ...environment, ref: DeployRefSchema.optional() }), started, '15.3'),
  'deploy.rollback': method(z.object({ ...environment, releaseId: DeployReleaseIdSchema }), started, '15.3'),
  // Walks the `deploy` rung with the plan's hash; then activation runs. INVALID_INPUT for a run that isn't waiting.
  'deploy.approve': method(byDeploy, z.object({ approvalId: z.string() }), '15.3'),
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
  // The full log from the server, masked, at most DEPLOY_LOG_CHUNK_MAX_BYTES a call.
  'deploy.runs.log': method(
    z.object({ deployId: DeployIdSchema, offset: z.number().int().nonnegative() }),
    z.object({
      text: utf8Text(DEPLOY_LOG_CHUNK_MAX_BYTES, 'A log chunk'),
      nextOffset: z.number().int().nonnegative(),
      complete: z.boolean(),
    }),
    '15.3',
  ),
  // Read from the server: its releases (newest first), the live one, and its history from every machine (newest first,
  // at most DEPLOY_HISTORY_MAX).
  'deploy.releases.list': method(
    z.object(environment),
    z.object({
      current: z.string().nullable(),
      releases: z.array(DeployReleaseSchema),
      history: z.array(DeployHistoryEntrySchema).max(DEPLOY_HISTORY_MAX),
    }),
    '15.3',
  ),
  // `deployId` must name the lock's owner, and the lock must be breakable; walks the `write` rung.
  'deploy.lock.break': method(z.object({ ...environment, deployId: DeployIdSchema }), VoidResult, '15.3'),
} as const;
