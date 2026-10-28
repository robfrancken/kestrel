import { z } from 'zod';

import { AppletIdSchema } from './applets';
import { EnvironmentKeySchema, secretKeyPaths } from './projects';
import { ItemLinkSchema, RungSchema, RungSourceSchema, type Rung, type RungSource } from './protection';

// Suite principles and shell design §6: the local Project timeline of approvals, blocks and significant actions.
// Kept in the core's app database, exportable, never transmitted. The core implements it in F4 (WP 11.4).

/** Later applets add kinds (additive). */
export const TIMELINE_KINDS = [
  'approval',
  'codeRun',
  'structureChange',
  'deploy',
  'rollback',
  'reviewSignOff',
  'branchRun',
  'snapshotRestore',
  'serverChange', // deploy Phase 2 plan §5.7: a change set applied to a Server, for a Project environment
  'provision', // deploy Phase 3 plan §5.4: a provisioning run started from a Project environment
  'smoke', // deploy Phase 4 plan §3.1.2: a deploy's smoke checks (SmokeTimelineData)
  'ciKey', // 2.41.0: a push-to-deploy key installed, rotated or revoked (DeployCiTimelineData)
] as const;
export type TimelineKind = (typeof TIMELINE_KINDS)[number];

export const TIMELINE_OUTCOMES = ['approved', 'blocked', 'cancelled', 'ok', 'failed'] as const;
export type TimelineOutcome = (typeof TIMELINE_OUTCOMES)[number];

/** Who acted. Agents arrive with the suite MCP spec. */
export type TimelineActor = { kind: 'user' } | { kind: 'agent'; name: string };

export interface TimelineEvent {
  id: string;
  projectId: string;
  environmentKey: string | null;
  applet: string;
  kind: TimelineKind;
  outcome: TimelineOutcome | null;
  summary: string; // one line, ≤ 500 chars
  targetRef: string | null; // e.g. a run id, never a secret
  actor: TimelineActor;
  rung: Rung | null;
  rungSource: RungSource | null;
  at: string;
  link: string | null; // deep link to the item, when there is one
  data: Record<string, unknown>; // ≤ 16 KB as JSON; no secret-looking key at any depth (isSecretKeyName)
}

export interface TimelineFilter {
  environmentKey?: string;
  applet?: string;
  actor?: 'user' | 'agent';
  kind?: TimelineKind;
}

/** Newest first. */
export interface TimelinePage {
  events: TimelineEvent[];
  nextCursor: string | null;
}

export interface TimelineRetention {
  days: number;
  maxEntries: number;
}

export const TIMELINE_PAGE_MAX = 500;
export const TIMELINE_DATA_MAX_BYTES = 16 * 1024;

export const TimelineKindSchema = z.enum(TIMELINE_KINDS);
export const TimelineOutcomeSchema = z.enum(TIMELINE_OUTCOMES);

export const TimelineActorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user') }),
  z.object({ kind: z.literal('agent'), name: z.string().min(1) }),
]);

const timelineData = z.record(z.string(), z.unknown()).superRefine((data, ctx) => {
  if (new TextEncoder().encode(JSON.stringify(data)).length > TIMELINE_DATA_MAX_BYTES)
    ctx.addIssue({
      code: 'custom',
      message: `Timeline data is over ${TIMELINE_DATA_MAX_BYTES} bytes`,
      path: [],
    });
  for (const path of secretKeyPaths(data))
    ctx.addIssue({ code: 'custom', message: 'Timeline data may not hold secret-looking keys', path });
});

export const TimelineEventSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  environmentKey: EnvironmentKeySchema.nullable(),
  applet: AppletIdSchema,
  kind: TimelineKindSchema,
  outcome: TimelineOutcomeSchema.nullable(),
  summary: z
    .string()
    .min(1)
    .max(500)
    .regex(/^[^\r\n]*$/, 'One line'),
  targetRef: z.string().nullable(),
  actor: TimelineActorSchema,
  rung: RungSchema.nullable(),
  rungSource: RungSourceSchema.nullable(),
  at: z.string(),
  link: ItemLinkSchema.nullable(),
  data: timelineData,
});

/** Strict, so a deep link's filter can't carry anything else. */
export const TimelineFilterSchema = z.strictObject({
  environmentKey: EnvironmentKeySchema.optional(),
  applet: AppletIdSchema.optional(),
  actor: z.enum(['user', 'agent']).optional(),
  kind: TimelineKindSchema.optional(),
});

export const TimelinePageSchema = z.object({
  events: z.array(TimelineEventSchema),
  nextCursor: z.string().nullable(),
});

export const TimelineRetentionSchema = z.object({
  days: z.number().int().min(1).max(3650),
  maxEntries: z.number().int().min(100).max(100_000),
});
