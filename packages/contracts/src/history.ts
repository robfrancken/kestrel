import { z } from 'zod';

import { SafetyOriginSchema, type SafetyOrigin } from './safety';
import { CellValueSchema, type CellValue } from './values';

// Spec 02 §2.9: history and saved queries.

export interface HistoryEntry {
  id: string;
  connectionId: string;
  connectionName: string;
  database: string | null;
  sql: string;
  executedAt: string;
  durationMs: number;
  status: 'ok' | 'error' | 'cancelled';
  rowCount: number | null;
  rowsAffected: number | null;
  errorMessage: string | null;
  origin: SafetyOrigin;
  // WP 4.1 for WP 5.13: the run's parameter values, with secret-looking keys redacted (SECRET_NAME_PATTERN).
  params?: Record<string, CellValue> | null;
}

export interface HistoryQuery {
  text?: string; // full-text search
  connectionId?: string;
  status?: HistoryEntry['status'];
  before?: string; // executedAt cursor for paging
  limit: number; // ≤ 500
}

export interface SavedQuery {
  id: string;
  name: string;
  sql: string;
  folderId: string | null;
  connectionId: string | null; // null = global
  order: number;
  createdAt: string;
  updatedAt: string;
  // WP 4.1 for WP 5.15; both stores keep it as part of the saved query's JSON. A save without it keeps the stored one
  // (WP 5.15), and `{}` clears it.
  meta?: SavedQueryMeta;
}

/** What a saved query keeps besides its SQL. */
export interface SavedQueryMeta {
  chart?: ChartSpec;
}

/** A result chart (WP 5.15): `x` and the series name result columns. */
export interface ChartSpec {
  type: 'bar' | 'line' | 'area' | 'scatter' | 'pie';
  x: string | null;
  series: { column: string; aggregate: 'none' | 'sum' | 'avg' | 'count' }[];
}

export const CHART_SERIES_MAX = 20;
/** A chart's column names, as a result reports them. */
export const CHART_COLUMN_MAX_LENGTH = 256;

export interface SavedQueryFolder {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
}

const RunStatusSchema = z.enum(['ok', 'error', 'cancelled']);

export const HistoryEntrySchema = z.object({
  id: z.string(),
  connectionId: z.string(),
  connectionName: z.string(),
  database: z.string().nullable(),
  sql: z.string(),
  executedAt: z.string(),
  durationMs: z.number(),
  status: RunStatusSchema,
  rowCount: z.number().nullable(),
  rowsAffected: z.number().nullable(),
  errorMessage: z.string().nullable(),
  origin: SafetyOriginSchema,
  params: z.record(z.string(), CellValueSchema).nullable().optional(),
});

export const HistoryQuerySchema = z.object({
  text: z.string().optional(),
  connectionId: z.string().optional(),
  status: RunStatusSchema.optional(),
  before: z.string().optional(),
  limit: z.number().int().min(1).max(500),
});

const chartColumn = z.string().min(1).max(CHART_COLUMN_MAX_LENGTH);

export const ChartSpecSchema = z.object({
  type: z.enum(['bar', 'line', 'area', 'scatter', 'pie']),
  x: chartColumn.nullable(),
  series: z
    .array(z.object({ column: chartColumn, aggregate: z.enum(['none', 'sum', 'avg', 'count']) }))
    .max(CHART_SERIES_MAX),
});

export const SavedQueryMetaSchema = z.object({ chart: ChartSpecSchema.optional() });

export const SavedQuerySchema = z.object({
  id: z.string(),
  name: z.string(),
  sql: z.string(),
  folderId: z.string().nullable(),
  connectionId: z.string().nullable(),
  order: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  meta: SavedQueryMetaSchema.optional(),
});

export const SavedQueryFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  order: z.number(),
});
