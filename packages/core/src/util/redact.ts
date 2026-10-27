import { isSecretKeyName } from '@suite/contracts';

// Secrets out of text the user sees (WP 5.13, shared with WP 5.11): each value of four characters or more becomes
// [redacted]. Shorter ones are left, as replacing them would garble the message more than it hides. The longest go
// first, so a value inside another is never left half replaced.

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

// Capture and snapshot design §5.1: free text (log and exception messages, mail and other text bodies) loses the
// shapes secrets come in, whatever their key: bearer and basic credentials, JWTs, a secret-looking key's value (as
// `key=value`, `key: value` or JSON's `"key":"value"`), and long hex or base64 runs.
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi;
const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g;
const JSON_PAIR = /"([^"\\]{1,128})"(\s*:\s*)"((?:[^"\\]|\\.)*)"/g;
const KEY_VALUE = /\b([A-Za-z_][\w.-]{0,127})(\s*[=:]\s*)([^\s&,;"']+)/g;
const HEX_RUN = /\b[0-9a-fA-F]{32,}\b/g;
const BASE64_RUN = /[A-Za-z0-9+/_-]{40,}={0,2}/g;

export function redactSecretShapes(text: string): string {
  return text
    .replace(BEARER, `$1 ${REDACTED}`)
    .replace(JWT, REDACTED)
    .replace(JSON_PAIR, (all, key: string, sep: string) =>
      isSecretKeyName(key) ? `"${key}"${sep}"${REDACTED}"` : all,
    )
    .replace(KEY_VALUE, (all, key: string, sep: string) =>
      isSecretKeyName(key) ? `${key}${sep}${REDACTED}` : all,
    )
    .replace(HEX_RUN, REDACTED)
    .replace(BASE64_RUN, (run) => (/\d/.test(run) && /[A-Za-z]/.test(run) ? REDACTED : run));
}
