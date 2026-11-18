import { z } from 'zod';

import { FilterGroupSchema, SortSpecSchema, type FilterGroup, type SortSpec } from './filters';
import { ObjectRefSchema, type ObjectRef } from './objects';
import { TableDefinitionSchema, type TableDefinition } from './structure';

// Spec 02 §2.11: jobs and transfer.

export type JobKind = 'export' | 'importCsv' | 'runSqlFile' | 'backup' | 'restore' | 'snapshot'; // snapshot: 2.34.0

export interface JobInfo {
  jobId: string;
  kind: JobKind;
  connectionId: string;
  title: string;
  startedAt: string;
  status: 'running' | 'ok' | 'error' | 'cancelled';
  processed: number;
  total: number | null;
  unit: 'rows' | 'bytes' | 'statements';
}

export type ExportFormat = 'csv' | 'tsv' | 'json' | 'ndjson' | 'sql';

export type ExportSource =
  | { kind: 'table'; ref: ObjectRef; filters: FilterGroup | null; sort: SortSpec[] }
  | { kind: 'tables'; refs: ObjectRef[] } // one file per table into a directory
  | { kind: 'query'; connectionId: string; database: string | null; sql: string }
  | { kind: 'result'; resultId: string };

export interface ExportOptions {
  // csv / tsv
  delimiter?: string;
  quote?: string;
  escape?: string;
  header?: boolean;
  nullText?: string;
  lineEnding?: 'lf' | 'crlf';
  bom?: boolean;
  // json
  pretty?: boolean;
  // sql
  sqlTableName?: string;
  sqlRowsPerInsert?: number;
  sqlIncludeCreate?: boolean;
}

export interface CsvImportOptions {
  encoding: 'auto' | 'utf8' | 'utf16le' | 'latin1';
  delimiter: string; // a single character, or 'auto'
  quote: string;
  header: boolean | 'auto';
  nullText: string | null;
  emptyAsNull: boolean;
  trim: boolean;
  useTransaction: boolean;
  onError: 'abort' | 'skip';
  batchRows: number;
}

export interface CsvPreview {
  encoding: string;
  delimiter: string;
  header: boolean;
  columns: string[];
  sample: string[][]; // first 100 rows
  inferred: { name: string; dataType: string }[]; // for the target engine
  rowEstimate: number | null;
}

export type ImportTarget =
  | { kind: 'existing'; ref: ObjectRef }
  // connectionId names where to create the table; without it, the one connection open in the calling window.
  | { kind: 'new'; table: TableDefinition; connectionId?: string };

export interface ToolStatus {
  name: string; // e.g. 'pg_dump'
  path: string | null;
  version: string | null;
  compatible: boolean | null; // e.g. pg_dump major ≥ server major
  note?: string;
}

export interface BackupOptions {
  format: 'plain' | 'custom'; // custom: Postgres only
  schemaOnly: boolean;
  dataOnly: boolean;
  includeTables: string[];
  excludeTables: string[];
  noOwner: boolean;
  noPrivileges: boolean;
  singleTransaction: boolean; // MySQL --single-transaction
  routines: boolean;
  triggers: boolean;
  events: boolean;
  extraArgs: string[];
}

export interface RestoreOptions {
  clean: boolean;
  createDatabase: boolean;
  stopOnError: boolean;
  extraArgs: string[];
}

export const JobKindSchema = z.enum(['export', 'importCsv', 'runSqlFile', 'backup', 'restore', 'snapshot']);
export const JobUnitSchema = z.enum(['rows', 'bytes', 'statements']);

export const JobInfoSchema = z.object({
  jobId: z.string(),
  kind: JobKindSchema,
  connectionId: z.string(),
  title: z.string(),
  startedAt: z.string(),
  status: z.enum(['running', 'ok', 'error', 'cancelled']),
  processed: z.number(),
  total: z.number().nullable(),
  unit: JobUnitSchema,
});

export const ExportFormatSchema = z.enum(['csv', 'tsv', 'json', 'ndjson', 'sql']);

export const ExportSourceSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('table'),
    ref: ObjectRefSchema,
    filters: FilterGroupSchema.nullable(),
    sort: z.array(SortSpecSchema),
  }),
  z.object({ kind: z.literal('tables'), refs: z.array(ObjectRefSchema) }),
  z.object({
    kind: z.literal('query'),
    connectionId: z.string(),
    database: z.string().nullable(),
    sql: z.string(),
  }),
  z.object({ kind: z.literal('result'), resultId: z.string() }),
]);

export const ExportOptionsSchema = z.object({
  delimiter: z.string().optional(),
  quote: z.string().optional(),
  escape: z.string().optional(),
  header: z.boolean().optional(),
  nullText: z.string().optional(),
  lineEnding: z.enum(['lf', 'crlf']).optional(),
  bom: z.boolean().optional(),
  pretty: z.boolean().optional(),
  sqlTableName: z.string().optional(),
  sqlRowsPerInsert: z.number().int().positive().optional(),
  sqlIncludeCreate: z.boolean().optional(),
});

export const CsvImportOptionsSchema = z.object({
  encoding: z.enum(['auto', 'utf8', 'utf16le', 'latin1']),
  delimiter: z.string(),
  quote: z.string(),
  header: z.union([z.boolean(), z.literal('auto')]),
  nullText: z.string().nullable(),
  emptyAsNull: z.boolean(),
  trim: z.boolean(),
  useTransaction: z.boolean(),
  onError: z.enum(['abort', 'skip']),
  batchRows: z.number().int().positive(),
});

export const CsvPreviewSchema = z.object({
  encoding: z.string(),
  delimiter: z.string(),
  header: z.boolean(),
  columns: z.array(z.string()),
  sample: z.array(z.array(z.string())),
  inferred: z.array(z.object({ name: z.string(), dataType: z.string() })),
  rowEstimate: z.number().nullable(),
});

export const ImportTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), ref: ObjectRefSchema }),
  z.object({ kind: z.literal('new'), table: TableDefinitionSchema, connectionId: z.string().optional() }),
]);

export const ToolStatusSchema = z.object({
  name: z.string(),
  path: z.string().nullable(),
  version: z.string().nullable(),
  compatible: z.boolean().nullable(),
  note: z.string().optional(),
});

export const BackupOptionsSchema = z.object({
  format: z.enum(['plain', 'custom']),
  schemaOnly: z.boolean(),
  dataOnly: z.boolean(),
  includeTables: z.array(z.string()),
  excludeTables: z.array(z.string()),
  noOwner: z.boolean(),
  noPrivileges: z.boolean(),
  singleTransaction: z.boolean(),
  routines: z.boolean(),
  triggers: z.boolean(),
  events: z.boolean(),
  extraArgs: z.array(z.string()),
});

export const RestoreOptionsSchema = z.object({
  clean: z.boolean(),
  createDatabase: z.boolean(),
  stopOnError: z.boolean(),
  extraArgs: z.array(z.string()),
});
