import { z } from 'zod';

import { refuseForbiddenFileKeys } from './projects';
import { hasControl } from './text';

// Capture and snapshot design §13 (2.34.0): masking for clones from another environment (workflow 11). The team's
// rules live in the project file's `database.masking` section, which `database` owns (Q11). A rule names a function
// from a fixed list; the core builds each function's SQL per dialect and checks every name against the real schema
// before any SQL is built, so nothing in the file becomes SQL.

/** §13.2: what a masked column becomes. `null` masks a NOT NULL column with `text`; secret columns always get `text`. */
export const MASKING_FUNCTIONS = [
  'email',
  'name',
  'phone',
  'text',
  'hash',
  'date',
  'ip',
  'null',
  'keep',
] as const;
export type MaskingFunction = (typeof MASKING_FUNCTIONS)[number];

/** Tables, columns per table, columns and keeps a section may name. */
export const MASKING_RULES_MAX = 1000;
export const MASKING_NAME_MAX = 128;

export interface DatabaseMasking {
  tables?: Record<string, Record<string, MaskingFunction>>; // table → column → function
  columns?: Record<string, MaskingFunction>; // a column of that name in any table
  keep?: string[]; // 'table.column': a column the name or type rules would mask, kept
}

/** The project file's `database` key. Keys this version doesn't know are kept. */
export interface DatabaseProjectSection {
  masking?: DatabaseMasking;
  [key: string]: unknown;
}

export const MaskingFunctionSchema = z.enum(MASKING_FUNCTIONS);

/**
 * A table or column name as the rules write it: no dot (keep's separator) and no control character. Parsing drops a
 * `__proto__` key, and readers look rules up as own properties only, so no name reaches Object's.
 */
const ruleName = z
  .string()
  .min(1)
  .max(MASKING_NAME_MAX)
  .refine((name) => !name.includes('.') && !hasControl(name), 'A table or column name, without a dot');

const bounded = <T extends z.ZodType>(value: T) =>
  z
    .record(ruleName, value)
    .refine(
      (record) => Object.keys(record).length <= MASKING_RULES_MAX,
      `At most ${MASKING_RULES_MAX} names`,
    );

export const DatabaseMaskingSchema = z.strictObject({
  tables: bounded(bounded(MaskingFunctionSchema)).optional(),
  columns: bounded(MaskingFunctionSchema).optional(),
  keep: z
    .array(
      z
        .string()
        .max(2 * MASKING_NAME_MAX + 1)
        .refine((entry) => {
          const parts = entry.split('.');
          return parts.length === 2 && parts.every((part) => ruleName.safeParse(part).success);
        }, "Write 'table.column'"),
    )
    .max(MASKING_RULES_MAX)
    .optional(),
});

export const DatabaseProjectSectionSchema = z
  .looseObject({ masking: DatabaseMaskingSchema.optional() })
  .superRefine((section, ctx) => refuseForbiddenFileKeys(section, ctx, ['database']));
