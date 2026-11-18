import { describe, expect, it } from 'vitest';
import { util } from 'zod/v4/core';

// Hunt 5, F1: every window logged a CSP error as it started, from zod's check for `new Function`. The app's entry
// turns that check off before any schema is built.

describe('the app entry', () => {
  it('builds every schema without zod’s eval check', async () => {
    await import('../index');
    // The check is a cached getter: it drops `_getter` once it has run. The contracts build hundreds of object
    // schemas as the entry loads, and each reads the check unless zod is jitless.
    expect((util.allowsEval as unknown as { _getter?: unknown })._getter).toBeDefined();
    // Loading the whole app takes a while.
  }, 60_000);
});
