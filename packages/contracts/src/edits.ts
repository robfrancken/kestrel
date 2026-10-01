import { z } from 'zod';

import { CellValueSchema, type CellValue } from './values';

// Spec 02 §2.7.

export type EditValue = CellValue | { $default: true };

export type RowChange =
  | { op: 'update'; key: Record<string, CellValue>; set: Record<string, EditValue> }
  | { op: 'insert'; values: Record<string, EditValue> }
  | { op: 'delete'; key: Record<string, CellValue> };

export const EditValueSchema = z.union([CellValueSchema, z.object({ $default: z.literal(true) })]);

export const RowChangeSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('update'),
    key: z.record(z.string(), CellValueSchema),
    set: z.record(z.string(), EditValueSchema),
  }),
  z.object({ op: z.literal('insert'), values: z.record(z.string(), EditValueSchema) }),
  z.object({ op: z.literal('delete'), key: z.record(z.string(), CellValueSchema) }),
]);
