import { suiteError, type SuiteError, type SuiteErrorException } from '@suite/contracts';
import type { ProtocolMethod } from '@suite/driver-api/protocol';

import { redactSecretShapes, redactTexts } from '../util/redact';
import { cutUtf8 } from '../util/utf8';
import type { ResultOf } from './client';
import {
  DRIVER_LABEL_MAX_CHARS,
  ERROR_DETAIL_MAX_BYTES,
  ERROR_MESSAGE_MAX_BYTES,
  SECRET_LINGER_MS,
} from './limits';

// The secrets a driver was given (WP 5.1 §3.7): each live session's password and TLS key, and those of sessions closed
// in the last minute. Every text the driver sends back goes through `redact` before anything logs, shows or keeps it:
// stderr, errors, notices, introspection statements, server versions, result commands, its own name and version.
// The client cleans errors and results with the helpers at the end of this file.

export interface SecretSet {
  /** Adds a session's secrets; the returned function lets them go a minute later. */
  add: (values: readonly (string | null | undefined)[]) => () => void;
  /** `text` with every secret held, then anything shaped like a secret, replaced by [redacted]. */
  redact: (text: string) => string;
  /**
   * Whether `text` holds a secret held now (of a length redaction replaces) that `sent`, what the core itself sent,
   * doesn't: built SQL never may (review of #480), but a database or value named like the password comes back as the
   * core's own text (review of #493, M2).
   */
  holds: (text: string, sent?: string) => boolean;
  /** The longest secret held now, in characters: how far past a cut a secret can reach. */
  longest: () => number;
}

export function createSecretSet(lingerMs = SECRET_LINGER_MS): SecretSet {
  /** Each value, with how many sessions hold it. */
  const held = new Map<string, number>();
  const release = (values: readonly string[]): void => {
    for (const value of values) {
      const count = (held.get(value) ?? 1) - 1;
      if (count <= 0) held.delete(value);
      else held.set(value, count);
    }
  };
  return {
    add(values) {
      const kept = values.filter((value): value is string => typeof value === 'string' && value !== '');
      for (const value of kept) held.set(value, (held.get(value) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        setTimeout(() => release(kept), lingerMs).unref?.();
      };
    },
    redact: (text) => redactSecretShapes(redactTexts(text, [...held.keys()])),
    longest: () => Math.max(0, ...[...held.keys()].map((value) => value.length)),
    holds(text, sent = '') {
      const smuggled = [...held.keys()].filter((value) => !sent.includes(value));
      return redactTexts(text, smuggled) !== text;
    },
  };
}

/** An engine's own error code (SQLSTATE, an errno): anything else isn't kept. */
const ENGINE_CODE = /^[A-Za-z0-9_.-]{1,32}$/;

/**
 * A driver's error with its texts redacted and cut (§3.2.5): message 4 KiB, detail and hint 16 KiB each, and an
 * engine code only when it looks like one, redacted too (review of #480).
 */
export function cleanError(error: SuiteError, redact: (text: string) => string): SuiteErrorException {
  const cut = (text: string, max: number) => cutUtf8(redact(text), max);
  return suiteError(error.code, cut(error.message, ERROR_MESSAGE_MAX_BYTES), {
    retryable: error.retryable,
    ...(error.detail === undefined ? {} : { detail: cut(error.detail, ERROR_DETAIL_MAX_BYTES) }),
    ...(error.hint === undefined ? {} : { hint: cut(error.hint, ERROR_DETAIL_MAX_BYTES) }),
    ...(error.engineCode !== undefined && ENGINE_CODE.test(error.engineCode)
      ? { engineCode: redact(error.engineCode) }
      : {}),
    ...(error.position === undefined ? {} : { position: error.position }),
  });
}

/** The texts in a result that the driver wrote: redacted before the core sees them. */
export function cleanResult(
  method: ProtocolMethod,
  result: unknown,
  redact: (text: string) => string,
): unknown {
  const server = (info: { version: string; flavor: string | null }) => ({
    ...info,
    version: redact(info.version),
    flavor: info.flavor === null ? null : redact(info.flavor),
  });
  switch (method) {
    case 'initialize': {
      const answer = result as ResultOf<'initialize'>;
      const label = (text: string) => redact(text).slice(0, DRIVER_LABEL_MAX_CHARS);
      return {
        ...answer,
        driver: { name: label(answer.driver.name), version: label(answer.driver.version) },
      };
    }
    case 'session.open': {
      const answer = result as ResultOf<'session.open'>;
      const { backendId } = answer;
      return {
        ...answer,
        server: server(answer.server),
        backendId: backendId === null ? null : redact(backendId),
      };
    }
    case 'session.execute': {
      const answer = result as ResultOf<'session.execute'>;
      const { command, lastInsertId } = answer.result;
      const clean = (text: string | null) => (text === null ? null : redact(text));
      return {
        ...answer,
        result: { ...answer.result, command: clean(command), lastInsertId: clean(lastInsertId) },
      };
    }
    default:
      return result;
  }
}
