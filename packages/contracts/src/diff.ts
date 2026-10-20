import { z } from 'zod';

import { EngineIdSchema, type EngineId } from './drivers';

// WP 4.1 for WP 5.12 (schema diff), which also serves the `database.compareSchemas` hand-off (suite principles §5.3):
// the hand-off resolves two Project environments to connections, then compares them. `diff.compare` keeps the result
// in the core for DIFF_TTL_MINUTES under its `diffId`; `diff.script` and `diff.apply` (safety origin `structure`) work
// on a selection of its items. Comparing two engines rejects with INVALID_INPUT and `data.reason: 'engineMismatch'`.

export const DIFF_TTL_MINUTES = 30;
export const DIFF_SELECTION_MAX = 10_000;
export const DIFF_RENAMES_MAX = 1000;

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
  renames: { kind: DiffObjectKind; source: string; target: string }[]; // pairs the user matched by hand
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
    .array(z.object({ kind: DiffObjectKindSchema, source: z.string().min(1), target: z.string().min(1) }))
    .max(DIFF_RENAMES_MAX),
});

export const DiffItemSchema = z.object({
  id: z.string(),
  kind: DiffObjectKindSchema,
  change: z.enum(['added', 'removed', 'changed']),
  name: z.string(),
  parentId: z.string().nullable(),
  sourceDdl: z.string().nullable(),
  targetDdl: z.string().nullable(),
  destructive: z.boolean(),
});

export const SchemaDiffSchema = z.object({
  diffId: z.string(),
  engine: EngineIdSchema,
  items: z.array(DiffItemSchema),
  comparedAt: z.string(),
});

/** The items of a diff to script or apply, by id. */
export const DiffSelectionSchema = z.array(z.string().min(1)).min(1).max(DIFF_SELECTION_MAX);
