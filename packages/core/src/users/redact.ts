import { SuiteErrorException, type SecurityOperation, toPlainSuiteError } from '@suite/contracts';

import { asSuiteError } from '#core/runtime/managed-session';
import { REDACTED, redactTexts } from '#core/util/redact';

// Passwords out of what users.apply reports (WP 5.11 plan §2.6): each password of the batch, in the forms a dialect
// writes it as a literal (quotes doubled or backslash-escaped, backslashes doubled), and anything shaped like a
// verifier or a hash, become [redacted] in errors and in console entries' error text. A MySQL syntax error quotes
// the statement near the error, so a password can reach a message.

/** Verifiers and hashes as servers write them: SCRAM, md5, MySQL's native `*…` and caching_sha2 `$A$…`. */
const HASHES = /SCRAM-SHA-256\$[^\s'"]+|md5[0-9a-f]{32}|\*[0-9A-F]{40}|\$A\$\d{3}\$[^\s'"]+/g;

/** Every password a batch carries. */
export function passwordsOf(ops: readonly SecurityOperation[]): string[] {
  return ops.flatMap((op) => {
    if (op.kind === 'setPassword') return [op.password];
    if (op.kind === 'createPrincipal' && op.principal.password !== undefined) return [op.principal.password];
    return [];
  });
}

/** A password as a literal can hold it. */
function literalForms(password: string): string[] {
  const forms = new Set<string>();
  for (const quotes of [password, password.replaceAll("'", "''"), password.replaceAll("'", "\\'")])
    for (const form of [quotes, quotes.replaceAll('\\', '\\\\')]) forms.add(form);
  // Doubling backslashes after escaping a quote with one doubles that one too: keep the escaped quote whole.
  forms.add(password.replaceAll('\\', '\\\\').replaceAll("'", "\\'"));
  return [...forms];
}

/**
 * Whether `text` shows a password of the batch, in any literal form, or anything shaped like a verifier or a hash
 * (review of #232: buildSecurity's check of display text and warnings). Passwords under four characters aren't
 * looked for, as redaction leaves them.
 */
export function showsSecret(text: string, passwords: readonly string[]): boolean {
  return redactSecrets(text, passwords) !== text;
}

export function redactSecrets(text: string, passwords: readonly string[]): string {
  return redactTexts(text, passwords.flatMap(literalForms)).replace(HASHES, REDACTED);
}

/** `error` as a SuiteError with its message, detail and hint redacted; anything else loses its text (INTERNAL). */
export function redactedError(error: unknown, passwords: readonly string[]): SuiteErrorException {
  const failure = toPlainSuiteError(asSuiteError(error));
  const redact = (text: string): string => redactSecrets(text, passwords);
  return new SuiteErrorException({
    ...failure,
    message: redact(failure.message),
    ...(failure.detail === undefined ? {} : { detail: redact(failure.detail) }),
    ...(failure.hint === undefined ? {} : { hint: redact(failure.hint) }),
  });
}
