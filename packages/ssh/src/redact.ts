// Redaction for debug events and error messages (spec 01 §4.10, §7): no password, passphrase, one-time code or key
// material leaves @suite/ssh. Known secrets are removed literally; key blocks and password-like assignments are
// removed by pattern even when they were never registered.

const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const PUTTY_PRIVATE_LINES = /Private-Lines: \d+\r?\n(?:[A-Za-z0-9+/=]+\r?\n?)+(?:Private-MAC: \S+)?/g;
const ASSIGNMENT = /\b(password|passphrase|passwd|secret)(\s*[=:]\s*)("[^"]*"|'[^']*'|\S+)/gi;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class Redactor {
  private readonly secrets = new Set<string>();

  /** Registers a secret value; empty and missing values are ignored. */
  add(secret: string | null | undefined): void {
    if (secret) this.secrets.add(secret);
  }

  redact(text: string): string {
    let result = text
      .replace(PRIVATE_KEY_BLOCK, '[redacted private key]')
      .replace(PUTTY_PRIVATE_LINES, '[redacted private key]');
    // Longest first, so a secret that contains another is removed whole.
    for (const secret of [...this.secrets].sort((a, b) => b.length - a.length)) {
      result = result.replace(new RegExp(escape(secret), 'g'), '[redacted]');
    }
    return result.replace(
      ASSIGNMENT,
      (_whole, name: string, separator: string) => `${name}${separator}[redacted]`,
    );
  }
}
