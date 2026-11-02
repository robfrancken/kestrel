import { afterEach, describe, expect, it, vi } from 'vitest';

import { aiOf } from '#core/ai/state';
import { CONTEXT_TTL_MS, CONTEXTS_PER_WINDOW } from '#core/ai/context/store';
import { releaseOriginHooks } from '#core/runtime/lifecycle';
import { windowA, windowB } from '../runtime/fakes';
import { request, useContextCore } from './context-fixtures';

// The stored context (WP 5.16 PR 3, plan §3.3.4, approval change 4): what ai.complete sends is exactly what ai.context
// showed, once, to the window that asked and to the provider as it was. Editing, removing or re-keying the provider,
// turning AI off or closing the window forgets it. "Reviewed" is per connection and provider host.

const f = useContextCore();
const ai = () => aiOf(f.core.services);
const signal = () => new AbortController().signal;

afterEach(() => {
  vi.useRealTimers();
});

const take =
  (hash: string, origin = windowA) =>
  () =>
    ai().takeContext(hash, origin);
const stale = { code: 'INVALID_INPUT', data: { reason: 'staleContext' } };

describe('the stored context', () => {
  it('keeps exactly the text shown, for the window that asked, once', async () => {
    const preview = await ai().context(request({ connectionId: null }), windowA, signal());
    expect(preview.blocked).toBeNull();
    expect(take(preview.hash, windowB)).toThrow(expect.objectContaining(stale));
    const taken = ai().takeContext(preview.hash, windowA);
    expect(taken).toMatchObject({ system: preview.system, user: preview.user, providerId: f.providerId });
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
    expect(take('0'.repeat(64))).toThrow(expect.objectContaining(stale));
  });

  it('expires after 15 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const preview = await ai().context(request({ connectionId: null }), windowA, signal());
    vi.setSystemTime(Date.now() + CONTEXT_TTL_MS + 1);
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
  });

  it(`keeps at most ${CONTEXTS_PER_WINDOW} per window, dropping the oldest`, async () => {
    const hashes = [];
    for (let i = 0; i <= CONTEXTS_PER_WINDOW; i++)
      hashes.push(
        (await ai().context(request({ connectionId: null, prompt: `p${i}` }), windowA, signal())).hash,
      );
    const other = await ai().context(request({ connectionId: null }), windowB, signal());
    expect(take(hashes[0]!)).toThrow(expect.objectContaining(stale));
    for (const hash of hashes.slice(1)) expect(take(hash)()).toMatchObject({ origin: windowA.id });
    expect(take(other.hash, windowB)()).toMatchObject({ origin: windowB.id });
  });

  it.each([
    ['model', { model: 'claude-other' }],
    ['base URL', { baseUrl: 'https://proxy.example.com' }],
    ['kind', { kind: 'openaiCompatible' as const }],
  ])('is stale once the provider’s %s changes, even back again', async (_what, change) => {
    const preview = await ai().context(request({ connectionId: null }), windowA, signal());
    const { providers } = ai().status();
    const provider = providers[0]!;
    const before = {
      id: provider.id,
      kind: provider.kind,
      name: provider.name,
      baseUrl: provider.baseUrl,
      model: provider.model,
    };
    // Changed in the store under the service, as no save would leave the context behind.
    f.core.services.store.ai.saveProvider({ ...before, ...change });
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
    f.core.services.store.ai.saveProvider(before);
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
  });

  it('editing, removing or re-keying a provider forgets its contexts; so does turning AI off', async () => {
    const shown = () => ai().context(request({ connectionId: null }), windowA, signal());
    const provider = () => ai().status().providers[0]!;
    let preview = await shown();
    ai().save({
      id: f.providerId,
      kind: 'anthropic',
      name: 'Renamed',
      baseUrl: provider().baseUrl,
      model: provider().model,
    });
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
    preview = await shown();
    await ai().setKey(f.providerId, 'sk-ant-another-key-0000');
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
    preview = await shown();
    ai().setEnabled(false);
    ai().setEnabled(true);
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
    preview = await shown();
    ai().remove(f.providerId);
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
  });

  it('closing a window forgets its contexts, and only its', async () => {
    const mine = await ai().context(request({ connectionId: null }), windowA, signal());
    const other = await ai().context(request({ connectionId: null }), windowB, signal());
    await releaseOriginHooks(f.core.services, windowA);
    expect(take(mine.hash)).toThrow(expect.objectContaining(stale));
    expect(take(other.hash, windowB)()).toMatchObject({ origin: windowB.id });
  });
});

