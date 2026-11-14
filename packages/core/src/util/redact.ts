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

/**
 * A URL's password, its scheme and user kept (`mysql://root:pw@db`, security review of #405). The user runs to the
 * first `:`, the password to the last `@` before the host's end, so an `@` in either stays out of the host. A scheme
 * starts only where none could, and runs to 32 characters at most; each `://` ends the scan before it, so the whole
 * is linear.
 */
const URL_PASSWORD = /(?<![A-Za-z0-9+.-])([A-Za-z][A-Za-z0-9+.-]{0,31}:\/\/[^\s/?#:]*:)[^\s/?#]+@/g;
/** A scheme and a credential after it, as sent (`Bearer <token>`, `Basic <base64>`): never a plain lowercase word. */
const AUTH_SCHEME = /\b(Bearer|Basic|Token)\s+(?![a-z]+(?![A-Za-z0-9._~+/=-]))[A-Za-z0-9._~+/=-]{8,}/g;
/**
 * A JSON Web Token: three base64url parts, the first a JSON object's (`eyJ`). Anchored where a run starts, so a run of
 * `eyJ-eyJ-…` is tried once, not at every `eyJ` in it (security review of #365: linear on a megabyte).
 */
export const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
/**
 * A key and its separator: `key=`, `key:`, `"key": `, `'key': ` or MySQL's `` `key` = `` (a query string, a cookie, a
 * log line, JSON, a logged query).
 */
const KEY = /(?<![A-Za-z0-9_.-])(["'`]?)([A-Za-z][A-Za-z0-9_.-]{0,63})\1\s{0,8}[:=]\s{0,8}/g;
/** The value after a key: quoted to its closing quote (or the line's end), else to a space or a delimiter. */
const VALUE = /"(?:[^"\\\n]|\\.)*("?)|'(?:[^'\\\n]|\\.)*('?)|[^\s"'&,;}<>]+/y;
/** A long run of base64 or hex with a digit in it: a token, a key, a hash. */
const OPAQUE = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
/** Session cookies, which isSecretKeyName doesn't name: PHPSESSID, JSESSIONID, laravel_session, connect.sid … */
const SESSION_KEY = /^(?:php|j|asp\.net_)?sess(?:ion)?(?:_?id)?$|^connect\.sid$|^sid$|_session$/i;

/** A presigned AWS URL's secret parts (an RDS IAM token, WP 5.19): its signature, session token and access key. */
const AMZ_SECRET_PARAM = /^x-amz-(?:signature|security-token|credential)$/i;

/** A secret's confirmation field (`password_confirmation`, Laravel's register form): as secret as the secret. */
const CONFIRMATION = /[_.-]?confirm(?:ation)?$/i;

/**
 * A field whose value is a secret: a secret-looking name, a session cookie, a presigned URL's secret part, or a
 * secret's confirmation.
 */
export function isSecretField(key: string): boolean {
  if (isSecretKeyName(key) || SESSION_KEY.test(key) || AMZ_SECRET_PARAM.test(key)) return true;
  const base = key.replace(CONFIRMATION, '');
  return base !== key && base !== '' && isSecretKeyName(base);
}

const secretKey = isSecretField;

/**
 * Each secret key's value as [redacted], quotes kept. A key that isn't secret costs only its own length: its value is
 * scanned for keys of its own (`Cookie: PHPSESSID=…`), and a secret key's value is read once, so the whole is linear.
 */
function redactKeyed(text: string): string {
  let out = '';
  let last = 0;
  KEY.lastIndex = 0;
  for (let found = KEY.exec(text); found !== null; found = KEY.exec(text)) {
    if (!secretKey(found[2]!)) continue;
    VALUE.lastIndex = KEY.lastIndex;
    const value = VALUE.exec(text);
    // Nothing after the separator, or a scheme whose credential AUTH_SCHEME judges.
    if (value === null || /^(?:Bearer|Basic|Token)$/.test(value[0])) continue;
    const quote = value[0][0] === '"' || value[0][0] === "'" ? value[0][0] : '';
    const closed = (value[1] ?? value[2] ?? '') === '' ? '' : quote;
    out += `${text.slice(last, KEY.lastIndex)}${quote}${REDACTED}${closed}`;
    last = VALUE.lastIndex;
    KEY.lastIndex = VALUE.lastIndex;
  }
  return out + text.slice(last);
}

/** An AWS secret access key: 40 characters of base64, slashes among them, mixing upper and lower case and digits. */
const AWS_SECRET = /^(?=[A-Za-z0-9+/]{40}$)(?=.*[a-z])(?=.*[A-Z])/;

/**
 * A run OPAQUE found, unless it is a path: one with a slash is opaque only when it is shaped like an AWS secret key
 * (security review of #405) or a part of it is opaque (16 or more characters mixing upper and lower case and digits,
 * or holding a digit after a secret-looking part, as a token after `/reset-password/` does), so `/api/v2/orders/128`,
 * `node_modules/react-dom/cjs` and a hex file name stay.
 */
function opaque(run: string): boolean {
  if (run === REDACTED || !/\d/.test(run)) return false;
  if (!run.includes('/') || AWS_SECRET.test(run)) return true;
  const parts = run.split('/');
  return parts.some(
    (part, at) =>
      part.length >= 16 &&
      /\d/.test(part) &&
      ((/[a-z]/.test(part) && /[A-Z]/.test(part)) || (at > 0 && isSecretField(parts[at - 1]!))),
  );
}

/**
 * Review Phase 3 plan §3.1.6: text a page or a server wrote (a console line, an error), with anything shaped like a
 * secret replaced by [redacted]: a URL's password, a bearer or basic credential, a JWT, the value of a secret-looking
 * key (`password=`, `password: `, `"api_key":`, a session cookie), and a run of 32 or more base64 or hex characters
 * holding a digit that isn't a path. Linear in the text's length, whatever it holds (security review of #365). For
 * text whose secrets aren't known by value (redactTexts is for those); `sites`' request inspector uses it too.
 */
export function redactSecretShapes(text: string): string {
  return redactKeyed(
    text
      .replace(URL_PASSWORD, (_match, start: string) => `${start}${REDACTED}@`)
      .replace(AUTH_SCHEME, (_match, scheme: string) => `${scheme} ${REDACTED}`)
      .replace(JWT, REDACTED),
  ).replace(OPAQUE, (run) => (opaque(run) ? REDACTED : run));
}
