import { z } from 'zod';

// Spec 02 §3. Every failed request rejects with an FtError. Messages and details never contain secrets.

export type FtErrorCode =
  | 'INVALID_INPUT'
  | 'NOT_FOUND'
  | 'UNSUPPORTED'
  | 'INTERNAL'
  | 'CORE_RESTARTED'
  | 'CONTRACT_MISMATCH'
  | 'CONNECTION_REFUSED'
  | 'CONNECTION_TIMEOUT'
  | 'CONNECTION_LOST'
  | 'AUTH_FAILED'
  | 'TLS_ERROR'
  | 'DATABASE_NOT_FOUND'
  | 'SSH_CONNECT_FAILED'
  | 'SSH_AUTH_FAILED'
  | 'SSH_HOST_KEY_UNKNOWN'
  | 'SSH_HOST_KEY_MISMATCH'
  | 'SSH_TUNNEL_FAILED'
  | 'SSH_CONFIG_ERROR'
  | 'QUERY_ERROR'
  | 'CANCELLED'
  | 'TIMEOUT'
  | 'READ_ONLY_VIOLATION'
  | 'CONFIRMATION_REQUIRED'
  | 'CONFIRMATION_INVALID'
  | 'NOT_EDITABLE'
  | 'SECRET_UNAVAILABLE'
  | 'PROMPT_CANCELLED'
  | 'TOOL_NOT_FOUND'
  | 'TOOL_FAILED'
  | 'IO_ERROR';

export interface FtError {
  code: FtErrorCode;
  message: string; // human-readable; the database's own message when there is one
  detail?: string;
  hint?: string;
  engineCode?: string; // SQLSTATE or engine error number
  position?: { offset: number; line: number; column: number }; // editor coordinates after sqlOffset mapping
  retryable: boolean;
  data?: Record<string, unknown>; // structured extras, e.g. { executedStatements: 2 }
}

export const FT_ERROR_CODES = [
  'INVALID_INPUT',
  'NOT_FOUND',
  'UNSUPPORTED',
  'INTERNAL',
  'CORE_RESTARTED',
  'CONTRACT_MISMATCH',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'CONNECTION_LOST',
  'AUTH_FAILED',
  'TLS_ERROR',
  'DATABASE_NOT_FOUND',
  'SSH_CONNECT_FAILED',
  'SSH_AUTH_FAILED',
  'SSH_HOST_KEY_UNKNOWN',
  'SSH_HOST_KEY_MISMATCH',
  'SSH_TUNNEL_FAILED',
  'SSH_CONFIG_ERROR',
  'QUERY_ERROR',
  'CANCELLED',
  'TIMEOUT',
  'READ_ONLY_VIOLATION',
  'CONFIRMATION_REQUIRED',
  'CONFIRMATION_INVALID',
  'NOT_EDITABLE',
  'SECRET_UNAVAILABLE',
  'PROMPT_CANCELLED',
  'TOOL_NOT_FOUND',
  'TOOL_FAILED',
  'IO_ERROR',
] as const satisfies readonly FtErrorCode[];

export const FtErrorCodeSchema = z.enum(FT_ERROR_CODES);

export const FtErrorSchema = z.object({
  code: FtErrorCodeSchema,
  message: z.string(),
  detail: z.string().optional(),
  hint: z.string().optional(),
  engineCode: z.string().optional(),
  position: z.object({ offset: z.number(), line: z.number(), column: z.number() }).optional(),
  retryable: z.boolean(),
  data: z.record(z.string(), z.unknown()).optional(),
});

/**
 * An FtError that can be thrown. Inside a process, errors are thrown as this class (lint forbids throwing plain
 * objects); on a port they always travel as a plain FtError (`toPlainFtError`).
 */
export class FtErrorException extends Error implements FtError {
  readonly code: FtErrorCode;
  readonly retryable: boolean;
  readonly detail?: string;
  readonly hint?: string;
  readonly engineCode?: string;
  readonly position?: { offset: number; line: number; column: number };
  readonly data?: Record<string, unknown>;

  constructor(error: FtError) {
    super(error.message);
    this.name = 'FtError';
    this.code = error.code;
    this.retryable = error.retryable;
    if (error.detail !== undefined) this.detail = error.detail;
    if (error.hint !== undefined) this.hint = error.hint;
    if (error.engineCode !== undefined) this.engineCode = error.engineCode;
    if (error.position !== undefined) this.position = error.position;
    if (error.data !== undefined) this.data = error.data;
  }

  toJSON(): FtError {
    return toPlainFtError(this);
  }
}

/** Creates a throwable FtError (spec 04 §7). `retryable` defaults to false. */
export function ftError(
  code: FtErrorCode,
  message: string,
  extras: Partial<Omit<FtError, 'code' | 'message'>> = {},
): FtErrorException {
  return new FtErrorException({ ...extras, code, message, retryable: extras.retryable ?? false });
}

const CODES: ReadonlySet<string> = new Set(FT_ERROR_CODES);

/** True for a plain FtError (from a port) and for a thrown FtErrorException. */
export function isFtError(value: unknown): value is FtError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown; retryable?: unknown };
  return (
    typeof candidate.code === 'string' &&
    CODES.has(candidate.code) &&
    typeof candidate.message === 'string' &&
    typeof candidate.retryable === 'boolean'
  );
}

/** A plain, JSON-compatible copy of an FtError, with only the contract's fields (safe to post on a port). */
export function toPlainFtError(error: FtError): FtError {
  const plain: FtError = { code: error.code, message: error.message, retryable: error.retryable };
  if (error.detail !== undefined) plain.detail = error.detail;
  if (error.hint !== undefined) plain.hint = error.hint;
  if (error.engineCode !== undefined) plain.engineCode = error.engineCode;
  if (error.position !== undefined) plain.position = { ...error.position };
  if (error.data !== undefined) plain.data = { ...error.data };
  return plain;
}

/**
 * Wraps anything thrown at a package boundary (spec 04 §7). An unknown error becomes INTERNAL with a generic
 * message, so its text, which may contain secrets, never crosses a port unredacted.
 */
export function toFtError(value: unknown, fallbackMessage = 'Internal error'): FtError {
  if (isFtError(value)) return toPlainFtError(value);
  return { code: 'INTERNAL', message: fallbackMessage, retryable: false };
}
