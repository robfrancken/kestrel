import type { AiRequest } from '@suite/contracts';

import { redactSecretShapes, redactTexts } from '#core/util/redact';
import { cutUtf8 } from '#core/util/utf8';

// The error part of an AI context (WP 5.16 plan §3.3.2, approval change 3): the message, hint, engine code and position
// of a failed statement. The message and the hint lose the connection's user, password and host and each SSH hop's
// user and host (`secrets`, read by the core from the connection, never sent by the renderer), then anything shaped like
// a secret, and are cut to 2 KiB between them. An engine's message can still quote a value; the policy text says so.

export const ERROR_TEXT_MAX_BYTES = 2048;

export type SentError = NonNullable<AiRequest['error']>;

export function sendableError(
  error: SentError,
  secrets: readonly string[],
): { error: SentError; cut: boolean } {
  const scrub = (text: string): string => redactSecretShapes(redactTexts(text, secrets));
  const fullMessage = scrub(error.message);
  const message = cutUtf8(fullMessage, ERROR_TEXT_MAX_BYTES);
  const fullHint = error.hint === null ? null : scrub(error.hint);
  const hint =
    fullHint === null ? null : cutUtf8(fullHint, ERROR_TEXT_MAX_BYTES - Buffer.byteLength(message));
  return {
    error: { message, hint, engineCode: error.engineCode, position: error.position },
    cut: message !== fullMessage || hint !== fullHint,
  };
}
