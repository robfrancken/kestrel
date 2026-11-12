import type { ResolvedEnvironment } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { describe, expect, it, vi } from 'vitest';

import type { CoreClient } from '#app/shell/types';
import { knownBlock, placeBlock } from '../place';

// Workflows #3 and #4 go through the window's Project environment: a Laravel app whose environment links the row's
// connection, so the scratchpad runs against the same database.

const PLACE = { projectId: 'p1', environmentKey: 'local' };

function fakeCore(laravel: boolean, linked: string[]) {
  const listeners: (() => void)[] = [];
  const resolve = vi.fn((): Promise<ResolvedEnvironment> =>
    Promise.resolve({
      project: { detected: { laravel } },
      environment: { key: 'local', name: 'Local', tag: 'local' },
      links: linked.map((targetId) => ({
        applet: 'database',
        kind: 'connection',
        targetId,
        name: targetId,
        environment: null,
      })),
    } as unknown as ResolvedEnvironment),
  );
  const fake = {
    projects: { resolve },
    on: (_event: string, listener: () => void) => {
      listeners.push(listener);
      return () => undefined;
    },
  };
  return {
    core: fake as unknown as Pick<CoreClient, 'projects' | 'on'>,
    resolve,
    changed: () => listeners.forEach((listener) => listener()),
  };
}

describe('placeBlock', () => {
  it('is null for a Laravel Project environment that links the connection', async () => {
    expect(await placeBlock(fakeCore(true, ['c1']).core, PLACE, 'c1')).toBeNull();
  });

  it('says why not: no Project, not a Laravel app, another connection, a Project that’s gone', async () => {
    expect(await placeBlock(fakeCore(true, ['c1']).core, null, 'c1')).toBe('noProject');
    expect(await placeBlock(fakeCore(false, ['c1']).core, PLACE, 'c1')).toBe('notLaravel');
    expect(await placeBlock(fakeCore(true, ['c2']).core, PLACE, 'c1')).toBe('notLinked');
    const gone = fakeCore(true, ['c1']);
    gone.resolve.mockRejectedValue(new Error('NOT_FOUND'));
    expect(await placeBlock(gone.core, PLACE, 'c1')).toBe('noProject');
  });
});

describe('knownBlock', () => {
  it('answers from the cache, checking once, and again after projects.changed', async () => {
    const { core, resolve, changed } = fakeCore(true, ['c1']);
    expect(knownBlock(core, PLACE, 'c1')).toBe('checking');
    await flushPromises();
    expect(knownBlock(core, PLACE, 'c1')).toBeNull();
    expect(resolve).toHaveBeenCalledTimes(1);
    resolve.mockResolvedValue({
      project: { detected: { laravel: false } },
      links: [],
    } as unknown as ResolvedEnvironment);
    changed();
    expect(knownBlock(core, PLACE, 'c1')).toBe('checking');
    await flushPromises();
    expect(knownBlock(core, PLACE, 'c1')).toBe('notLaravel');
  });

  it('needs no check without a Project', () => {
    expect(knownBlock(fakeCore(true, []).core, null, 'c1')).toBe('noProject');
  });
});
