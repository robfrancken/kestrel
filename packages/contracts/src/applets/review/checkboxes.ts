import { REVIEW_LIMITS } from './checklists';

// Review Phase 2 plan §3.6: the pull request's own `- [ ]` lines (most PR templates have them) become steps under
// *From the pull request*. The body is the author's text, so this reads it as plain lines with a bounded pattern,
// skipping fenced code and HTML comments (where templates keep their instructions). A ticked box counts as an empty one:
// the author's tick isn't a test result. Shared by the core, the mock and the UI, as parsePullText is.

/** At most this many checkboxes become steps; later ones are dropped. */
export const PULL_CHECKBOXES_MAX = 50;

const TASK = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\][ \t]+(\S.*)$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const COMMENT_START = /^[ \t]*<!--/;
// Control and format characters (bidi overrides, zero-width marks) never reach a title.
const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;

/**
 * A title as a step shows it: one line, whitespace collapsed, at most REVIEW_LIMITS.stepTitle UTF-16 units (what the
 * step schema counts), cut between characters, never inside one.
 */
function title(text: string): string {
  const plain = text.replace(/\s+/g, ' ').replace(INVISIBLE, '').trim();
  if (plain.length <= REVIEW_LIMITS.stepTitle) return plain;
  let cut = '';
  for (const char of plain) {
    if (cut.length + char.length > REVIEW_LIMITS.stepTitle - 1) break;
    cut += char;
  }
  return `${cut.trimEnd()}…`;
}

/** The titles of the body's checkboxes, in order, without repeats, at most PULL_CHECKBOXES_MAX. */
export function pullCheckboxes(body: string): string[] {
  const titles: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let inComment = false;
  for (const line of body.split(/\r?\n/)) {
    if (titles.length === PULL_CHECKBOXES_MAX) break;
    if (inComment) {
      // The rest of the line after `-->` belongs to the HTML block, as CommonMark has it.
      if (line.includes('-->')) inComment = false;
      continue;
    }
    if (fence !== null) {
      const close = FENCE.exec(line);
      const marker = close?.[1];
      if (
        marker !== undefined &&
        marker[0] === fence.char &&
        marker.length >= fence.length &&
        line.trim() === marker
      )
        fence = null;
      continue;
    }
    const open = FENCE.exec(line)?.[1];
    if (open !== undefined) {
      fence = { char: open[0]!, length: open.length };
      continue;
    }
    if (COMMENT_START.test(line)) {
      inComment = !line.slice(line.indexOf('<!--') + 4).includes('-->');
      continue;
    }
    const text = TASK.exec(line)?.[1];
    if (text === undefined) continue;
    // An inline comment ends the title; one left open hides the lines after it until it closes.
    const start = text.indexOf('<!--');
    let kept = text;
    if (start !== -1) {
      const end = text.indexOf('-->', start + 4);
      if (end === -1) inComment = true;
      kept = end === -1 ? text.slice(0, start) : text.slice(0, start) + text.slice(end + 3);
    }
    const value = title(kept);
    if (value !== '' && !titles.includes(value)) titles.push(value);
  }
  return titles;
}
