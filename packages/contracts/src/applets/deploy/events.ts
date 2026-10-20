import { z } from 'zod';

import { event } from '#contracts/catalog';
import { DeployIdSchema, DeployRunSummarySchema, DeployStepIdSchema, DeployStepSchema } from './runs';

// Deploy applet design §3.8: what a run tells the windows. `deploy.run.changed` goes to every window, so each
// sidebar and Activity list stays current (at most 4 a second per run). Output and step changes go to the window
// that started the run and the windows that called deploy.runs.watch (output batched, at most 10 a second).

/** At most this much output text in one deploy.run.output event. */
export const DEPLOY_OUTPUT_EVENT_MAX_BYTES = 64 * 1024;

export const DEPLOY_EVENTS = {
  'deploy.run.changed': event(z.object({ run: DeployRunSummarySchema }), 'broadcast'),
  // stepId is null for output outside any step (the stage's own lines).
  'deploy.run.output': event(
    z.object({ deployId: DeployIdSchema, stepId: DeployStepIdSchema.nullable(), text: z.string() }),
    'origin',
  ),
  // beyond spec §3.8: a step's state or timing changed, so the run tab's step list follows without a refetch.
  'deploy.run.step': event(z.object({ deployId: DeployIdSchema, step: DeployStepSchema }), 'origin'),
} as const;
