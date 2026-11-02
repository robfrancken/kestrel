import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Review of #495 (fix/read-no-follow-cap): readTextNoFollow reads at most maxBytes + 1 bytes, so a file that grows
// after its size was checked (or a special file that reports no size) can't make the core read more than the cap.

const hooks = vi.hoisted(() => ({ reportedSize: null as number | null, read: 0 }));
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const stat = handle.stat.bind(handle) as () => Promise<import('node:fs').Stats>;
      const read = handle.read.bind(handle) as (...a: unknown[]) => Promise<{ bytesRead: number }>;
      return Object.assign(handle, {
        stat: async () => {
          const info = await stat();
          return hooks.reportedSize === null ? info : Object.assign(info, { size: hooks.reportedSize });
        },
        read: async (...a: unknown[]) => {
          const result = await read(...a);
          hooks.read += result.bytesRead;
          return result;
        },
        readFile: () => Promise.reject(new Error('readFile reads without a cap')),
      });
    },
  };
});

const { readTextNoFollow } = await import('#core/files/read');

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-read-'));
  hooks.reportedSize = null;
  hooks.read = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const file = (name: string, content: string): string => {
  const at = path.join(dir, name);
  writeFileSync(at, content);
  return at;
};

describe('readTextNoFollow', () => {
  it('reads a file up to maxBytes, and none past it', async () => {
    expect(await readTextNoFollow(file('a.txt', 'x'.repeat(10)), 10)).toBe('x'.repeat(10));
    expect(await readTextNoFollow(file('b.txt', 'x'.repeat(11)), 10)).toBeNull();
    expect(await readTextNoFollow(file('c.txt', 'héllo'), 6)).toBe('héllo');
  });

  it('reads at most one byte past the checked size of a file that grew after the check', async () => {
    const big = file('big.txt', 'x'.repeat(100_000));
    hooks.reportedSize = 1;
    expect(await readTextNoFollow(big, 10)).toBeNull();
    expect(hooks.read).toBeLessThanOrEqual(2);
    // Grown past its checked size but under the cap: refused too, rather than read as whatever it is now.
    expect(await readTextNoFollow(file('small.txt', 'hello'), 10)).toBeNull();
  });

  it('is null for a missing file, a folder and, on POSIX, a link', async () => {
    expect(await readTextNoFollow(path.join(dir, 'missing'), 10)).toBeNull();
    expect(await readTextNoFollow(dir, 10)).toBeNull();
    if (process.platform !== 'win32') {
      symlinkSync(file('target.txt', 'hi'), path.join(dir, 'link'));
      expect(await readTextNoFollow(path.join(dir, 'link'), 10)).toBeNull();
    }
  });
});
