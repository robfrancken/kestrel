import { z } from 'zod';

import { event } from '#contracts/catalog';
import { BrowserChangeSchema } from './browser';
import { FINDING_CHANGE_REASONS, FINDING_ID_PATTERN } from './findings';

// Review design §3.6: broadcast, so two windows on the same session stay in step.

export const SESSION_CHANGE_REASONS = ['created', 'updated', 'removed', 'submitted', 'superseded'] as const;

export const REVIEW_EVENTS = {
  'review.sessions.changed': event(
    z.object({ sessionId: z.string(), reason: z.enum(SESSION_CHANGE_REASONS) }),
    'broadcast',
  ),
  // Review Phase 3 plan §3.1.8: what happened in a review window, to the window that opened it.
  'review.browser.changed': event(BrowserChangeSchema, 'origin'),
  // WP 14.14a: a session's findings or its tracking changed (another window filed or posted one), so the lists refresh.
  'review.findings.changed': event(
    z.object({
      sessionId: z.string().min(1).max(256),
      findingId: z.string().regex(FINDING_ID_PATTERN).nullable(),
      reason: z.enum(FINDING_CHANGE_REASONS),
    }),
    'broadcast',
  ),
} as const;
