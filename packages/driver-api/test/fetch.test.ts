import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { CONFORMANCE_GROUPS, type ConformanceOptions } from '../src/conformance';
import { watchFetch, type FetchWatch } from '../src/conformance/fetch-group';
import { createFakeDriver, type ConnectParams } from '../src';

// ConnectParams.fetch (suite principles §3.2, WP 5.7): the core's egress gate hands HTTP drivers their fetch.

const params = (overrides: Partial<ConnectParams> = {}): ConnectParams => ({
  host: null,
  port: null,
  socketPath: null,
  user: 'u',
  password: null,
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'TestApp',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
  ...overrides,
});

const noContent = (): Promise<Response> => Promise.resolve(new Response(null, { status: 204 }));

describe('ConnectParams.fetch', () => {
  it('is an optional fetch that takes a URL and request options', () => {
    expectTypeOf<ConnectParams['fetch']>().toEqualTypeOf<
      ((url: string, init: RequestInit) => Promise<Response>) | undefined
    >();
    expectTypeOf(params()).toExtend<ConnectParams>();
  });

  it('has an opt-in conformance group, run last', () => {
    expect(CONFORMANCE_GROUPS.at(-1)).toBe('fetch');
    expectTypeOf<ConformanceOptions['fetch']>().toEqualTypeOf<boolean | undefined>();
  });
});

describe('FakeDriver and fetch', () => {
  it('made with speaksHttp, sends one request through params.fetch per connect', async () => {
    const { descriptor } = createFakeDriver({ speaksHttp: true });
    const fetch = vi.fn<NonNullable<ConnectParams['fetch']>>(noContent);
    const session = await descriptor.connect(params({ fetch }), new AbortController().signal);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toMatch(/^https:\/\//);
    await session.close();
  });

  it('by default, sends nothing through params.fetch: the core hands every driver one', async () => {
    const { descriptor } = createFakeDriver();
    const fetch = vi.fn<NonNullable<ConnectParams['fetch']>>(noContent);
    const session = await descriptor.connect(params({ fetch }), new AbortController().signal);
    expect(fetch).not.toHaveBeenCalled();
    await session.close();
  });

  it('connects as before without one', async () => {
    const { descriptor } = createFakeDriver();
    const session = await descriptor.connect(params(), new AbortController().signal);
    expect(session.isAlive()).toBe(true);
    await session.close();
  });
});

describe('watchFetch (the fetch group’s watch)', () => {
  let watch: FetchWatch | null = null;
  const reached = vi.fn(noContent);
  afterEach(() => {
    watch?.restore();
    watch = null;
    vi.unstubAllGlobals();
    reached.mockClear();
  });

  it('counts requests through its fetch, and a global fetch they make is not stray', async () => {
    vi.stubGlobal('fetch', reached);
    watch = watchFetch((url, init) => globalThis.fetch(url, init));
    await watch.fetch('https://db.example.test/v2', { method: 'GET' });
    await watch.fetch('https://db.example.test/v2/pipeline', { method: 'POST' });
    expect(watch.calls()).toBe(2);
    expect(watch.stray()).toBe(0);
    expect(reached).toHaveBeenCalledTimes(2);
  });

  it('counts a global fetch made outside its fetch as stray, and still sends it', async () => {
    vi.stubGlobal('fetch', reached);
    watch = watchFetch(noContent);
    await globalThis.fetch('https://db.example.test/v2');
    expect(watch.stray()).toBe(1);
    expect(watch.calls()).toBe(0);
    expect(reached).toHaveBeenCalledTimes(1);
  });

  it('puts the global fetch back when restored', () => {
    const original = globalThis.fetch;
    watch = watchFetch(noContent);
    expect(globalThis.fetch).not.toBe(original);
    watch.restore();
    watch = null;
    expect(globalThis.fetch).toBe(original);
  });
});
