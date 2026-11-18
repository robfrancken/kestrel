import { describe, expect, it, vi } from 'vitest';
import { util } from 'zod/v4/core';

// Hunt 5, F1: every window logged a CSP error as it started, from zod's check for `new Function`. The app's entry
// turns that check off before any schema is built.

// The real shell takes most of a minute to load here; this stand-in builds the contracts' schemas where it would.
vi.mock('../shell/mount', async () => {
  await import('@suite/contracts');
  return { mountApp: vi.fn() };
});

describe('the app entry', () => {
  it('builds every schema without zod’s eval check', async () => {
    await import('../index');
    // The check is a cached getter: it drops `_getter` once it has run. The contracts build hundreds of object
    // schemas as they load, and each reads the check unless zod is jitless.
    expect((util.allowsEval as unknown as { _getter?: unknown })._getter).toBeDefined();
  });
});
