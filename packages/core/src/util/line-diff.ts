// A unified line diff (deploy Phase 2 plan §2 choice 9): what a change set shows for each file, and the deploy plan's
// recipe diff. The common head and tail are kept as they are, and the lines between are matched by a longest common
// subsequence, so a moved line shows where it went. Changes come in hunks with three lines of context, as `diff -u`
// prints them, and a last line without a newline is marked, so adding one shows as a change. A file of more than
// LINE_DIFF_MAX_LINES lines (or a middle too big to match cheaply) is shown replaced whole.

/** Above this many lines on either side, the diff replaces the whole text. */
export const LINE_DIFF_MAX_LINES = 5000;
/** The most cells the matching table may have (2 bytes each). */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;
const NO_NEWLINE = '\\ No newline at end of file';

interface Line {
  text: string;
  /** The text's last line, without a newline after it. */
  open: boolean;
}

type Edit = { kind: ' ' | '-' | '+'; line: Line };

function linesOf(text: string | null): Line[] {
  if (text === null || text === '') return [];
  const parts = text.split('\n');
  const closed = parts.at(-1) === '';
  if (closed) parts.pop();
  return parts.map((part, index) => ({ text: part, open: !closed && index === parts.length - 1 }));
}

const same = (a: Line, b: Line): boolean => a.text === b.text && a.open === b.open;

/** The edits that turn `a` into `b`, in order. */
function edits(a: Line[], b: Line[]): Edit[] {
  if (a.length > LINE_DIFF_MAX_LINES || b.length > LINE_DIFF_MAX_LINES) return replaced(a, b);
  let head = 0;
  while (head < a.length && head < b.length && same(a[head] as Line, b[head] as Line)) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    same(a[a.length - 1 - tail] as Line, b[b.length - 1 - tail] as Line)
  )
    tail++;
  const keep = (lines: Line[]): Edit[] => lines.map((line) => ({ kind: ' ', line }));
  const middleA = a.slice(head, a.length - tail);
  const middleB = b.slice(head, b.length - tail);
  const middle =
    (middleA.length + 1) * (middleB.length + 1) > MAX_CELLS
      ? replaced(middleA, middleB)
      : matched(middleA, middleB);
  return [...keep(a.slice(0, head)), ...middle, ...keep(a.slice(a.length - tail))];
}

const replaced = (a: Line[], b: Line[]): Edit[] => [
  ...a.map((line): Edit => ({ kind: '-', line })),
  ...b.map((line): Edit => ({ kind: '+', line })),
];

/** The longest common subsequence's edits, removals before additions where both fit. */
function matched(a: Line[], b: Line[]): Edit[] {
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i * width + j] = same(a[i] as Line, b[j] as Line)
        ? (table[(i + 1) * width + j + 1] as number) + 1
        : Math.max(table[(i + 1) * width + j] as number, table[i * width + j + 1] as number);
  const out: Edit[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && same(a[i] as Line, b[j] as Line)) {
      out.push({ kind: ' ', line: a[i] as Line });
      i++;
      j++;
    } else if (
      i < a.length &&
      (j >= b.length || (table[(i + 1) * width + j] as number) >= (table[i * width + j + 1] as number))
    )
      out.push({ kind: '-', line: a[i++] as Line });
    else out.push({ kind: '+', line: b[j++] as Line });
  }
  return out;
}

/** `start,count` as `diff -u` writes it: the count left out when it is 1, the line before when it is 0. */
const range = (start: number, count: number): string =>
  count === 1 ? String(start) : `${count === 0 ? start - 1 : start},${count}`;

/**
 * `after` against `before` (null: no file) as a unified diff under the two labels, or '' when they are the same.
 * Lines are content: a line that starts with `---` is shown as `----`.
 */
export function lineDiff(
  before: string | null,
  after: string | null,
  labels: { from: string; to: string },
): string {
  const list = edits(linesOf(before), linesOf(after));
  const changed = list.flatMap((edit, index) => (edit.kind === ' ' ? [] : [index]));
  if (changed.length === 0) return '';
  const out = [`--- ${labels.from}`, `+++ ${labels.to}`];
  // Line numbers before each edit, on each side.
  const atA: number[] = [];
  const atB: number[] = [];
  let lineA = 1;
  let lineB = 1;
  for (const edit of list) {
    atA.push(lineA);
    atB.push(lineB);
    if (edit.kind !== '+') lineA++;
    if (edit.kind !== '-') lineB++;
  }
  let next = 0;
  while (next < changed.length) {
    const first = changed[next] as number;
    let last = first;
    while (next + 1 < changed.length && (changed[next + 1] as number) - last <= 2 * CONTEXT + 1)
      last = changed[++next] as number;
    next++;
    const start = Math.max(0, first - CONTEXT);
    const end = Math.min(list.length - 1, last + CONTEXT);
    const hunk = list.slice(start, end + 1);
    const countA = hunk.filter((edit) => edit.kind !== '+').length;
    const countB = hunk.filter((edit) => edit.kind !== '-').length;
    out.push(`@@ -${range(atA[start] as number, countA)} +${range(atB[start] as number, countB)} @@`);
    for (const edit of hunk) {
      out.push(`${edit.kind}${edit.line.text}`);
      if (edit.line.open) out.push(NO_NEWLINE);
    }
  }
  return out.join('\n');
}
