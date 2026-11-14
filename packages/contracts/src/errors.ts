import { z } from 'zod';

// Spec 02 §3. Every failed request rejects with a SuiteError. Messages and details never contain secrets.

export type SuiteErrorCode =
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
  | 'IO_ERROR'
  | 'PROJECT_FOLDER_MISSING'
  | 'PROJECT_FOLDER_TAKEN'
  | 'PROJECT_FILE_INVALID'
  | 'SERVER_IN_USE'
  | 'THEME_EXISTS'
  | 'THEME_INVALID'
  | 'EGRESS_DENIED'
  | 'PREVIEW_REQUIRED'
  | 'ACCOUNT_REQUIRED'
  | 'REMOTE_FORBIDDEN'
  | 'RATE_LIMITED'
  | 'REVIEW_STALE'
  | 'DEPLOY_LOCKED'
  | 'DEPLOY_TARGET_INVALID';

export interface SuiteError {
  code: SuiteErrorCode;
  message: string; // human-readable; the database's own message when there is one
  detail?: string;
  hint?: string;
  engineCode?: string; // SQLSTATE or engine error number
  position?: { offset: number; line: number; column: number }; // editor coordinates after sqlOffset mapping
  retryable: boolean;
  data?: Record<string, unknown>; // structured extras, e.g. { executedStatements: 2 }
}

// 2.49.0 (error-data.ts): CONNECTION_REFUSED, CONNECTION_TIMEOUT and SSH_CONNECT_FAILED may carry data:
// ConnectionErrorData (host, port); TOOL_NOT_FOUND may carry data: ToolNotFoundData (tool).
export const SUITE_ERROR_CODES = [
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
  // Suite integration design §4.4. SERVER_IN_USE carries data: { uses: ServerUse[] }.
  'PROJECT_FOLDER_MISSING',
  'PROJECT_FOLDER_TAKEN',
  'PROJECT_FILE_INVALID',
  'SERVER_IN_USE',
  // Theming design §10. THEME_EXISTS carries data: { id }; THEME_INVALID carries data: { reason, line? }.
  'THEME_EXISTS',
  'THEME_INVALID',
  // Suite principles and shell design §3.2 and §4.4. EGRESS_DENIED carries data: EgressDeniedData
  // (EgressDeniedDataSchema, egress.ts); PREVIEW_REQUIRED carries data: PreviewRequiredData
  // (PreviewRequiredDataSchema, protection.ts), except from review.submit.post, whose sign-off has no risk class:
  // SignOffPreviewRequiredData (SignOffPreviewRequiredDataSchema, applets/review/submit.ts).
  'EGRESS_DENIED',
  'PREVIEW_REQUIRED',
  // Review design §3.6. The first three are worded for any code host (accounts.ts): ACCOUNT_REQUIRED carries
  // AccountRequiredData, REMOTE_FORBIDDEN RemoteForbiddenData, RATE_LIMITED RateLimitedData; REVIEW_STALE carries
  // ReviewStaleData (applets/review/submit.ts).
  'ACCOUNT_REQUIRED',
  'REMOTE_FORBIDDEN',
  'RATE_LIMITED',
  'REVIEW_STALE',
  // Deploy applet design §3.8. DEPLOY_LOCKED carries data: DeployLockedData; DEPLOY_TARGET_INVALID carries data:
  // DeployTargetInvalidData (both in applets/deploy/targets.ts).
  'DEPLOY_LOCKED',
  'DEPLOY_TARGET_INVALID',
] as const satisfies readonly SuiteErrorCode[];

export const SuiteErrorCodeSchema = z.enum(SUITE_ERROR_CODES);

export const SuiteErrorSchema = z.object({
  code: SuiteErrorCodeSchema,
  message: z.string(),
  detail: z.string().optional(),
  hint: z.string().optional(),
  engineCode: z.string().optional(),
  position: z.object({ offset: z.number(), line: z.number(), column: z.number() }).optional(),
  retryable: z.boolean(),
  data: z.record(z.string(), z.unknown()).optional(),
});

/**
 * A SuiteError that can be thrown. Inside a process, errors are thrown as this class (lint forbids throwing plain
 * objects); on a port they always travel as a plain SuiteError (`toPlainSuiteError`).
 */
export class SuiteErrorException extends Error implements SuiteError {
  readonly code: SuiteErrorCode;
  readonly retryable: boolean;
  readonly detail?: string;
  readonly hint?: string;
  readonly engineCode?: string;
  readonly position?: { offset: number; line: number; column: number };
  readonly data?: Record<string, unknown>;

  constructor(error: SuiteError) {
    super(error.message);
    this.name = 'SuiteError';
    this.code = error.code;
    this.retryable = error.retryable;
    if (error.detail !== undefined) this.detail = error.detail;
    if (error.hint !== undefined) this.hint = error.hint;
    if (error.engineCode !== undefined) this.engineCode = error.engineCode;
    if (error.position !== undefined) this.position = error.position;
    if (error.data !== undefined) this.data = error.data;
  }

  toJSON(): SuiteError {
    return toPlainSuiteError(this);
  }
}

/** Creates a throwable SuiteError (spec 04 §7). `retryable` defaults to false. */
export function suiteError(
  code: SuiteErrorCode,
  message: string,
  extras: Partial<Omit<SuiteError, 'code' | 'message'>> = {},
): SuiteErrorException {
  return new SuiteErrorException({ ...extras, code, message, retryable: extras.retryable ?? false });
}

const CODES: ReadonlySet<string> = new Set(SUITE_ERROR_CODES);

/** True for a plain SuiteError (from a port) and for a thrown SuiteErrorException. */
export function isSuiteError(value: unknown): value is SuiteError {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown; retryable?: unknown };
  return (
    typeof candidate.code === 'string' &&
    CODES.has(candidate.code) &&
    typeof candidate.message === 'string' &&
    typeof candidate.retryable === 'boolean'
  );
}

/** A plain, JSON-compatible copy of a SuiteError, with only the contract's fields (safe to post on a port). */
export function toPlainSuiteError(error: SuiteError): SuiteError {
  const plain: SuiteError = { code: error.code, message: error.message, retryable: error.retryable };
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
export function toSuiteError(value: unknown, fallbackMessage = 'Internal error'): SuiteError {
  if (isSuiteError(value)) return toPlainSuiteError(value);
  return { code: 'INTERNAL', message: fallbackMessage, retryable: false };
}
