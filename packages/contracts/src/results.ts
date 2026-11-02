import { z } from 'zod';

import { ObjectRefSchema, type ObjectRef } from './objects';
import { ColumnMetaSchema, type ColumnMeta } from './values';

// Spec 02 §2.5: result metadata.

export interface ResultInfo {
  resultId: string;
  runId: string | null; // null for table pages
  statementIndex: number | null;
  columns: ColumnMeta[];
  rowCount: number;
  complete: boolean;
  truncated: boolean; // hit query.maxResultRows or a storage limit
  editable: EditableInfo | null; // set by WP 3.1; null = read-only
  // 'asyncMutations' (WP 5.5, 2.46.0): the engine changes rows later, as background mutations (ClickHouse).
  notEditableReason:
    | 'multipleTables'
    | 'noKeyColumns'
    | 'computedColumns'
    | 'unknownSource'
    | 'readOnly'
    | 'asyncMutations'
    | null;
}

export interface EditableInfo {
  table: ObjectRef;
  keyColumns: string[]; // result column names that identify a row
}

export const EditableInfoSchema = z.object({ table: ObjectRefSchema, keyColumns: z.array(z.string()) });

export const ResultInfoSchema = z.object({
  resultId: z.string(),
  runId: z.string().nullable(),
  statementIndex: z.number().int().nullable(),
  columns: z.array(ColumnMetaSchema),
  rowCount: z.number().int().nonnegative(),
  complete: z.boolean(),
  truncated: z.boolean(),
  editable: EditableInfoSchema.nullable(),
  notEditableReason: z
    .enum([
      'multipleTables',
      'noKeyColumns',
      'computedColumns',
      'unknownSource',
      'readOnly',
      'asyncMutations',
    ])
    .nullable(),
});

/** WP 5.5 (2.46.0): what the server has done so far for a running statement (`query.statementProgress`). */
export interface QueryProgress {
  readRows: number;
  readBytes: number;
  /** The server's estimate of the rows it will read; null when it gives none. */
  totalRows: number | null;
  elapsedMs: number;
}

export const QueryProgressSchema = z.object({
  readRows: z.number().int().nonnegative(),
  readBytes: z.number().int().nonnegative(),
  totalRows: z.number().int().nonnegative().nullable(),
  elapsedMs: z.number().int().nonnegative(),
});
