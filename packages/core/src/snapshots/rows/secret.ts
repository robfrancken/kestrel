import { isSecretField } from '#core/util/redact';

// The columns a step diff shows as [redacted] (capture and snapshot design §14, WP 13.19b): §13.1's secret names, as
// whole words of the column name (`password`, `token`, which `remember_token` and `api_token` hold, `secret`, and
// `two_factor_*`), and any field the core's redactor treats as a secret (isSecretField: `api_key`, `private_key`, a
// session id, a secret's confirmation, …).

const SECRET_WORDS: ReadonlySet<string> = new Set(['password', 'token', 'secret']);

/** A column name's words: split at anything but letters and digits, and at a camelCase step. */
const wordsOf = (name: string): string[] =>
  name
    .split(/[^A-Za-z0-9]+|(?<=[a-z0-9])(?=[A-Z])/)
    .filter((word) => word.length > 0)
    .map((word) => word.toLowerCase());

export function isSecretColumn(name: string): boolean {
  const words = wordsOf(name);
  return (
    words.some((word) => SECRET_WORDS.has(word)) ||
    (words[0] === 'two' && words[1] === 'factor') ||
    isSecretField(name)
  );
}
