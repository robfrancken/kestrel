import { z } from 'zod';

import { ObjectKindSchema, type ObjectKind } from './drivers';

// Spec 02 §2.3: schema objects.

export interface ObjectRef {
  connectionId: string; // drivers receive '' and never read it; the core fills it on the way out
  database: string | null;
  schema: string | null;
  name: string;
  kind: ObjectKind;
  signature?: string; // routines: identity argument list, to distinguish overloads
}

export interface SchemaInfo {
  name: string;
  isSystem: boolean;
}

export interface SchemaNode {
  ref: ObjectRef;
  comment?: string;
  rowEstimate?: number;
  sizeBytes?: number;
  parentName?: string; // partitions: parent table name
  isSystem?: boolean;
}

export interface CompletionSchema {
  defaultSchema: string | null;
  schemas: string[];
  tables: {
    schema: string | null;
    name: string;
    kind: ObjectKind;
    columns: { name: string; dataType: string }[] | null; // null = not included; load with schema.table
  }[];
  functions: { schema: string | null; name: string; signature: string | null }[];
  truncated: boolean; // payload is capped at ~5 MB; columns are included for the default schema first
}

export const ObjectRefSchema = z.object({
  connectionId: z.string(),
  database: z.string().nullable(),
  schema: z.string().nullable(),
  name: z.string(),
  kind: ObjectKindSchema,
  signature: z.string().optional(),
});

export const SchemaInfoSchema = z.object({ name: z.string(), isSystem: z.boolean() });

export const SchemaNodeSchema = z.object({
  ref: ObjectRefSchema,
  comment: z.string().optional(),
  rowEstimate: z.number().optional(),
  sizeBytes: z.number().optional(),
  parentName: z.string().optional(),
  isSystem: z.boolean().optional(),
});

export const CompletionSchemaSchema = z.object({
  defaultSchema: z.string().nullable(),
  schemas: z.array(z.string()),
  tables: z.array(
    z.object({
      schema: z.string().nullable(),
      name: z.string(),
      kind: ObjectKindSchema,
      columns: z.array(z.object({ name: z.string(), dataType: z.string() })).nullable(),
    }),
  ),
  functions: z.array(
    z.object({ schema: z.string().nullable(), name: z.string(), signature: z.string().nullable() }),
  ),
  truncated: z.boolean(),
});
