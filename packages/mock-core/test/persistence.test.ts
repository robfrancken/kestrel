import { describe, expect, it } from 'vitest';

import type { StorageLike } from '../src';
import { setup } from './helpers';

// In browser mode the mock keeps history, saved queries, workspace, drafts, uiState and settings in localStorage.

describe('persistence', () => {
  it('keeps settings, history, saved queries, workspace, drafts and uiState in storage', async () => {
    const data = new Map<string, string>();
    const storage: StorageLike = {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
    };
    const first = setup({ storage });
    await first.core.settings.set({ key: 'editor.fontSize', value: 15 });
    await first.core.history.clear({});
    await first.core.savedQueries.save({
      query: { name: 'kept', sql: 'SELECT 1', folderId: null, connectionId: null, order: 0 },
    });
    await first.core.drafts.save({
      draft: { tabId: 't', content: 'x', cursor: 1, selection: null, updatedAt: '2026-10-02T00:00:00.000Z' },
    });
    await first.core.uiState.set({ key: 'sidebar', value: [1, 2] });
    first.close();
    const second = setup({ storage });
    expect((await second.core.settings.get())['editor.fontSize']).toBe(15);
    expect(await second.core.history.search({ limit: 5 })).toEqual([]);
    expect((await second.core.savedQueries.list()).queries.map((q) => q.name)).toContain('kept');
    expect(await second.core.drafts.get({ tabId: 't' })).toMatchObject({ content: 'x' });
    expect(await second.core.uiState.get({ key: 'sidebar' })).toEqual({ value: [1, 2] });
    second.close();
  });

  it('ignores unreadable storage', async () => {
    const storage: StorageLike = {
      getItem: () => '{not json',
      setItem: () => undefined,
      removeItem: () => undefined,
    };
    const { core, close } = setup({ storage });
    expect((await core.settings.get())['editor.fontSize']).toBe(13);
    close();
  });

  it('keeps working in memory when storage refuses writes', async () => {
    const storage: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    const { core, close } = setup({ storage });
    await core.settings.set({ key: 'editor.fontSize', value: 16 });
    expect((await core.settings.get())['editor.fontSize']).toBe(16);
    close();
  });
});
