// The one way the core puts a value into POSIX shell text (reviewing-for-security; the `suite/no-shell-string` rule
// trusts calls named shellQuote). Builders that write remote scripts quote every value they insert with it. Sites'
// elevated scripts (Phase 3 plan §3.2.1) quote theirs with these too, or with powershellQuote and applescriptString.

/**
 * Single-quotes `text` as one POSIX shell word: the shell reads it back byte for byte, with no expansion. A NUL can't
 * be passed through a shell word, so it throws instead.
 */
export function shellQuote(text: string): string {
  if (text.includes('\0')) throw new Error('A shell word cannot contain NUL');
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** The characters PowerShell reads as a single quote: the ASCII one and the four typographic ones. */
const POWERSHELL_QUOTES = /['‘’‚‛]/g;

/**
 * Single-quotes `text` as one PowerShell string literal: nothing inside expands (no `$`, backtick or subexpression),
 * and each single quote, in any of the five forms PowerShell accepts, is doubled. A NUL throws.
 */
export function powershellQuote(text: string): string {
  if (text.includes('\0')) throw new Error('A PowerShell string cannot contain NUL');
  return `'${text.replace(POWERSHELL_QUOTES, (quote) => quote + quote)}'`;
}

/** Double-quotes `text` as one AppleScript string literal, escaping backslashes and double quotes. A NUL throws. */
export function applescriptString(text: string): string {
  if (text.includes('\0')) throw new Error('An AppleScript string cannot contain NUL');
  return `"${text.replace(/[\\"]/g, (char) => `\\${char}`)}"`;
}
