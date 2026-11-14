import { z } from 'zod';

// Capture and snapshot design §7 and §16.1 (2.34.0): one query shape for a code run's `query` event and a captured
// request's queries, so the query lens's functions run on both. The shape is the code event's, unchanged
// (query-lens design §3.2); capture bounds it (CapturedQuerySchema).

/** A value as the database got it: through prepareBindings, then encoded for JSON. */
export type QueryBinding = string | number | boolean | null;

export interface QueryFacts {
  sql: string;
  bindings: QueryBinding[];
  timeMs: number;
  connection: string; // Laravel's connection name
  origin?: { file: string; line: number } | null; // 'code://<name>' or relative to the run's or site's root
  driver?: string; // Laravel's driver name
  database?: string | null;
  rows?: number | null; // affected rows, when counted
  altered?: boolean; // a value was cut, redacted, wasn't UTF-8, or wasn't a scalar
}

export const QueryBindingSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const QueryFactsSchema = z.object({
  sql: z.string(),
  bindings: z.array(QueryBindingSchema),
  timeMs: z.number().nonnegative(),
  connection: z.string(),
  origin: z
    .object({ file: z.string(), line: z.number().int().min(1) })
    .nullable()
    .optional(),
  driver: z.string().optional(),
  database: z.string().nullable().optional(),
  rows: z.number().int().nonnegative().nullable().optional(),
  altered: z.boolean().optional(),
});
