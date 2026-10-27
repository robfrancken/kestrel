import { z } from 'zod';

import { event } from '#contracts/catalog';
import { utf8Text } from '#contracts/text';
import {
  DeployIdSchema,
  DeployRecordIdSchema,
  DeployRunSummarySchema,
  DeployStepIdSchema,
  DeployStepSchema,
} from './runs';
import {
  SERVER_JOB_OUTPUT_EVENT_MAX_BYTES,
  ServerJobIdSchema,
  ServerJobStepIdSchema,
  ServerJobStepSchema,
  ServerJobSummarySchema,
} from './changes';
import { DeployLogLinesEventSchema } from './logs';
import { ProvisionRunSummarySchema } from './provision';
import { SmokeRunSummarySchema } from './smoke';

// Deploy applet design §3.8: what a run tells the windows. `deploy.run.changed` goes to every window, so each
// sidebar and Activity list stays current (at most 4 a second per run). Output and step changes go to the window
// that started the run and the windows that called deploy.runs.watch (output batched, at most 10 a second). Deploy
// Phase 2 plan §5.3: a run on several Servers names the Server of each output and step event (`serverId`; absent for
// the migrate Server). §5.6: server change jobs follow the same routing. Deploy Phase 3 plan §5.4: a provisioning
// run's state goes to every window; its modules' output is their jobs'. Deploy Phase 4 plan §5.2: a smoke run's state
// goes to every window, and a followed log's lines only to the window that follows it.

/** At most this much output text in one deploy.run.output event. */
export const DEPLOY_OUTPUT_EVENT_MAX_BYTES = 64 * 1024;

export const DEPLOY_EVENTS = {
  'deploy.run.changed': event(z.object({ run: DeployRunSummarySchema }), 'broadcast'),
  // stepId is null for output outside any step (the stage's own lines). The text is masked on the server and by the
  // core's redactor, but it is the server's own output and may still hold a secret: show it, never log it.
  'deploy.run.output': event(
    z.object({
      deployId: DeployIdSchema,
      stepId: DeployStepIdSchema.nullable(),
      text: utf8Text(DEPLOY_OUTPUT_EVENT_MAX_BYTES, 'Deploy output'),
      serverId: DeployRecordIdSchema.optional(),
    }),
    'origin',
  ),
  // beyond spec §3.8: a step's state or timing changed, so the run tab's step list follows without a refetch.
  'deploy.run.step': event(
    z.object({ deployId: DeployIdSchema, step: DeployStepSchema, serverId: DeployRecordIdSchema.optional() }),
    'origin',
  ),
  'deploy.job.changed': event(z.object({ job: ServerJobSummarySchema }), 'broadcast'),
  'deploy.job.step': event(z.object({ jobId: ServerJobIdSchema, step: ServerJobStepSchema }), 'origin'),
  // Redacted by the core, but the server's own output: show it, never log it.
  'deploy.job.output': event(
    z.object({
      jobId: ServerJobIdSchema,
      stepId: ServerJobStepIdSchema.nullable(),
      text: utf8Text(SERVER_JOB_OUTPUT_EVENT_MAX_BYTES, 'Job output'),
    }),
    'origin',
  ),
  'deploy.provision.changed': event(z.object({ run: ProvisionRunSummarySchema }), 'broadcast'),
  'deploy.smoke.changed': event(z.object({ run: SmokeRunSummarySchema }), 'broadcast'),
  // Masked on the Server and redacted by the core, but the Server's own text: show it, never log it.
  'deploy.logs.lines': event(DeployLogLinesEventSchema, 'origin'),
} as const;
