import { z } from 'zod';

import { EngineIdSchema, type EngineId } from './drivers';
import { utf8Text } from './text';

// WP 4.1 for WP 5.12 (schema diff), which also serves the `database.compareSchemas` hand-off (suite principles §5.3):
// the hand-off resolves two Project environments to connections, then compares them. MySQL and MariaDB count as one
// engine family, so either compares with the other; `SchemaDiff.engine` is the target's engine. `diff.compare` keeps the result
// in the core under its `diffId`, a random UUID (`crypto.randomUUID()`), for DIFF_TTL_MINUTES and at most
// DIFF_HELD_MAX per target connection (the oldest is dropped). `diff.script` and `diff.apply` (safety origin
// `structure`) work on a selection of its items; apply rejects part-way with `data.executedStatements`, as
// structure.apply does. A statement the diff knows loses data carries the safety reason `dataLoss`.
//
// `diff.script` with `format: 'laravel'` writes an anonymous migration class whose `up()` runs each statement with
// `DB::unprepared` and whose `down()` is empty: a diff migration only goes forward.
//
// `data.reason` of the errors: INVALID_INPUT `engineMismatch` (two engines), `diffTooLarge` (more than DIFF_ITEMS_MAX
// items, or more DDL than DIFF_DDL_TOTAL_MAX_BYTES), `unknownDiffItem` (a selection id the diff doesn't have),
// `targetChanged` (diff.apply: the target's schema changed since the compare; compare again); NOT_FOUND `diffExpired`
// (past its time, or dropped).

export const DIFF_TTL_MINUTES = 30;
export const DIFF_HELD_MAX = 5;
export const DIFF_SELECTION_MAX = 10_000;
export const DIFF_ITEMS_MAX = DIFF_SELECTION_MAX;
export const DIFF_RENAMES_MAX = 1000;
export const DIFF_ID_MAX_LENGTH = 64;
/** One item's DDL, each side, in UTF-8. */
export const DIFF_DDL_MAX_BYTES = 256 * 1024;
/** All of a diff's DDL together. */
export const DIFF_DDL_TOTAL_MAX_BYTES = 8 * 1024 * 1024;

export const DIFF_OBJECT_KINDS = [
  'table',
  'column',
  'index',
  'constraint',
  'foreignKey',
  'view',
  'routine',
  'trigger',
  'sequence',
  'enum',
] as const;
export type DiffObjectKind = (typeof DIFF_OBJECT_KINDS)[number];

export interface SchemaScope {
  connectionId: string;
  database: string | null;
  schema: string | null;
}

export interface DiffOptions {
  ignoreWhitespace: boolean;
  ignoreColumnOrder: boolean;
  ignoreComments: boolean;
  ignoreOwner: boolean;
  ignoreGrants: boolean;
  ignoreTablespace: boolean;
  kinds: DiffObjectKind[];
  // Pairs the user matched by hand. `table`: the source table's name for a column, index, constraint, foreign key or
  // trigger; null for a top-level kind.
  renames: { kind: DiffObjectKind; table: string | null; source: string; target: string }[];
}

export interface DiffItem {
  id: string;
  kind: DiffObjectKind;
  change: 'added' | 'removed' | 'changed'; // what applying it does to the target
  name: string;
  parentId: string | null; // a column's or index's table
  sourceDdl: string | null;
  targetDdl: string | null;
  destructive: boolean; // drops or narrows something in the target
}

export interface SchemaDiff {
  diffId: string;
  engine: EngineId;
  items: DiffItem[];
  comparedAt: string; // ISO 8601
  warnings?: string[]; // what the compare left out: domains and composite types, grants, objects past a cap
}

export const SchemaScopeSchema = z.object({
  connectionId: z.string().min(1),
  database: z.string().nullable(),
  schema: z.string().nullable(),
});

export const DiffObjectKindSchema = z.enum(DIFF_OBJECT_KINDS);

export const DiffOptionsSchema = z.object({
  ignoreWhitespace: z.boolean(),
  ignoreColumnOrder: z.boolean(),
  ignoreComments: z.boolean(),
  ignoreOwner: z.boolean(),
  ignoreGrants: z.boolean(),
  ignoreTablespace: z.boolean(),
  kinds: z.array(DiffObjectKindSchema),
  renames: z
    .array(
      z.object({
        kind: DiffObjectKindSchema,
        table: z.string().min(1).nullable(),
        source: z.string().min(1),
        target: z.string().min(1),
      }),
    )
    .max(DIFF_RENAMES_MAX),
});

const itemId = z.string().min(1).max(DIFF_ID_MAX_LENGTH);
const ddl = utf8Text(DIFF_DDL_MAX_BYTES, 'An item’s DDL').nullable();

export const DiffIdSchema = z.string().min(1).max(DIFF_ID_MAX_LENGTH);

export const DiffItemSchema = z.object({
  id: itemId,
  kind: DiffObjectKindSchema,
  change: z.enum(['added', 'removed', 'changed']),
  name: z.string(),
  parentId: itemId.nullable(),
  sourceDdl: ddl,
  targetDdl: ddl,
  destructive: z.boolean(),
});

const ddlBytes = (items: DiffItem[]): number => {
  const encoder = new TextEncoder();
  return items.reduce(
    (total, item) =>
      total + encoder.encode(item.sourceDdl ?? '').length + encoder.encode(item.targetDdl ?? '').length,
    0,
  );
};

export const SchemaDiffSchema = z.object({
  diffId: DiffIdSchema,
  engine: EngineIdSchema,
  items: z
    .array(DiffItemSchema)
    .max(DIFF_ITEMS_MAX)
    .refine((items) => ddlBytes(items) <= DIFF_DDL_TOTAL_MAX_BYTES, {
      message: `A diff's DDL may be at most ${DIFF_DDL_TOTAL_MAX_BYTES} bytes`,
    }),
  comparedAt: z.string(),
  warnings: z.array(z.string()).optional(),
});

/** The items of a diff to script or apply, by id. */
export const DiffSelectionSchema = z.array(itemId).min(1).max(DIFF_SELECTION_MAX);
