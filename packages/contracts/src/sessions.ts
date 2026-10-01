import { z } from 'zod';

// Spec 02 §5.9. Internal session keys (`meta`, `job:*`, `cancel`) are never exposed.

export type SessionKey = 'browse' | `tab:${string}`;

export interface SessionState {
  connectionId: string;
  sessionKey: SessionKey;
  open: boolean;
  database: string | null;
  schema: string | null;
  transaction: 'idle' | 'active' | 'failed' | 'unknown';
  busy: boolean;
}

export const SessionKeySchema = z.union([
  z.literal('browse'),
  z.templateLiteral(['tab:', z.string().min(1)]),
]);

export const SessionStateSchema = z.object({
  connectionId: z.string(),
  sessionKey: SessionKeySchema,
  open: z.boolean(),
  database: z.string().nullable(),
  schema: z.string().nullable(),
  transaction: z.enum(['idle', 'active', 'failed', 'unknown']),
  busy: z.boolean(),
});
