import { z } from 'zod';

// Spec 02 §2.5: every value the core sends to the UI is a CellValue. Drivers never let a database library convert
// values in lossy ways (spec 02 §7.3).

export type CellValue = null | boolean | number | string | TaggedValue;

export type TaggedValue =
  | { $t: 'bigint'; v: string } // integers outside ±(2^53 − 1)
  | { $t: 'decimal'; v: string } // exact numeric/decimal, as returned
  | { $t: 'date'; v: string } // as stored, e.g. '2026-09-30'
  | { $t: 'time'; v: string } // e.g. '13:45:00.123456+02'
  | { $t: 'timestamp'; v: string; tz: boolean } // as the session returns it; the app never shifts it
  | { $t: 'interval'; v: string }
  | { $t: 'json'; v: string } // raw JSON text
  | { $t: 'binary'; size: number; hex: string } // hex of the first ≤ 64 bytes
  | { $t: 'bytes'; base64: string } // full binary value; only from results.cell
  | { $t: 'array'; v: CellValue[] }
  | { $t: 'large'; kind: 'text' | 'json' | 'binary'; size: number; preview: string } // in row windows only, > 256 KB
  | { $t: 'other'; v: string; typeName: string }; // anything else, as text (geometry, ranges, network…)

export type CellKind =
  | 'number'
  | 'bigint'
  | 'decimal'
  | 'boolean'
  | 'text'
  | 'json'
  | 'binary'
  | 'date'
  | 'time'
  | 'timestamp'
  | 'interval'
  | 'uuid'
  | 'array'
  | 'enum'
  | 'other';

export interface ColumnMeta {
  name: string;
  typeName: string; // database type name, e.g. 'int4', 'varchar', 'DATETIME'
  kind: CellKind;
  nullable: boolean | null;
  source: { database: string | null; schema: string | null; table: string; column: string } | null;
}

export interface RowRange {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
} // ends exclusive

// Recursive (arrays of cells), so the schema is declared with its type.
export const CellValueSchema: z.ZodType<CellValue> = z.lazy(() =>
  z.union([z.null(), z.boolean(), z.number(), z.string(), TaggedValueSchema]),
);

export const TaggedValueSchema: z.ZodType<TaggedValue> = z.lazy(() =>
  z.discriminatedUnion('$t', [
    z.object({ $t: z.literal('bigint'), v: z.string() }),
    z.object({ $t: z.literal('decimal'), v: z.string() }),
    z.object({ $t: z.literal('date'), v: z.string() }),
    z.object({ $t: z.literal('time'), v: z.string() }),
    z.object({ $t: z.literal('timestamp'), v: z.string(), tz: z.boolean() }),
    z.object({ $t: z.literal('interval'), v: z.string() }),
    z.object({ $t: z.literal('json'), v: z.string() }),
    z.object({ $t: z.literal('binary'), size: z.number(), hex: z.string() }),
    z.object({ $t: z.literal('bytes'), base64: z.string() }),
    z.object({ $t: z.literal('array'), v: z.array(CellValueSchema) }),
    z.object({
      $t: z.literal('large'),
      kind: z.enum(['text', 'json', 'binary']),
      size: z.number(),
      preview: z.string(),
    }),
    z.object({ $t: z.literal('other'), v: z.string(), typeName: z.string() }),
  ]),
);

export const CellKindSchema = z.enum([
  'number',
  'bigint',
  'decimal',
  'boolean',
  'text',
  'json',
  'binary',
  'date',
  'time',
  'timestamp',
  'interval',
  'uuid',
  'array',
  'enum',
  'other',
]);

export const ColumnMetaSchema = z.object({
  name: z.string(),
  typeName: z.string(),
  kind: CellKindSchema,
  nullable: z.boolean().nullable(),
  source: z
    .object({
      database: z.string().nullable(),
      schema: z.string().nullable(),
      table: z.string(),
      column: z.string(),
    })
    .nullable(),
});

export const RowRangeSchema = z.object({
  rowStart: z.number().int().nonnegative(),
  rowEnd: z.number().int().nonnegative(),
  colStart: z.number().int().nonnegative(),
  colEnd: z.number().int().nonnegative(),
});

/** A row-major window of rows. */
export const RowsSchema = z.array(z.array(CellValueSchema));
