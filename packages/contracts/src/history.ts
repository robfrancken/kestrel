import { z } from 'zod';

import { SafetyOriginSchema, type SafetyOrigin } from './safety';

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
}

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
});

export const HistoryQuerySchema = z.object({
  text: z.string().optional(),
  connectionId: z.string().optional(),
  status: RunStatusSchema.optional(),
  before: z.string().optional(),
  limit: z.number().int().min(1).max(500),
});

export const SavedQuerySchema = z.object({
  id: z.string(),
  name: z.string(),
  sql: z.string(),
  folderId: z.string().nullable(),
  connectionId: z.string().nullable(),
  order: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const SavedQueryFolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  order: z.number(),
});
