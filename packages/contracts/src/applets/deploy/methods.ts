import { z } from 'zod';

import { boundedList } from '#contracts/bounded';
import { method, VoidResult } from '#contracts/catalog';
import { EnvironmentKeySchema } from '#contracts/projects';
import { Sha256HexSchema } from '#contracts/protection';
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
  'deploy.inspect': method(z.object(environment), z.array(DeployCheckSchema), '15.3'),
  // Starts the prepare stage (or, for the script strategy, builds the plan straight away). `ref` defaults to the
  // environment's branch. DEPLOY_TARGET_INVALID `recipeNotApproved` until deploy.recipe.approve; DEPLOY_LOCKED when
  // another deploy holds the server lock.
  'deploy.start': method(z.object({ ...environment, ref: DeployRefSchema.optional() }), started, '15.3'),
  // Builds the rollback's plan straight away; it runs after deploy.approve, like a deploy.
  'deploy.rollback': method(z.object({ ...environment, releaseId: DeployReleaseIdSchema }), started, '15.3'),
  // Walks the `deploy` rung for the plan the user saw, deploys and rollbacks alike: `planHash` is that plan's `hash`.
  // PREVIEW_REQUIRED (`mismatch`) when the plan has changed since, (`expired`) past its expiresAt; INVALID_INPUT
  // `notWaiting` for a run that isn't waiting. Then activation runs.
  'deploy.approve': method(
    z.object({ deployId: DeployIdSchema, planHash: Sha256HexSchema }),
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
    z.object({ deployId: DeployIdSchema, offset: z.number().int().nonnegative() }),
    z.object({
      text: utf8Text(DEPLOY_LOG_CHUNK_MAX_BYTES, 'A log chunk'),
      nextOffset: z.number().int().nonnegative(),
      complete: z.boolean(),
    }),
    '15.3',
  ),
  // Read from the server: the live release, its releases (newest first) and its history from every machine (newest
  // first). `truncated` says the server had more.
  'deploy.releases.list': method(
    z.object(environment),
    z.object({
      current: z.string().nullable(),
      releases: boundedList(DeployReleaseSchema, DEPLOY_RELEASES_MAX),
      history: boundedList(DeployHistoryEntrySchema, DEPLOY_HISTORY_MAX),
    }),
    '15.3',
  ),
  // `deployId` must name the lock's owner, and the lock must be breakable; walks the `write` rung, with the lock's
  // details as its preview.
  'deploy.lock.break': method(z.object({ ...environment, deployId: DeployIdSchema }), VoidResult, '15.3'),
} as const;
