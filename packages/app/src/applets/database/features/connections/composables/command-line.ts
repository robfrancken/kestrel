// "Paste a command line…" (database 1.x §7.1): splits a pasted line into the pre-connect command and its arguments
// for the user to review. The command never runs through a shell, so nothing is expanded here either: `$VAR`, `~`,
// globs, pipes and `;` stay literal words.

const WHITESPACE = new Set([' ', '\t', '\n', '\r']);
/** What a backslash escapes inside double quotes (POSIX); before anything else it stays a backslash. */
const DOUBLE_QUOTE_ESCAPES = new Set(['"', '\\', '$', '`']);

/** The length of a line break at `at` ('\n' or '\r\n'), or 0. */
const lineBreak = (line: string, at: number): number =>
  line[at] === '\n' ? 1 : line[at] === '\r' && line[at + 1] === '\n' ? 2 : 0;

/**
 * POSIX-style quotes: '…' is literal; "…" lets a backslash escape `"`, `\`, `$`, `` ` `` and a line break; outside
 * quotes a backslash escapes the next character, and a backslash before a line break joins the lines. Words split on
 * unquoted whitespace; empty quotes are an empty word. The first word becomes the command.
 */
export function splitCommandLine(
  line: string,
): { command: string; args: string[] } | { error: 'unterminatedQuote' | 'empty' } {
  const words: string[] = [];
  let word = '';
  // A word has started, even if it is still empty (`''`).
  let inWord = false;
  let at = 0;
  while (at < line.length) {
    const char = line[at] as string;
    if (WHITESPACE.has(char)) {
      if (inWord) words.push(word);
      word = '';
      inWord = false;
      at++;
    } else if (char === '\\') {
      const joined = lineBreak(line, at + 1);
      if (joined > 0) at += 1 + joined;
      else {
        // A trailing backslash has nothing to escape: it stays.
        word += line[at + 1] ?? '\\';
        inWord = true;
        at += 2;
      }
    } else if (char === "'") {
      const end = line.indexOf("'", at + 1);
      if (end === -1) return { error: 'unterminatedQuote' };
      word += line.slice(at + 1, end);
      inWord = true;
      at = end + 1;
    } else if (char === '"') {
      inWord = true;
      at++;
      for (;;) {
        if (at >= line.length) return { error: 'unterminatedQuote' };
        const inner = line[at] as string;
        if (inner === '"') break;
        if (inner === '\\') {
          const joined = lineBreak(line, at + 1);
          const next = line[at + 1];
          if (joined > 0) {
            at += 1 + joined;
            continue;
          }
          if (next !== undefined && DOUBLE_QUOTE_ESCAPES.has(next)) {
            word += next;
            at += 2;
            continue;
          }
        }
        word += inner;
        at++;
      }
      at++;
    } else {
      word += char;
      inWord = true;
      at++;
    }
  }
  if (inWord) words.push(word);
  const [command, ...args] = words;
  return command === undefined ? { error: 'empty' } : { command, args };
}
