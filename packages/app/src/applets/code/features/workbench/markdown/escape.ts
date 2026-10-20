// Query-lens design §6.3: the Markdown export's text is the run's own: SQL, output, dumps, exception messages,
// scratchpad names and paths, any of which can hold Markdown or HTML. Nothing of it may close a fence, start a heading
// or a list, break a table row, or become a tag in a renderer, so every piece goes in through one of these.

/** A fenced block one backtick longer than the longest run of backticks inside (at least three). */
export function fence(text: string, language = ''): string {
  let longest = 0;
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const marks = '`'.repeat(Math.max(3, longest + 1));
  const body = text.endsWith('\n') ? text : `${text}\n`;
  return `${marks}${language}\n${body}${marks}`;
}

/** Characters that start code, emphasis, a link, a table cell or a strike-through anywhere on a line. */
const INLINE = /[\\`*_[\]|~]/g;
/** What makes a heading, a list item or a setext underline when it starts a line (a quote's `>` becomes an entity). */
const LINE_START = /^(\s*)([#+\-=]|\d+(?=[.)]))/;

/** Inline syntax escaped with a backslash, and `<`, `>` and `&` as entities so no renderer reads a tag. */
const escapeInline = (text: string): string =>
  text.replace(INLINE, '\\$&').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Text on one line of prose (a heading, a list item, a line of facts): escaped, and its line breaks as spaces. */
export function inlineText(text: string): string {
  return escapeInline(text.replace(/[\r\n]+/g, ' ')).replace(LINE_START, (_, space: string, mark: string) =>
    /\d/.test(mark) ? `${space}${mark}\\` : `${space}\\${mark}`,
  );
}

/**
 * A table cell: escaped, its `|` unable to end the cell and its line breaks as `<br>`. Line-start syntax means nothing
 * inside a cell, so a time such as `0.5 ms` stays as it is.
 */
export function tableCell(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => escapeInline(line))
    .join('<br>');
}
