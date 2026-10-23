// Plan §3.1.3 (WP 13.8): a command line from a project's scripts as the argv a POSIX shell would split it into. The
// recipe runs argv without a shell, so a line that needs the shell for anything more than splitting and quoting gives
// null, never an approximation: an operator or redirection (`&&`, `|`, `;`, `&`, `>`, `<`), a substitution or expansion
// (`$`, a backquote, a glob, a leading `~`), a subshell, a comment, an environment assignment, a line break or an
// unclosed quote.

/** Characters that mean shell syntax outside quotes. */
const SYNTAX = /[|&;<>()$`*?[\]]/;
/** Characters that are syntax at the start of a word. */
const WORD_START = /[#~]/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

export function shellWords(line: string): string[] | null {
  const words: string[] = [];
  let word: string | null = null;
  let quote: "'" | '"' | null = null;
  for (let at = 0; at < line.length; at++) {
    const char = line.charAt(at);
    if (char === '\n' || char === '\r') return null;
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (quote === '"') {
      const next = line.charAt(at + 1);
      if (char === '"') quote = null;
      else if (char === '$' || char === '`') return null;
      else if (char === '\\' && /["\\$`]/.test(next)) {
        word += next;
        at++;
      } else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (char === '\\') {
      const next = line.charAt(at + 1);
      if (next === '' || next === '\n' || next === '\r') return null;
      word = (word ?? '') + next;
      at++;
    } else if (char === ' ' || char === '\t') {
      if (word !== null) words.push(word);
      word = null;
    } else if (SYNTAX.test(char) || (word === null && WORD_START.test(char))) {
      return null;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (quote !== null) return null;
  if (word !== null) words.push(word);
  return words.length === 0 || ASSIGNMENT.test(words[0] ?? '') ? null : words;
}
