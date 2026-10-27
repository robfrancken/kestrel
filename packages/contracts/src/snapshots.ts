import { z } from 'zod';

import { event, method } from './catalog';
import { EnvironmentTagSchema, type EnvironmentTag } from './connections';
import { EngineIdSchema, type EngineId } from './drivers';
import { MaskingFunctionSchema, type MaskingFunction } from './masking';
import { ConfirmationRequiredSchema, type ConfirmationRequired } from './safety';
import { hasControl } from './text';
import { CellValueSchema, type CellValue } from './values';

// Capture and snapshot design §9–§14 and §16.2 (2.34.0): database snapshots, restores and masked clones, one shared
// service. A restorable snapshot is a whole database in a format its engine restores; a rows snapshot is each table's
// rows in key order, kept only until its diff is made (review 14.14). Every action is one plan, previewed, then
// applied by its `planId` under the safety gate (origin `restore`, §12). The core implements the engine in WP 13.19a,
// rows and the diff in 13.19b, masking in 13.19c.
//
// Restores, clones and masked copies write only to a local target (isLocalSnapshotTarget); anything else is refused
// (`targetNotLocal`) before a plan is made. Beyond spec §12: so is a snapshot of a database that isn't local, since it
// writes a `__snap_` database on that server or keeps its data unmasked in a file. `snapshots.apply` rebuilds the plan and refuses PREVIEW_REQUIRED (PreviewRequiredData) when
// it changed or expired. NOT_FOUND for an unknown snapshot, connection, plan's target or diff.

export const SNAPSHOT_KINDS = ['restorable', 'rows'] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];

/** Who took it: the user, `sites` after a branch's migrate and seed, before a migration, or a review step (rows). */
export const SNAPSHOT_ORIGINS = ['user', 'seeded', 'beforeMigrate', 'step'] as const;
export type SnapshotOrigin = (typeof SNAPSHOT_ORIGINS)[number];

/**
 * `data.reason` of INVALID_INPUT: a target that isn't local; a source tagged `production` (v1); a snapshot past
 * `snapshots.maxGiB`; other sessions on a Postgres source the template path needs; a masked column whose check
 * failed. Beyond spec §16.2: `maskingRequired`, a clone with `masking: 'none'` from a source that isn't local.
 */
export const SNAPSHOT_INPUT_REASONS = [
  'targetNotLocal',
  'productionSource',
  'storageFull',
  'otherSessions',
  'maskingIncomplete',
  'maskingRequired',
] as const;
export type SnapshotInputReason = (typeof SNAPSHOT_INPUT_REASONS)[number];

export const SNAPSHOT_WARNINGS = ['otherSessions', 'largeDatabase', 'productionSource'] as const;
export type SnapshotWarning = (typeof SNAPSHOT_WARNINGS)[number];

/** A snapshot's or a diff's id: a lowercase UUID, which also names its files. */
export const SNAPSHOT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const SNAPSHOTS_LIST_MAX = 500;
/** Tables a clone takes, and names a plan lists. */
export const SNAPSHOT_TABLES_MAX = 1000;
export const SNAPSHOT_PLAN_STEPS_MAX = 5000;
export const SNAPSHOT_MASKED_COLUMNS_MAX = 10_000;
export const SNAPSHOT_STEP_SQL_MAX_BYTES = 64 * 1024;
/** §14: a step diff's caps. Values are cut at 1 KiB by the core; what was left out is counted. */
export const ROWS_DIFF_TABLES_MAX = 50;
export const ROWS_DIFF_ROWS_MAX = 100;
export const ROWS_DIFF_MAX_BYTES = 1_000_000;

export interface Snapshot {
  id: string;
  kind: SnapshotKind;
  engine: EngineId;
  connectionId: string;
  database: string;
  method: 'file' | 'dump' | 'template';
  label: string | null;
  origin: SnapshotOrigin;
  siteId: string | null;
  bytes: number | null;
  createdAt: string;
}

export interface SnapshotTarget {
  connectionId: string;
  database: string;
}

