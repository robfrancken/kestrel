import { describe, expect, it } from 'vitest';

import { lineDiff, LINE_DIFF_MAX_LINES } from '#core/util/line-diff';

// Deploy Phase 2 plan §2 choice 9: a unified line diff with three lines of context, in order, for change sets and the
// deploy plan's recipe diff.

const labels = { from: 'a/site.conf', to: 'b/site.conf' };
const numbered = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);
const text = (lines: string[]): string => `${lines.join('\n')}\n`;

describe('lineDiff', () => {
  it('is empty for equal texts', () => {
    expect(lineDiff('a\nb\n', 'a\nb\n', labels)).toBe('');
    expect(lineDiff(null, null, labels)).toBe('');
  });

  it('keeps the order of changed lines, with three lines of context', () => {
    const before = text(numbered(1, 10));
    const after = text([...numbered(1, 4), 'line 5 changed', ...numbered(6, 10)]);
    expect(lineDiff(before, after, labels)).toBe(
      [
        '--- a/site.conf',
        '+++ b/site.conf',
        '@@ -2,7 +2,7 @@',
        ' line 2',
        ' line 3',
        ' line 4',
        '-line 5',
        '+line 5 changed',
        ' line 6',
        ' line 7',
        ' line 8',
      ].join('\n'),
    );
  });

  it('shows a moved line where it went, which a set difference loses', () => {
    expect(lineDiff('a\nb\nc\n', 'b\nc\na\n', labels)).toBe(
      ['--- a/site.conf', '+++ b/site.conf', '@@ -1,3 +1,3 @@', '-a', ' b', ' c', '+a'].join('\n'),
    );
  });

  it('splits changes far apart into hunks, and joins near ones', () => {
    const lines = numbered(1, 30);
    const after = lines.map((line) =>
      line === 'line 3' || line === 'line 8' || line === 'line 25' ? `${line}!` : line,
    );
    const diff = lineDiff(text(lines), text(after), labels);
    expect(diff.split('\n').filter((line) => line.startsWith('@@'))).toEqual([
      '@@ -1,11 +1,11 @@',
      '@@ -22,7 +22,7 @@',
    ]);
  });

  it('diffs a new file and a removed one against nothing', () => {
    expect(lineDiff(null, 'x\ny\n', { from: '/dev/null', to: 'b/new' })).toBe(
      ['--- /dev/null', '+++ b/new', '@@ -0,0 +1,2 @@', '+x', '+y'].join('\n'),
    );
    expect(lineDiff('x\n', null, { from: 'a/old', to: '/dev/null' })).toBe(
      ['--- a/old', '+++ /dev/null', '@@ -1 +0,0 @@', '-x'].join('\n'),
    );
  });

  it('marks a last line without a newline, so adding one is a change', () => {
    expect(lineDiff('a\nb', 'a\nb\n', labels)).toBe(
      [
        '--- a/site.conf',
        '+++ b/site.conf',
        '@@ -1,2 +1,2 @@',
        ' a',
        '-b',
        '\\ No newline at end of file',
        '+b',
      ].join('\n'),
    );
  });

  it(`shows a file above ${LINE_DIFF_MAX_LINES} lines as replaced whole`, () => {
    const before = text(numbered(1, LINE_DIFF_MAX_LINES + 1));
    const after = text(['first', ...numbered(2, LINE_DIFF_MAX_LINES + 1)]);
    const diff = lineDiff(before, after, labels).split('\n');
    expect(diff[2]).toBe(`@@ -1,${LINE_DIFF_MAX_LINES + 1} +1,${LINE_DIFF_MAX_LINES + 1} @@`);
    expect(diff.filter((line) => line.startsWith('-')).length).toBe(LINE_DIFF_MAX_LINES + 2); // and the --- label
    expect(diff.filter((line) => line.startsWith(' '))).toEqual([]);
  });

  it('keeps lines that only look like diff syntax as content', () => {
    expect(lineDiff('--- x\n', '+++ y\n', labels)).toBe(
      ['--- a/site.conf', '+++ b/site.conf', '@@ -1 +1 @@', '---- x', '++++ y'].join('\n'),
    );
  });
});
