import { z } from 'zod';

import { event } from '#contracts/catalog';
import { BranchRunOutcomeSchema, BranchStepStateSchema } from './branches';
import { ImageFinishedSchema, ImageProgressSchema } from './image-runs';
import { SITE_LOG_EVENT_BYTES, SITE_LOG_EVENT_LINES, siteLogLines, SiteLogOffsetSchema } from './logs';
import { ManagedProgressSchema } from './managed';
import { NativeServiceIdSchema } from './services';
import { BranchStepIdSchema, ProcessKeySchema, SiteRuntimeSchema } from './sites';
import { SystemChangeKindSchema } from './system';

// Local sites design §4.2. sites.changed and sites.state are broadcast because a site outlives the window that
// started it (and `review` reads branch sites through them); the rest go to the window that asked.

export const SITES_EVENTS = {
  'sites.changed': event(
    z.object({ siteId: z.string(), reason: z.enum(['created', 'updated', 'removed']) }),
    'broadcast',
  ),
  // At most 4 per second per site.
  'sites.state': event(z.object({ siteId: z.string(), runtime: SiteRuntimeSchema }), 'broadcast'),
  // To each window following that process: at most 10 per second and 64 KB per event.
  'sites.log': event(
    z.object({
      siteId: z.string(),
      process: ProcessKeySchema,
      lines: siteLogLines(SITE_LOG_EVENT_LINES, SITE_LOG_EVENT_BYTES),
      end: SiteLogOffsetSchema,
      // beyond spec §4.2: the log was rotated or cleared since the last event, so earlier offsets no longer hold.
      reset: z.boolean(),
    }),
    'origin',
  ),
  // siteId: the run's site (apply returned it), so a window running two branches tells their progress apart.
  'sites.branches.progress': event(
    z.object({
      runId: z.string(),
      siteId: z.string(),
      step: BranchStepIdSchema,
      state: BranchStepStateSchema,
      // Written by the core, never raw tool output: a failed step's short reason, with any URL that carries
      // credentials redacted (git fetch's stderr can hold a token). The step's own log has the output.
      detail: z.string().max(4096).optional(),
    }),
    'origin',
  ),
  'sites.branches.finished': event(
    z.object({
      runId: z.string(),
      siteId: z.string(),
      outcome: BranchRunOutcomeSchema,
      step: BranchStepIdSchema.optional(), // the step that failed or was cancelled
    }),
    'origin',
  ),
  // 2.71.0: an image run's progress and end (image-runs.ts), to the window that applied its plan, as a branch run's.
  'sites.images.progress': event(ImageProgressSchema, 'origin'),
  'sites.images.finished': event(ImageFinishedSchema, 'origin'),
  // Phase 3 (2.32.0), broadcast because installs, system changes and native services belong to no window. Progress
  // at most 4 per second per install; native changes at most 4 per second per instance.
  'sites.managed.progress': event(ManagedProgressSchema, 'broadcast'),
  'sites.system.changed': event(z.object({ kind: SystemChangeKindSchema }), 'broadcast'),
  'sites.native.changed': event(z.object({ id: NativeServiceIdSchema }), 'broadcast'),
} as const;
