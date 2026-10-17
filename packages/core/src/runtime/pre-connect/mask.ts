import { isSuiteError, SuiteErrorException, toPlainSuiteError } from '@suite/contracts';

// Database 1.x §7.4 row 9: masking a pre-connect command's secrets in the error output it wrote, and in the errors of
// connects signed in with its output. Unlike `scrub` (transfer/tools/secrets.ts), which replaces one secret after
// another, this masks the union of every match, so secrets that overlap, touch or repeat into each other leave nothing
// behind.

/**
 * `text` with every occurrence of every non-empty secret (overlapping occurrences included) masked, and its first
 * `maskFirst` and last `maskLast` characters (where cutting the text can have left part of a secret): each run of
 * masked characters becomes one `***`. Matches are found in the whole text, so one that starts among the first
 * characters or ends among the last is still masked whole.
 */
export function maskSecrets(text: string, secrets: readonly string[], maskFirst = 0, maskLast = 0): string {
  // +1 where a match starts, −1 where it ends: a character is masked while the running sum is above 0.
  const depth = new Int32Array(text.length + 1);
  let found = false;
  if (maskFirst > 0 && text.length > 0) {
    depth[0] = 1;
    depth[Math.min(maskFirst, text.length)] = -1;
    found = true;
  }
  if (maskLast > 0 && text.length > 0) {
    const from = Math.max(0, text.length - maskLast);
    depth[from] = depth[from]! + 1;
    depth[text.length] = depth[text.length]! - 1;
    found = true;
  }
  for (const secret of secrets) {
    if (!secret) continue;
    for (let at = text.indexOf(secret); at !== -1; at = text.indexOf(secret, at + 1)) {
      depth[at] = depth[at]! + 1;
      depth[at + secret.length] = depth[at + secret.length]! - 1;
      found = true;
    }
  }
  if (!found) return text;
  const parts: string[] = [];
  let open = 0;
  let masked = false;
  let plainFrom = 0;
  for (let i = 0; i < text.length; i++) {
    open += depth[i]!;
    if (open > 0 && !masked) {
      parts.push(text.slice(plainFrom, i), '***');
      masked = true;
    } else if (open === 0 && masked) {
      plainFrom = i;
      masked = false;
    }
  }
  if (!masked) parts.push(text.slice(plainFrom));
  return parts.join('');
}

/** Every string inside `value` (keys included), however deep. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...strings(inner)]);
}

/**
 * `error` with every secret masked in its message, detail, hint and string `data` values; a `data` entry of another
 * kind that holds one is dropped. A driver's sign-in error names the user it tried, and the credentials output's user
 * is never shown. Anything but a SuiteError is passed on as is: the boundary makes it INTERNAL, dropping its text.
 */
export function maskError(error: unknown, secrets: readonly string[]): unknown {
  const values = secrets.filter(Boolean);
  if (!isSuiteError(error)) return error;
  const holds = (value: unknown) =>
    strings(value).some((text) => values.some((secret) => text.includes(secret)));
  const plain = toPlainSuiteError(error);
  if (!holds([plain.message, plain.detail, plain.hint, plain.data])) return error;
  const mask = (text: string) => maskSecrets(text, values);
  if (plain.detail !== undefined) plain.detail = mask(plain.detail);
  if (plain.hint !== undefined) plain.hint = mask(plain.hint);
  if (plain.data !== undefined)
    plain.data = Object.fromEntries(
      Object.entries(plain.data).flatMap(([key, value]) => {
        if (typeof value === 'string') return [[key, mask(value)]];
        return holds(value) ? [] : [[key, value]];
      }),
    );
  return new SuiteErrorException({ ...plain, message: mask(plain.message) });
}