export type SnapshotAction =
  | { action: 'create'; connectionId: string; database: string; label?: string }
  | { action: 'restore'; snapshotId: string; into: SnapshotTarget }
  | {
      action: 'clone';
      from: { connectionId: string; database: string; tables?: string[] }; // every table when absent
      into: SnapshotTarget;
      masking: 'project' | 'none'; // the project file's rules (§13), or none for a local source
    }
  | { action: 'remove'; snapshotId: string };

export interface SnapshotPlan {
  planId: string;
  action: SnapshotAction['action'];
  target: { connectionName: string; database: string; environment: EnvironmentTag; replaced: boolean } | null;
  steps: { title: string; sql: string | null; argv: string[] | null }[]; // argv without a password
  masking: {
    table: string;
    column: string;
    fn: MaskingFunction;
    reason: 'rule' | 'name' | 'type' | 'secret';
  }[];
  checkByHand: { table: string; column: string }[]; // text and JSON columns no rule names
  estimateBytes: number | null;
  confirmation: ConfirmationRequired | null;
  warnings: SnapshotWarning[];
}

/** A row by column name, each value as the export writes it. */
export type SnapshotRow = Record<string, CellValue>;

export interface RowsDiffTable {
  name: string;
  inserted: SnapshotRow[];
  updated: { key: SnapshotRow; changes: Record<string, { from: CellValue; to: CellValue }> }[];
  deleted: SnapshotRow[];
  omitted: number; // rows past the cap; for a keyless table, how many rows were added or removed
  keyless: boolean; // no primary key: its row count only
}

export interface RowsDiff {
  id: string;
  tables: RowsDiffTable[]; // only tables that changed
  omittedTables: number; // changed tables past the cap, and tables the snapshot didn't read
}

/**
 * §12: a restore, clone or masked copy writes only to a connection whose own tag is `local` or `development` and
 * whose every linked Project environment is tagged `local`. Beyond spec §12: a linked connection's own tag counts
 * too, so a mislabelled link never widens the rule.
 */
export function isLocalSnapshotTarget(target: {
  tag: EnvironmentTag;
  linkedTags: readonly EnvironmentTag[];
}): boolean {
  if (target.tag !== 'local' && target.tag !== 'development') return false;
  return target.linkedTags.every((tag) => tag === 'local');
}

const count = z.number().int().nonnegative();
const id = z.string().min(1).max(256);
const name = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => !hasControl(value), 'No control characters');
const snapshotId = z.string().regex(SNAPSHOT_ID_PATTERN);
/** Review of #352: a plan's id, as the core makes it. */
export const SnapshotPlanIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const target = z.strictObject({ connectionId: id, database: name });

export const SnapshotKindSchema = z.enum(SNAPSHOT_KINDS);
export const SnapshotOriginSchema = z.enum(SNAPSHOT_ORIGINS);
export const SnapshotWarningSchema = z.enum(SNAPSHOT_WARNINGS);

export const SnapshotSchema = z.object({
  id: snapshotId,
  kind: SnapshotKindSchema,
  engine: EngineIdSchema,
  connectionId: id,
  database: name,
  method: z.enum(['file', 'dump', 'template']),
  label: z.string().max(128).nullable(),
  origin: SnapshotOriginSchema,
  siteId: z.string().max(64).nullable(),
  bytes: count.nullable(),
  createdAt: z.string().max(64),
});

export const SnapshotActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    connectionId: id,
    database: name,
    label: name.max(128).optional(),
  }),
  z.strictObject({ action: z.literal('restore'), snapshotId, into: target }),
  z.strictObject({
    action: z.literal('clone'),
    from: z.strictObject({
      connectionId: id,
      database: name,
      tables: z.array(name).min(1).max(SNAPSHOT_TABLES_MAX).optional(),
    }),
    into: target,
    masking: z.enum(['project', 'none']),
  }),
  z.strictObject({ action: z.literal('remove'), snapshotId }),
]);

const column = z.object({ table: z.string().max(256), column: z.string().max(256) });

