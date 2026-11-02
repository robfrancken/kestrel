// WP 5.17 (plan §3.7.3): what the assistant reads from an answer. An answer is only ever text: it is shown with
// `white-space: pre-wrap` and its fences in <pre>, never as HTML, so no link, image or markup in it does anything.

export interface AnswerBlock {
  kind: 'text' | 'code';
  text: string;
  /** A fence's language, lower case; null for text and for a fence without one. */
  lang: string | null;
}

export interface AnswerSection {
  /** The heading (`## …`); null for text before the first one, or an answer without any. */
  title: string | null;
  body: string;
}

const FENCE_OPEN = /^\s*```\s*([\w+#.-]*)\s*$/;
const FENCE_CLOSE = /^\s*```\s*$/;
const HEADING = /^##\s+(.+?)\s*$/;

/** Trims blank lines at either end, keeping each line's own indentation. */
const trimLines = (text: string): string => text.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '');

/** The answer as text and fenced code, in order. A fence still streaming (no closing line yet) is code. */
export function answerBlocks(answer: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];
  let current: { kind: 'text' | 'code'; lang: string | null; lines: string[] } = {
    kind: 'text',
    lang: null,
    lines: [],
  };
  const flush = (): void => {
    const text = current.kind === 'text' ? trimLines(current.lines.join('\n')) : current.lines.join('\n');
    if (current.kind === 'code' || text.trim() !== '')
      blocks.push({ kind: current.kind, text, lang: current.lang });
  };
  for (const line of answer.split('\n')) {
    const open = current.kind === 'text' ? FENCE_OPEN.exec(line) : null;
    if (open) {
      flush();
      current = { kind: 'code', lang: open[1] ? open[1].toLowerCase() : null, lines: [] };
    } else if (current.kind === 'code' && FENCE_CLOSE.test(line)) {
      flush();
      current = { kind: 'text', lang: null, lines: [] };
    } else current.lines.push(line);
  }
  flush();
  return blocks;
}

/**
 * The SQL to suggest: the first `sql` fence, else the first fence without a language, else the whole answer; trimmed.
 * Empty means the AI returned no SQL.
 */
export function extractSql(answer: string): string {
  const code = answerBlocks(answer).filter((block) => block.kind === 'code');
  const fence = code.find((block) => block.lang === 'sql') ?? code.find((block) => block.lang === null);
  if (fence) return fence.text.trim();
  return code.length > 0 ? '' : answer.trim();
}

/** The answer split at its `## ` headings (the instructions ask for them); never inside a fence. */
export function answerSections(answer: string): AnswerSection[] {
  const sections: { title: string | null; lines: string[] }[] = [{ title: null, lines: [] }];
  let inFence = false;
  for (const line of answer.split('\n')) {
    const heading = inFence ? null : HEADING.exec(line);
    if (heading) sections.push({ title: heading[1] ?? '', lines: [] });
    else {
      if (inFence ? FENCE_CLOSE.test(line) : FENCE_OPEN.test(line)) inFence = !inFence;
      sections.at(-1)?.lines.push(line);
    }
  }
  return sections
    .map((section) => ({ title: section.title, body: trimLines(section.lines.join('\n')) }))
    .filter((section) => section.title !== null || section.body.trim() !== '');
}
