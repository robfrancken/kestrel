import { z } from 'zod';

import { event } from '#contracts/catalog';
import { BrowserChangeSchema } from './browser';

// Review design §3.6: broadcast, so two windows on the same session stay in step.

export const SESSION_CHANGE_REASONS = ['created', 'updated', 'removed', 'submitted', 'superseded'] as const;

export const REVIEW_EVENTS = {
  'review.sessions.changed': event(
    z.object({ sessionId: z.string(), reason: z.enum(SESSION_CHANGE_REASONS) }),
    'broadcast',
  ),
  // Review Phase 3 plan §3.1.8: what happened in a review window, to the window that opened it.
  'review.browser.changed': event(BrowserChangeSchema, 'origin'),
} as const;
