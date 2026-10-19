import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it, onTestFinished } from 'vitest';

import { evaluate, IGNORED, ISOLATED, jscpdArgs, scan, THRESHOLD } from '../duplication.mjs';

/**
 * @param {number} percentage
 * @param {{ lines: number, first: string, second: string }[]} [clones]
 */
const report = (percentage, clones = []) => ({
  duplicates: clones.map(({ lines, first, second }) => ({
    format: 'typescript',
    lines,
    firstFile: { name: first, start: 1, end: lines },
    secondFile: { name: second, start: 10, end: 9 + lines },
  })),
  statistics: { total: { clones: clones.length, duplicatedLines: 12, lines: 2400, percentage } },
});

describe('the recorded exceptions', () => {
  it('give a reason for every ignored glob and isolated pair', () => {
    for (const reason of Object.values(IGNORED)) expect(reason.trim()).not.toBe('');
    for (const { folders, reason } of ISOLATED) {
      expect(reason.trim()).not.toBe('');
      expect(folders).toHaveLength(2);
    }
  });

  it('isolate folders without the separators jscpd splits on', () => {
    for (const folder of ISOLATED.flatMap(({ folders }) => folders)) expect(folder).not.toMatch(/[|,]/);
    for (const glob of Object.keys(IGNORED)) expect(glob).not.toContain(',');
  });
});

describe('jscpdArgs', () => {
  it('scans the working directory offline into a JSON report, with the exceptions', () => {
    const args = jscpdArgs('/tmp/out');
    expect(args.at(-1)).toBe('.');
    expect(args).toContain('--no-tips');
    expect(args).toContain('--fail-on-empty');
    expect(args[args.indexOf('--reporters') + 1]).toBe('json');
    expect(args[args.indexOf('--output') + 1]).toBe('/tmp/out');
    expect(args[args.indexOf('--ignore') + 1]).toContain('packages/ui-kit/src/ui/**');
    expect(args[args.indexOf('--skip-isolated') + 1]).toContain('packages/core/src|packages/mock-core/src');
  });
});

describe('scan', () => {
  // Twenty lines of TypeScript: enough tokens for jscpd to count the file.
  const source = Array.from(
    { length: 20 },
    (_, index) => `export const value${index} = ${index} * 2 + 1;\n`,
  ).join('');

  /** A new temporary directory, removed when the test finishes. */
  const tempDir = () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'suite-duplication-'));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  };

  /**
   * @param {string} root
   * @param {string[]} files
   */
  const writeSources = (root, files) => {
    for (const file of files) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), source);
    }
  };

  it('scans the sources of a checkout whose path has a test folder, and leaves its tests out', () => {
    // Like a worktree at worktrees/<repo>/test/parallel-browser.
    const root = path.join(tempDir(), 'test', 'checkout');
    writeSources(root, [
      'packages/a/src/index.ts',
      'apps/b/src/main.ts',
      'packages/a/src/test/helpers.ts',
      'packages/a/src/__tests__/index.ts',
    ]);
    expect(scan(root).statistics.total).toMatchObject({ sources: 2, lines: 40 });
  });

  it('fails when it finds no file to scan', () => {
    const root = tempDir();
    writeSources(root, ['packages/a/src/test/helpers.ts']);
    expect(() => scan(root)).toThrow(/no files/);
  });
});

describe('evaluate', () => {
  it('passes at the threshold, with only a summary', () => {
    const verdict = evaluate(report(THRESHOLD));
    expect(verdict.ok).toBe(true);
    expect(verdict.summary).toContain(`threshold ${THRESHOLD}%`);
    expect(verdict.clones).toEqual([]);
  });

  it('fails above the threshold and lists the clones, largest first', () => {
    const verdict = evaluate(
      report(0.6, [
        { lines: 6, first: 'a.ts', second: 'b.ts' },
        { lines: 20, first: 'c.ts', second: 'd.ts' },
      ]),
      0.5,
    );
    expect(verdict.ok).toBe(false);
    expect(verdict.summary).toContain('0.60%');
    expect(verdict.clones).toEqual(['20 lines: c.ts:1-20 = d.ts:10-29', '6 lines: a.ts:1-6 = b.ts:10-15']);
  });
});
