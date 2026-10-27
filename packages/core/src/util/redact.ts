import { isSecretKeyName } from '@suite/contracts';

// Secrets out of text the user sees (WP 5.13, shared with WP 5.11): each value of four characters or more becomes
// [redacted]. Shorter ones are left, as replacing them would garble the message more than it hides. The longest go
// first, so a value inside another is never left half replaced. Review Phase 3 PR 8 adds redactSecretShapes, for text
// whose secrets aren't known by value.

export const REDACTED = '[redacted]';
const MIN_LENGTH = 4;

export function redactTexts(text: string, values: readonly string[]): string {
  let redacted = text;
  const longestFirst = [...new Set(values)]
    .filter((v) => v.length >= MIN_LENGTH)
    .sort((a, b) => b.length - a.length);
  for (const value of longestFirst) redacted = redacted.replaceAll(value, REDACTED);
  return redacted;
}

/** A scheme and a credential after it: `Bearer <token>`, `Basic <base64>`. */
const AUTH_SCHEME = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
/** A JSON Web Token: three base64url parts, the first a JSON object's (`eyJ`). */
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
/** `key=value`, as in a query string or a log line. */
const PAIR = /\b([A-Za-z][A-Za-z0-9_.-]{0,63})=([^\s&"'<>]+)/g;
/** `"key": "value"`, as in JSON. */
const JSON_FIELD = /"([A-Za-z][A-Za-z0-9_.-]{0,63})"(\s*:\s*)"((?:[^"\\]|\\.){0,4096})"/g;
/** A long run of base64 or hex with a digit in it: a token, a key, a hash. */
const OPAQUE = /[A-Za-z0-9+/_-]{32,}={0,2}/g;

/**
 * Review Phase 3 plan §3.1.6: text a page or a server wrote (a console line, an error), with anything shaped like a
 * secret replaced by [redacted]: a bearer or basic credential, a JWT, the value of a secret-looking key (`password=`,
 * `"api_key":`), and a run of 32 or more base64 or hex characters holding a digit. For text whose secrets aren't known
 * by value (redactTexts is for those); `sites`' request inspector uses it too.
 */
export function redactSecretShapes(text: string): string {
  return text
    .replace(AUTH_SCHEME, (_match, scheme: string) => `${scheme} ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(JSON_FIELD, (match, key: string, colon: string) =>
      isSecretKeyName(key) ? `"${key}"${colon}"${REDACTED}"` : match,
    )
    .replace(PAIR, (match, key: string) => (isSecretKeyName(key) ? `${key}=${REDACTED}` : match))
    .replace(OPAQUE, (run) => (/\d/.test(run) && run !== REDACTED ? REDACTED : run));
}
