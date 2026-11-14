import { isSecretField } from '#core/util/redact';

// Secret columns and session tables (capture and snapshot design §13.1 and §14, WPs 13.19b and 13.19c): what a step
// diff shows as [redacted] and what a masked clone always masks. A secret column has one of §13.1's secret names, or
// one the #374 review added, as whole words of its name (`password`, `pwd`, `token`, which `remember_token` and
// `api_token` hold, `secret`, `salt`, `pin`, `otp_code`, `stripe_key`, and `two_factor_*`), or is a field the core's
// redactor treats as a secret (isSecretField: `api_key`, `private_key`, a session id, a secret's confirmation, …).

/** Each name as its words, matched as a run of the column name's words. */
const SECRET_NAMES: readonly (readonly string[])[] = [
  ['password'],
  ['pwd'],
  ['token'],
  ['secret'],
  ['salt'],
  ['pin'],
  ['otp', 'code'],
  ['stripe', 'key'],
];

/** A column name's words: split at anything but letters and digits, and at a camelCase step. */
export const wordsOf = (name: string): string[] =>
  name
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());

export const hasRun = (words: readonly string[], run: readonly string[]): boolean =>
  words.some((_, start) => run.every((word, n) => words[start + n] === word));

export function isSecretColumn(name: string): boolean {
  const words = wordsOf(name);
  return (
    SECRET_NAMES.some((run) => hasRun(words, run)) ||
    (words[0] === 'two' && words[1] === 'factor') ||
    isSecretField(name)
  );
}

/** The column each framework's session table keeps its sessions in. */
const SESSION_PAYLOADS: ReadonlySet<string> = new Set(['payload', 'data', 'session_data']);

/**
 * A framework's session table (the #374 review): Laravel's and Rails' `sessions`, Django's `django_session`, holding
 * their payload column, so a training app's `sessions` isn't one. Every row is a secret: no value of it is kept.
 */
export const isSessionTable = (name: string, columns: readonly string[]): boolean =>
  /^(?:sessions|django_session)$/i.test(name) &&
  columns.some((column) => SESSION_PAYLOADS.has(column.toLowerCase()));

/** Whether a table may be a framework's session table, by its name alone: its columns tell (isSessionTable). */
export const mayBeSessionTable = (name: string): boolean => isSessionTable(name, [...SESSION_PAYLOADS]);
