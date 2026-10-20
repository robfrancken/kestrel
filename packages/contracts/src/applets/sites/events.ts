import { z } from 'zod';

import { event } from '#contracts/catalog';
import { BranchRunOutcomeSchema, BranchStepIdSchema, BranchStepStateSchema } from './branches';
import { SiteLogLineSchema, SiteLogOffsetSchema } from './logs';
import { ProcessKeySchema, SiteRuntimeSchema } from './sites';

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
      lines: z.array(SiteLogLineSchema),
      end: SiteLogOffsetSchema,
      // beyond spec §4.2: the log was rotated or cleared since the last event, so earlier offsets no longer hold.
      reset: z.boolean(),
    }),
    'origin',
  ),
  'sites.branches.progress': event(
    z.object({
      runId: z.string(),
      step: BranchStepIdSchema,
      state: BranchStepStateSchema,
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
} as const;
