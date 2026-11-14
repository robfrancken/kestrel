import { isSuiteError, type SuiteError, type SuiteErrorCode } from '@suite/contracts';

import { positionIn } from '../position';

// Errors over the protocol (WP 5.1 §3.3.4). A driver reports a failure as a JSON-RPC error; the host maps it to a
// SuiteError whose code can only be one a database error can have, so a driver never forges a code the core or the UI
// acts on (EGRESS_DENIED, CONFIRMATION_REQUIRED, SECRET_UNAVAILABLE, PREVIEW_REQUIRED…). The texts stay as the
// driver sent them: the host cuts and redacts them.

export const JSON_RPC_CODES = {
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  driver: -32000,
} as const;

/** The codes a driver may name in `data.code` of a `-32000` error. */
export const DRIVER_ERROR_CODES = [
  'QUERY_ERROR',
  'CONNECTION_REFUSED',
  'CONNECTION_TIMEOUT',
  'CONNECTION_LOST',
  'AUTH_FAILED',
  'TLS_ERROR',
  'DATABASE_NOT_FOUND',
  'CANCELLED',
  'TIMEOUT',
  'READ_ONLY_VIOLATION',
  'UNSUPPORTED',
  'INVALID_INPUT',
  'NOT_FOUND',
  'IO_ERROR',
] as const satisfies readonly SuiteErrorCode[];
export type DriverErrorCode = (typeof DRIVER_ERROR_CODES)[number];

const ALLOWED: ReadonlySet<string> = new Set(DRIVER_ERROR_CODES);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The SuiteError for a JSON-RPC error from a driver. `data` keeps only `code`, `engineCode` (at most 32 characters),
 * `position` (an offset in `sql`, placed only when `sql` is given and holds it), `detail`, `hint` and `retryable`;
 * anything else is dropped. A malformed error is INTERNAL.
 */
export function fromJsonRpcError(error: unknown, sql?: string): SuiteError {
  if (!isRecord(error) || !Number.isInteger(error['code']) || typeof error['message'] !== 'string')
    return { code: 'INTERNAL', message: 'The driver sent a malformed error', retryable: false };
  const data = isRecord(error['data']) ? error['data'] : {};
  const named = data['code'];
  const code: SuiteErrorCode =
    error['code'] === JSON_RPC_CODES.methodNotFound
      ? 'UNSUPPORTED'
      : error['code'] === JSON_RPC_CODES.driver && typeof named === 'string' && ALLOWED.has(named)
        ? (named as DriverErrorCode)
        : 'QUERY_ERROR';
  const out: SuiteError = { code, message: error['message'], retryable: data['retryable'] === true };
  const { engineCode, position, detail, hint } = data;
  if (typeof engineCode === 'string' && engineCode.length <= 32) out.engineCode = engineCode;
  if (typeof detail === 'string') out.detail = detail;
  if (typeof hint === 'string') out.hint = hint;
  if (
    sql !== undefined &&
    typeof position === 'number' &&
    Number.isInteger(position) &&
    position >= 0 &&
    position <= sql.length
  )
    out.position = positionIn(sql, position);
  return out;
}

/**
 * The JSON-RPC error a driver sends for what it caught: a SuiteError with a code drivers may name keeps its fields;
 * any other SuiteError is an internal error with its message; anything else is an internal error with no text, so
 * no stray detail (a path, a stack) leaves the driver.
 */
export function toJsonRpcError(error: unknown): { code: number; message: string; data?: unknown } {
  if (!isSuiteError(error)) return { code: JSON_RPC_CODES.internal, message: 'Internal error' };
  if (!ALLOWED.has(error.code)) return { code: JSON_RPC_CODES.internal, message: error.message };
  const data: Record<string, unknown> = { code: error.code };
  if (error.engineCode !== undefined) data['engineCode'] = error.engineCode;
  if (error.position !== undefined) data['position'] = error.position.offset;
  if (error.detail !== undefined) data['detail'] = error.detail;
  if (error.hint !== undefined) data['hint'] = error.hint;
  data['retryable'] = error.retryable;
  return { code: JSON_RPC_CODES.driver, message: error.message, data };
}
