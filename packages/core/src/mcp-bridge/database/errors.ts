import { brand } from '@suite/brand';
import {
  isSuiteError,
  MCP_REASONS,
  suiteError,
  type SuiteError,
  type SuiteErrorCode,
  type SuiteErrorException,
} from '@suite/contracts';

import { redactSecretShapes, redactTexts } from '#core/util/redact';
import { cutUtf8 } from '#core/util/utf8';

// WP 5.18 plan §3.4.1 and the approval's change 5: what an agent hears when its call fails. Errors while connecting
// become fixed codes with {brand}'s own text, never the driver's host, user or port. A statement's error keeps its
// code and SQLSTATE, and its text passes through redactTexts with the connection's own user, host and password and
// each SSH hop's user and host (review of #477), then redactSecretShapes, and is cut to 2 KiB, before it leaves. A bridge refusal keeps its reason and its text, which are the
// core's own.

const openInApp = `Open the connection in ${brand.name} to see why.`;
/** A statement error's text, and its hint, at most (plan §3.4.1). */
const ERROR_TEXT_MAX_BYTES = 2048;

/** The text for each code a connection's open can fail with: what happened, and what the user can do in the app. */
const CONNECT_TEXT: Partial<Record<SuiteErrorCode, [message: string, hint: string]>> = {
  SECRET_UNAVAILABLE: [
    'This connection needs a password that isn’t saved',
    `Connect once in ${brand.name} and save the password.`,
  ],
  SSH_HOST_KEY_UNKNOWN: [
    'The SSH host key hasn’t been accepted yet',
    `Connect once in ${brand.name} and accept the host key.`,
  ],
  SSH_HOST_KEY_MISMATCH: [
    'The SSH host key has changed',
    `Open the connection in ${brand.name} to review it.`,
  ],
  READ_ONLY_VIOLATION: [
    'This needs a person to confirm it',
    `Do it in ${brand.name}, where you can confirm.`,
  ],
  AUTH_FAILED: ['The database didn’t accept the saved sign-in', openInApp],
  CONNECTION_REFUSED: ['The database refused the connection', openInApp],
  CONNECTION_TIMEOUT: ['Connecting to the database timed out', openInApp],
  CONNECTION_LOST: ['The connection to the database was lost', 'Try again.'],
  TLS_ERROR: ['The secure connection to the database failed', openInApp],
  DATABASE_NOT_FOUND: ['The database wasn’t found', openInApp],
  SSH_CONNECT_FAILED: ['The SSH tunnel to the database failed', openInApp],
  SSH_AUTH_FAILED: ['The SSH tunnel to the database failed', openInApp],
  SSH_TUNNEL_FAILED: ['The SSH tunnel to the database failed', openInApp],
  SSH_CONFIG_ERROR: ['The SSH tunnel to the database failed', openInApp],
  PROMPT_CANCELLED: ['Cancelled', 'Try again.'],
  CANCELLED: ['Cancelled', 'Try again.'],
};

const reasonOf = (error: SuiteError): string | null => {
  const reason = (error.data as { reason?: unknown } | undefined)?.reason;
  return typeof reason === 'string' && (MCP_REASONS as readonly string[]).includes(reason) ? reason : null;
};

/** An error while opening a connection, as a fixed code and text. */
export function connectFailure(error: unknown): SuiteErrorException {
  if (!isSuiteError(error))
    return suiteError('INTERNAL', 'Connecting to the database failed', { hint: openInApp });
  const [message, hint] = CONNECT_TEXT[error.code] ?? ['Connecting to the database failed', openInApp];
  const reason = reasonOf(error);
  return suiteError(error.code, message, { hint, ...(reason === null ? {} : { data: { reason } }) });
}

/**
 * Any error of a bridge call on a connection, scrubbed of `secrets` (its user, host and password, and each SSH hop's
 * user and host), then of secret shapes: known values first, so a shape inside one can't leave the rest behind.
 */
export function agentError(error: unknown, secrets: readonly string[]): SuiteErrorException {
  if (!isSuiteError(error)) return suiteError('INTERNAL', 'The database driver failed unexpectedly');
  const reason = reasonOf(error);
  if (reason !== null)
    return suiteError(error.code, error.message, {
      ...(error.hint === undefined ? {} : { hint: error.hint }),
      data: { reason },
    });
  if (error.code !== 'READ_ONLY_VIOLATION' && CONNECT_TEXT[error.code]) return connectFailure(error);
  const scrub = (text: string): string =>
    cutUtf8(redactSecretShapes(redactTexts(text, secrets)), ERROR_TEXT_MAX_BYTES);
  return suiteError(error.code, scrub(error.message), {
    ...(error.hint === undefined ? {} : { hint: scrub(error.hint) }),
    ...(error.engineCode === undefined ? {} : { engineCode: error.engineCode }),
  });
}
