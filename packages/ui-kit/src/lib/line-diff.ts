// Query-lens design §6.2 "Output and code": a line diff of two runs' output or code, with Myers's greedy O(ND)
// algorithm (E. W. Myers, "An O(ND) Difference Algorithm and Its Variations", 1986), so no new dependency. Shared:
// the code applet compares runs with it, the deploy applet's Server page shows a hand edit with it, and the SQL
// editor previews an AI suggestion with it (WP 5.17), without @codemirror/merge in the editor's chunk.

export type LineOp = { op: 'same' | 'add' | 'del'; text: string };

/**
 * Past this many edits the search stops looking for the fewest and shows the rest as deleted and added: its time
 * grows with the lines times the edits and its memory with the edits squared, and a diff that large isn't read line
 * by line.
 */
const MAX_EDITS = 1000;

const same = (text: string): LineOp => ({ op: 'same', text });
const add = (text: string): LineOp => ({ op: 'add', text });
const del = (text: string): LineOp => ({ op: 'del', text });

/** The fewest additions and deletions that turn `before` into `after`, line by line (deletions first). */
export function diffLines(before: string, after: string): LineOp[] {
  const a = linesOf(before);
  const b = linesOf(after);
  // A common head and tail belong to some minimal script, and leaving them out keeps the search small.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let endA = a.length;
  let endB = b.length;
  while (endA > head && endB > head && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  return [
    ...a.slice(0, head).map(same),
    ...script(a.slice(head, endA), b.slice(head, endB)),
    ...a.slice(endA).map(same),
  ];
}

/** Lines split on '\n', a trailing newline giving an empty last line; '' has no lines, so it isn't one empty line. */
function linesOf(text: string): string[] {
  return text === '' ? [] : text.split('\n');
}

/**
 * Myers's forward search: round d finds, on each diagonal k = x − y, the furthest point that d edits reach. Each
 * round's reaches are kept to walk the path back from the end.
 */
function script(a: string[], b: string[]): LineOp[] {
  const [n, m] = [a.length, b.length];
  // Diagonals run from −(n + m) to n + m, and round 0 reads k = 1.
  const offset = n + m + 1;
  const v = new Int32Array(2 * offset + 1);
  const reach = (k: number): number => v[offset + k] ?? 0;
  const trace: Int32Array[] = [];
  for (let d = 0; ; d++) {
    if (d > MAX_EDITS) return [...a.map(del), ...b.map(add)];
    for (let k = -d; k <= d; k += 2) {
      // Down (an addition) from diagonal k + 1, or right (a deletion) from k − 1, whichever reaches further.
      let x = k === -d || (k !== d && reach(k - 1) < reach(k + 1)) ? reach(k + 1) : reach(k - 1) + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) return backtrack(a, b, trace, d);
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }
}

/** The path that reached the end in round `d`, walked back with each earlier round's reaches. */
function backtrack(a: string[], b: string[], trace: Int32Array[], d: number): LineOp[] {
  const ops: LineOp[] = [];
  let x = a.length;
  let y = b.length;
  for (; d > 0; d--) {
    // Round d − 1 kept diagonals −(d − 1) to d − 1.
    const previous = trace[d - 1] as Int32Array;
    const reach = (k: number): number => previous[k + d - 1] ?? 0;
    const k = x - y;
    const down = k === -d || (k !== d && reach(k - 1) < reach(k + 1));
    const fromK = down ? k + 1 : k - 1;
    const fromX = reach(fromK);
    const fromY = fromX - fromK;
    // Walking back: the lines kept after this round's edit, then the edit itself.
    for (let i = x; i > (down ? fromX : fromX + 1); i--) ops.push(same(a[i - 1] as string));
    ops.push(down ? add(b[fromY] as string) : del(a[fromX] as string));
    x = fromX;
    y = fromY;
  }
  for (; x > 0; x--) ops.push(same(a[x - 1] as string));
  return ops.reverse();
}