export const SnapshotPlanSchema = z.object({
  planId: SnapshotPlanIdSchema,
  action: z.enum(['create', 'restore', 'clone', 'remove']),
  target: z
    .object({
      connectionName: z.string().max(256),
      database: z.string().max(256),
      environment: EnvironmentTagSchema,
      replaced: z.boolean(),
    })
    .nullable(),
  steps: z
    .array(
      z.object({
        title: z.string().max(256),
        sql: z.string().max(SNAPSHOT_STEP_SQL_MAX_BYTES).nullable(),
        argv: z.array(z.string().max(4096)).max(64).nullable(),
      }),
    )
    .max(SNAPSHOT_PLAN_STEPS_MAX),
  masking: z
    .array(column.extend({ fn: MaskingFunctionSchema, reason: z.enum(['rule', 'name', 'type', 'secret']) }))
    .max(SNAPSHOT_MASKED_COLUMNS_MAX),
  checkByHand: z.array(column).max(SNAPSHOT_MASKED_COLUMNS_MAX),
  estimateBytes: count.nullable(),
  confirmation: ConfirmationRequiredSchema.nullable(),
  warnings: z.array(SnapshotWarningSchema).max(SNAPSHOT_WARNINGS.length),
});

export const SnapshotRowSchema = z.record(z.string().max(256), CellValueSchema);

const rows = z.array(SnapshotRowSchema).max(ROWS_DIFF_ROWS_MAX);

export const RowsDiffTableSchema = z
  .object({
    name: z.string().max(256),
    inserted: rows,
    updated: z
      .array(
        z.object({
          key: SnapshotRowSchema,
          changes: z.record(z.string().max(256), z.object({ from: CellValueSchema, to: CellValueSchema })),
        }),
      )
      .max(ROWS_DIFF_ROWS_MAX),
    deleted: rows,
    omitted: count,
    keyless: z.boolean(),
  })
  .refine(
    (table) => table.inserted.length + table.updated.length + table.deleted.length <= ROWS_DIFF_ROWS_MAX,
    `At most ${ROWS_DIFF_ROWS_MAX} rows a table`,
  );

export const RowsDiffSchema = z
  .object({
    id: snapshotId,
    tables: z.array(RowsDiffTableSchema).max(ROWS_DIFF_TABLES_MAX),
    omittedTables: count,
  })
  .refine(
    (diff) => new TextEncoder().encode(JSON.stringify(diff)).length <= ROWS_DIFF_MAX_BYTES,
    `At most ${ROWS_DIFF_MAX_BYTES} bytes of JSON`,
  );

export const SNAPSHOTS_METHODS = {
  // Newest first, of one connection, of one site, or all.
  'snapshots.list': method(
    z.strictObject({ connectionId: id.optional(), siteId: z.string().min(1).max(64).optional() }),
    z.array(SnapshotSchema).max(SNAPSHOTS_LIST_MAX),
    '13.19',
  ),
  // Reads only: the statements and tool runs as text, the target, what is replaced and, for a clone with `project`,
  // the masking table. Refuses `targetNotLocal`, `productionSource`, `maskingRequired` and `storageFull` here.
  'snapshots.plan': method(SnapshotActionSchema, SnapshotPlanSchema, '13.19'),
  // Asks the safety ladder (§12), then runs the plan as a job; `confirmationToken` answers the plan's `confirmation`.
  'snapshots.apply': method(
    z.strictObject({
      planId: SnapshotPlanIdSchema,
      confirmationToken: z.string().min(1).max(256).optional(),
    }),
    z.object({ jobId: z.string() }),
    '13.19',
  ),
  'snapshots.diff.get': method(z.strictObject({ diffId: snapshotId }), RowsDiffSchema, '13.19'),
} as const;

export const SNAPSHOTS_EVENTS = {
  'snapshots.changed': event(
    z.object({ snapshotId, reason: z.enum(['created', 'removed', 'restored']) }),
    'broadcast',
  ),
} as const;