// Review of #477, item 1: a stored context never outlives its connection's access.
describe('a stored context and its connection', () => {
  it('opting the connection out forgets its contexts, so turning it back on doesn’t revive them', async () => {
    const id = await f.connection();
    f.result('r1', id, ['n'], [[1]]);
    const preview = await ai().context(
      request({ connectionId: id, rows: { resultId: 'r1', count: 1 } }),
      windowA,
      signal(),
    );
    const other = await ai().context(request({ connectionId: null }), windowA, signal());
    ai().setAccess({ connectionId: id, enabled: false });
    ai().setAccess({ connectionId: id, enabled: true });
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
    expect(take(other.hash)()).toMatchObject({ connectionId: null });
  });

  it('a connection that loses its access after the preview: take refuses, even without forgetting', async () => {
    const id = await f.connection();
    const preview = await ai().context(request({ connectionId: id }), windowA, signal());
    // Straight in the store, as nothing that forgets would see it.
    f.core.services.store.ai.removeAccess(id);
    expect(take(preview.hash)).toThrow(expect.objectContaining(stale));
  });

  it('rows meet a protected connection: a connection made production after the preview is refused', async () => {
    const id = await f.connection();
    f.result('r1', id, ['n'], [[1]]);
    const store = f.core.services.store;
    const withRows = await ai().context(
      request({ connectionId: id, rows: { resultId: 'r1', count: 1 } }),
      windowA,
      signal(),
    );
    const without = await ai().context(request({ connectionId: id }), windowA, signal());
    store.connections.save({ ...store.connections.get(id)!, environment: 'production' });
    expect(take(withRows.hash)).toThrow(expect.objectContaining(stale));
    // Without rows it is needsConfirm now: the opt-in wasn't typed for a protected connection.
    expect(take(without.hash)).toThrow(expect.objectContaining(stale));
  });

  // Review of #485, L1: the rows clause on its own, with access confirmed again.
  it('rows from a connection made production, even confirmed again, are refused', async () => {
    const id = await f.connection({ name: 'Shop' });
    f.result('r1', id, ['n'], [[1]]);
    const store = f.core.services.store;
    const withRows = await ai().context(
      request({ connectionId: id, rows: { resultId: 'r1', count: 1 } }),
      windowA,
      signal(),
    );
    const without = await ai().context(request({ connectionId: id }), windowA, signal());
    store.connections.save({ ...store.connections.get(id)!, environment: 'production' });
    ai().setAccess({ connectionId: id, enabled: true, confirmName: 'Shop' });
    expect(take(withRows.hash)).toThrow(expect.objectContaining(stale));
    expect(take(without.hash)()).toMatchObject({ connectionId: id, hasRows: false });
  });

  it('a confirmed protected connection still sends a context without rows', async () => {
    const id = await f.connection({ environment: 'production' });
    const preview = await ai().context(request({ connectionId: id }), windowA, signal());
    expect(take(preview.hash)()).toMatchObject({ connectionId: id, hasRows: false });
  });
});

describe('needsReview', () => {
  it('the first send per connection and provider host, and every request with rows', async () => {
    const id = await f.connection();
    const first = await ai().context(request({ connectionId: id }), windowA, signal());
    expect(first.needsReview).toBe(true);
    // Shown but not sent: still not reviewed.
    expect((await ai().context(request({ connectionId: id }), windowA, signal())).needsReview).toBe(true);
    ai().takeContext(first.hash, windowA);
    expect((await ai().context(request({ connectionId: id }), windowA, signal())).needsReview).toBe(false);
    f.result('r1', id, ['n'], [[1]]);
    const withRows = request({ connectionId: id, rows: { resultId: 'r1', count: 1 } });
    const rows = await ai().context(withRows, windowA, signal());
    expect(rows.needsReview).toBe(true);
    ai().takeContext(rows.hash, windowA);
    expect((await ai().context(withRows, windowA, signal())).needsReview).toBe(true);
    // No connection is a pair of its own.
    expect((await ai().context(request({ connectionId: null }), windowA, signal())).needsReview).toBe(true);
  });

  it('a connection reviewed for one host needs review for another', async () => {
    const id = await f.connection();
    const first = await ai().context(request({ connectionId: id }), windowA, signal());
    ai().takeContext(first.hash, windowA);
    const other = ai().save({
      kind: 'openaiCompatible',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'm',
    });
    const there = await ai().context(request({ connectionId: id, providerId: other.id }), windowA, signal());
    expect(there).toMatchObject({ needsReview: true, provider: { host: 'openrouter.ai' } });
    expect((await ai().context(request({ connectionId: id }), windowA, signal())).needsReview).toBe(false);
  });
});
