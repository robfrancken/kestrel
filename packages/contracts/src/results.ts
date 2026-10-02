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
  notEditableReason:
    'multipleTables' | 'noKeyColumns' | 'computedColumns' | 'unknownSource' | 'readOnly' | null;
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
    .enum(['multipleTables', 'noKeyColumns', 'computedColumns', 'unknownSource', 'readOnly'])
    .nullable(),
});
