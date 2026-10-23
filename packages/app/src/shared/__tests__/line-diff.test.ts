import { describe, expect, it } from 'vitest';

import { diffLines, type LineOp } from '../line-diff';

// Query-lens design §6.2 "Output and code": a Myers line diff, checked against known outputs and, for random inputs,
// against the minimal number of edits a longest common subsequence gives.

/** The text an op sequence gives for one side: its own lines and the shared ones. */
function side(ops: LineOp[], drop: LineOp['op']): string {
  return ops
    .filter((op) => op.op !== drop)
    .map((op) => op.text)
    .join('\n');
}

const edits = (ops: LineOp[]): number => ops.filter((op) => op.op !== 'same').length;

/** Ops as `-a`, ` c`, `+b` (the usual diff notation), for readable expectations. */
const notation = (ops: LineOp[]): string[] =>
  ops.map((op) => `${op.op === 'same' ? ' ' : op.op === 'add' ? '+' : '-'}${op.text}`);

/** The fewest additions and deletions that turn `a` into `b`: n + m − 2 × their longest common subsequence. */
function minimalEdits(a: string[], b: string[]): number {
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const row = lcs[i] as number[];
      const above = lcs[i - 1] as number[];
      row[j] =
        a[i - 1] === b[j - 1]
          ? (above[j - 1] as number) + 1
          : Math.max(above[j] as number, row[j - 1] as number);
    }
  return a.length + b.length - 2 * ((lcs[a.length] as number[])[b.length] as number);
}

describe('diffLines', () => {
  it("gives Myers's own example its five edits", () => {
    const before = 'a\nb\nc\na\nb\nb\na';
    const after = 'c\nb\na\nb\na\nc';
    const ops = diffLines(before, after);
    expect(side(ops, 'add')).toBe(before);
    expect(side(ops, 'del')).toBe(after);
    expect(edits(ops)).toBe(5);
    // The greedy algorithm's own script, deletions before insertions (as in Myers 1986 and `git diff --minimal`).
    expect(notation(ops)).toEqual(['-a', '-b', ' c', '+b', ' a', ' b', '-b', ' a', '+c']);
  });

  it('marks identical inputs the same throughout', () => {
    expect(diffLines('a\nb', 'a\nb')).toEqual([
      { op: 'same', text: 'a' },
      { op: 'same', text: 'b' },
    ]);
  });

  it('shows a single changed line as a deletion and an addition', () => {
    expect(notation(diffLines('a\nb\nc', 'a\nB\nc'))).toEqual([' a', '-b', '+B', ' c']);
  });

  it('treats an empty string as no lines at all', () => {
    expect(diffLines('', '')).toEqual([]);
    expect(diffLines('', 'a\nb')).toEqual([
      { op: 'add', text: 'a' },
      { op: 'add', text: 'b' },
    ]);
    expect(diffLines('a\nb', '')).toEqual([
      { op: 'del', text: 'a' },
      { op: 'del', text: 'b' },
    ]);
  });

  it('keeps a trailing newline as an empty last line, so both sides reconstruct exactly', () => {
    const ops = diffLines('a\n', 'a');
    expect(notation(ops)).toEqual([' a', '-']);
    expect(side(ops, 'add')).toBe('a\n');
    expect(side(ops, 'del')).toBe('a');
  });

  it('finds a minimal script that reconstructs both inputs, for random inputs', () => {
    // A seeded generator, so a failure repeats: few distinct lines make many matches and many equal-length paths.
    let seed = 42;
    const next = (): number => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const lines = (): string[] =>
      Array.from({ length: Math.floor(next() * 12) }, () => 'abc'[Math.floor(next() * 3)] ?? 'a');
    for (let round = 0; round < 300; round++) {
      const a = lines();
      const b = lines();
      const ops = diffLines(a.join('\n'), b.join('\n'));
      expect(side(ops, 'add')).toBe(a.join('\n'));
      expect(side(ops, 'del')).toBe(b.join('\n'));
      expect(edits(ops)).toBe(minimalEdits(a, b));
    }
  });

  it('still reconstructs both sides of a diff too large to search for the fewest edits', () => {
    const before = Array.from({ length: 1500 }, (_, i) => `before ${i}`).join('\n');
    const after = Array.from({ length: 1500 }, (_, i) => `after ${i}`).join('\n');
    const ops = diffLines(`head\n${before}\ntail`, `head\n${after}\ntail`);
    expect(side(ops, 'add')).toBe(`head\n${before}\ntail`);
    expect(side(ops, 'del')).toBe(`head\n${after}\ntail`);
    expect(ops[0]).toEqual({ op: 'same', text: 'head' });
    expect(ops.at(-1)).toEqual({ op: 'same', text: 'tail' });
  });
});
