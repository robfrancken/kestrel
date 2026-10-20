// The one way the core puts a value into POSIX shell text (reviewing-for-security; the `suite/no-shell-string` rule
// trusts calls named shellQuote). Builders that write remote scripts quote every value they insert with it.

/**
 * Single-quotes `text` as one POSIX shell word: the shell reads it back byte for byte, with no expansion. A NUL can't
 * be passed through a shell word, so it throws instead.
 */
export function shellQuote(text: string): string {
  if (text.includes('\0')) throw new Error('A shell word cannot contain NUL');
  return `'${text.replace(/'/g, `'\\''`)}'`;
}
