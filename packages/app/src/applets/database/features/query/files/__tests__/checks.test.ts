import type { SqlFileStat } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { FileBacking } from '../backing';
import { createFileChecks, type CheckedTab } from '../checks';

// Database 1.x §6.3: window focus checks every file tab with one sqlFiles.stat per 100 paths.

function fakeTab(path: string | null, seen: SqlFileStat[]): CheckedTab {
  return {
    ready: Promise.resolve(),
    file: {
      current: () =>
        path === null
          ? null
          : { path, diskHash: 'h', baseline: 'b', encoding: 'utf8', eol: 'lf', modified: false },
      check: (stat: SqlFileStat) => {
        seen.push(stat);
        return Promise.resolve();
      },
    } as unknown as FileBacking,
  };
}

describe('createFileChecks', () => {
  it('batches 150 file tabs into two stat calls on window focus, and skips tabs without a file', async () => {
    const seen: SqlFileStat[] = [];
    const tabs = [
      ...Array.from({ length: 150 }, (_, index) => fakeTab(`/q/${index}.sql`, seen)),
      fakeTab(null, seen),
    ];
    const stat = vi.fn(({ paths }: { paths: string[] }) =>
      Promise.resolve(paths.map((path): SqlFileStat => ({ path, exists: false }))),
    );
    const target = new EventTarget();
    const checks = createFileChecks({ sqlFiles: { stat } } as never, () => tabs, target as never);
    target.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(seen).toHaveLength(150));
    expect(stat).toHaveBeenCalledTimes(2);
    expect(stat.mock.calls.map(([params]) => params.paths.length)).toEqual([100, 50]);
    checks.dispose();
    target.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    expect(stat).toHaveBeenCalledTimes(2);
  });

  it('checks one tab on its own', async () => {
    const seen: SqlFileStat[] = [];
    const stat = vi.fn(({ paths }: { paths: string[] }) =>
      Promise.resolve(paths.map((path): SqlFileStat => ({ path, exists: false }))),
    );
    const checks = createFileChecks({ sqlFiles: { stat } } as never, () => [], null);
    await checks.check([fakeTab('/q/a.sql', seen)]);
    expect(seen).toEqual([{ path: '/q/a.sql', exists: false }]);
  });
});
