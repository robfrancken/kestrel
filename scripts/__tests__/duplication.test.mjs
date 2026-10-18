import { describe, expect, it } from 'vitest';

import { evaluate, IGNORED, ISOLATED, jscpdArgs, THRESHOLD } from '../duplication.mjs';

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
  it('scans the root offline into a JSON report, with the exceptions', () => {
    const args = jscpdArgs('/repo', '/tmp/out');
    expect(args.at(-1)).toBe('/repo');
    expect(args).toContain('--no-tips');
    expect(args[args.indexOf('--reporters') + 1]).toBe('json');
    expect(args[args.indexOf('--output') + 1]).toBe('/tmp/out');
    expect(args[args.indexOf('--ignore') + 1]).toContain('packages/ui-kit/src/ui/**');
    expect(args[args.indexOf('--skip-isolated') + 1]).toContain('packages/core/src|packages/mock-core/src');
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
