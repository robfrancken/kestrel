import { describe, expect, it } from 'vitest';

import { namedList } from '#core/util/names';

describe('namedList', () => {
  it('names each name up to the most, then says how many more', () => {
    expect(namedList([], 3)).toBe('');
    expect(namedList(['nginx', 'cron', 'redis'], 3)).toBe('nginx, cron, redis');
    expect(namedList(['nginx', 'cron', 'redis', 'ssh', 'php'], 3)).toBe('nginx, cron, redis and 2 more');
  });
});
