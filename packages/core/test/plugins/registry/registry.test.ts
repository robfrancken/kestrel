import { CORE_METHODS, type EgressPurpose } from '@suite/contracts';
import { createEgressGate, memoryLedgerSink, type EgressGate } from '@suite/egress';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RegistryKey } from '#core/plugins/registry/keys';
import { createRegistryService, STALE_MS } from '#core/plugins/registry/service';
import type { AppStore, PluginRegistryCacheRow } from '#core/store/types';
import { sampleIndex, startFakeRegistry, type FakeRegistry } from '../fixtures/fake-registry';

// WP 5.2 Review focus 2 (approval changes 1–4): the registry's list over a fake registry. A refused list never replaces
// the cache; a key a release revoked drops the cached list and its high-water mark; the mark ignores the URL.

const silent = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
};
let registry: FakeRegistry;
let mirror: FakeRegistry | null = null;
let clock: Date;
let row: PluginRegistryCacheRow | null;
let settings: { 'plugins.registryUrl': string };
let gate: EgressGate;

beforeEach(async () => {
  registry = await startFakeRegistry();
  clock = new Date('2026-11-01T00:00:00Z');
  row = null;
  settings = { 'plugins.registryUrl': registry.url };
  gate = createEgressGate({ sink: memoryLedgerSink(), loopback: 'listed' });
});
afterEach(async () => {
  await registry.close();
  await mirror?.close();
  mirror = null;
  vi.restoreAllMocks();
});

const store = {
  pluginRegistryCache: {
    get: () => row,
    put: (next: PluginRegistryCacheRow) => {
      row = next;
    },
    clear: () => {
      row = null;
    },
  },
  settings: { get: () => settings },
} as unknown as Pick<AppStore, 'pluginRegistryCache' | 'settings'>;

const service = (keys: readonly RegistryKey[] = registry.keys(), appVersion = '1.0.0') =>
  createRegistryService({
    store,
    gate,
    keys,
    appVersion,
    platform: 'darwin-arm64',
    now: () => clock,
    logger: silent,
    artifactOrigin: registry.origin,
  });
const publish = (
  opts: Parameters<typeof sampleIndex>[1] = {},
  sign: Parameters<FakeRegistry['publish']>[1] = {},
) => registry.publish(sampleIndex(registry.origin, { now: clock, ...opts }), sign);
const fetches = (r: FakeRegistry = registry) =>
  r.requests.filter((req) => req.path === '/registry.json').length;

describe('plugins.index through the registry service', () => {
  it("'never' with no cache answers none and asks nothing", async () => {
    publish();
    expect(await service().index('never')).toMatchObject({ state: 'none', plugins: [] });
    expect(registry.requests).toEqual([]);
  });

  it("'stale' fetches once, answers from the cache for 10 minutes, then fetches again; 'always' fetches", async () => {
    publish();
    const registryService = service();
    const first = await registryService.index('stale');
    expect(first).toMatchObject({ state: 'fresh', source: '127.0.0.1', problem: null });
    expect(first.plugins[0]?.versions.map((v) => v.version)).toEqual(['0.2.0', '0.1.0']);
    expect(first.plugins[0]?.versions[0]?.installable).toEqual({ ok: true });
    expect(await registryService.index('stale')).toMatchObject({ state: 'cached' });
    expect(fetches()).toBe(1);
    clock = new Date(clock.getTime() + STALE_MS);
    await registryService.index('stale');
    expect(fetches()).toBe(2);
    await registryService.index('always');
    expect(fetches()).toBe(3);
  });

  it('refuses each bad list with its reason, keeps the cached list, and leaves the cache row unchanged', async () => {
    publish({ sequence: 10 });
    await service().index('always');
    const cachedRow = row;
    const refusals: [string, () => void, string][] = [
      ['tampered', () => publish({ sequence: 11 }, { tamper: 'index' }), 'signatureInvalid'],
      ['an unknown key', () => publish({ sequence: 11 }, { signWith: 'unknown' }), 'unknownKey'],
      ['a revoked key', () => publish({ sequence: 11 }, { signWith: 'revoked' }), 'keyRevoked'],
      ['a retired key', () => publish({ sequence: 11 }, { signWith: 'retired' }), 'keyRetired'],
      ['a lower sequence', () => publish({ sequence: 9 }), 'rolledBack'],
      ['the same sequence with other text', () => publish({ sequence: 10, expiresInDays: 30 }), 'rolledBack'],
      [
        'an expired list',
        () =>
          publish({
            sequence: 11,
            now: new Date(clock.getTime() - 40 * 24 * 60 * 60 * 1000),
            expiresInDays: 30,
          }),
        'expired',
      ],
      ['a list for a newer app', () => publish({ sequence: 11, minAppVersion: '9.0.0' }), 'appTooOld'],
      [
        '4 MiB + 1 KiB + 1 byte',
        () => registry.serve('/registry.json', new Uint8Array(4 * 1024 * 1024 + 1025)),
        'tooLarge',
      ],
      [
        'a redirect to 127.0.0.2',
        () => registry.redirect('/registry.json', 'http://127.0.0.2:9/registry.json'),
        'network',
      ],
    ];
    for (const [name, prepare, reason] of refusals) {
      prepare();
      const answer = await service().index('always');
      expect(answer.problem?.reason, name).toBe(reason);
      expect(answer.state, name).toBe('cached');
      expect(answer.plugins, name).toHaveLength(1);
      expect(row, name).toBe(cachedRow);
    }
  });

  it('drops a cached list whose key a release revoked, mark and all, so a lower sequence from a live key is accepted', async () => {
    publish({ sequence: 1000 });
    await service().index('always');
    const afterRevocation = registry.keys({ active: 'revoked' });
    expect(await service(afterRevocation).index('never')).toMatchObject({ state: 'none' });
    expect(row).toBeNull();
    publish({ sequence: 5 }, { signWith: 'next' });
    expect(await service(afterRevocation).index('always')).toMatchObject({ state: 'fresh', problem: null });
    expect(row?.sequence).toBe(5);
  });

  it('keeps the high-water mark across a switch to a mirror', async () => {
    publish({ sequence: 10 });
    await service().index('always');
    mirror = await startFakeRegistry();
    const keys = registry.keys();
    settings['plugins.registryUrl'] = mirror.url;
    // The mirror serves bytes the registry's own keys signed.
    mirror.serve(
      '/registry.json',
      registry.publish(sampleIndex(registry.origin, { now: clock, sequence: 9 })),
    );
    expect((await service(keys).index('always')).problem?.reason).toBe('rolledBack');
    expect(row?.url).toBe(registry.url);
    mirror.serve(
      '/registry.json',
      registry.publish(sampleIndex(registry.origin, { now: clock, sequence: 11 })),
    );
    expect(await service(keys).index('always')).toMatchObject({ state: 'fresh', problem: null });
    expect(row?.url).toBe(mirror.url);
  });

  it('still lists drivers from a cached list whose key is now retired', async () => {
    publish();
    await service().index('always');
    const listed = await service(registry.keys({ active: 'retired' })).index('never');
    expect(listed).toMatchObject({ state: 'cached' });
    expect(listed.plugins).toHaveLength(1);
  });

  it('answers network on a failure, and serves the cache', async () => {
    publish();
    await service().index('always');
    registry.serve('/registry.json', '');
    await registry.close();
    const answer = await service().index('always');
    expect(answer).toMatchObject({ state: 'cached', problem: { reason: 'network' } });
    registry = await startFakeRegistry();
  });

  it("allows the registry's host only during the fetch, and the ledger lists it under the registry", async () => {
    publish();
    const real = gate.allow.bind(gate);
    const revoked = vi.fn();
    const allow = vi.spyOn(gate, 'allow').mockImplementation((rule) => {
      const granted = real(rule);
      return {
        revoke: () => {
          revoked();
          granted.revoke();
        },
      };
    });
    await service().index('always');
    expect(allow).toHaveBeenCalledTimes(1);
    const purpose = allow.mock.calls[0]?.[0].purpose as EgressPurpose;
    expect(purpose.source).toEqual({ kind: 'registry', id: '127.0.0.1' });
    expect(revoked).toHaveBeenCalledTimes(1);
    expect(gate.ledger().some((entry) => entry.source.kind === 'registry')).toBe(true);
  });

  it('answers notSetUp with no request when the app has no keys', async () => {
    publish();
    expect(await service([]).index('always')).toMatchObject({
      state: 'none',
      problem: { reason: 'notSetUp' },
    });
    expect(registry.requests).toEqual([]);
  });
});

describe('plugins.index: review of #506', () => {
  it('keeps the mark of a cached row that no longer verifies, unless its key is revoked or unknown (item 3)', async () => {
    publish({ sequence: 10 });
    await service().index('always');
    // The row's bytes no longer verify, but the key that signed them is still known: the mark stays.
    row = {
      ...(row as PluginRegistryCacheRow),
      registryBytes: publish({ sequence: 10 }, { tamper: 'signature' }),
    };
    expect(await service().index('never')).toMatchObject({ state: 'none' });
    expect(row).not.toBeNull();
    publish({ sequence: 9 });
    expect((await service().index('always')).problem?.reason).toBe('rolledBack');
    publish({ sequence: 10, expiresInDays: 30 });
    expect((await service().index('always')).problem?.reason).toBe('rolledBack');
    // The same list again verifies, and replaces the row.
    publish({ sequence: 10 });
    expect(await service().index('always')).toMatchObject({ state: 'fresh', problem: null });
    publish({ sequence: 11 });
    expect(await service().index('always')).toMatchObject({ state: 'fresh', problem: null });
    expect(row?.sequence).toBe(11);
  });

  it('drops a cached row signed by a key this version doesn’t know, mark and all (item 3)', async () => {
    publish({ sequence: 1000 });
    await service().index('always');
    const withoutActive = registry.keys().filter((key) => key.keyId !== registry.keyId('active'));
    expect(await service(withoutActive).index('never')).toMatchObject({ state: 'none' });
    expect(row).toBeNull();
  });

  it('cuts problem.message to 200 and source to 253 characters, so the answer fits the contract (item 2)', async () => {
    const host = Array.from({ length: 6 }, () => 'a'.repeat(60)).join('.');
    settings['plugins.registryUrl'] = `https://${host}/registry.json`;
    const failing = {
      allow: () => ({ revoke: () => undefined }),
      fetch: () => Promise.reject(new Error('unreachable')),
    } as unknown as EgressGate;
    const answer = await createRegistryService({
      store,
      gate: failing,
      keys: registry.keys(),
      appVersion: '1.0.0',
      platform: 'darwin-arm64',
      now: () => clock,
      logger: silent,
    }).index('always');
    expect(answer.problem?.reason).toBe('network');
    expect(answer.problem?.message.length).toBeLessThanOrEqual(200);
    expect(answer.source.length).toBeLessThanOrEqual(253);
    expect(CORE_METHODS['plugins.index'].result.safeParse(answer).success).toBe(true);
  });

  it('refuses a body with a content-encoding other than identity (item 4)', async () => {
    publish({ sequence: 10 });
    registry.serve('/registry.json', registry.publish(sampleIndex(registry.origin, { now: clock })), {
      'content-encoding': 'gzip',
    });
    expect((await service().index('always')).problem?.reason).toBe('invalid');
    expect(row).toBeNull();
  });

  it("doesn't let one caller's cancel end the fetch another caller waits for (item 4)", async () => {
    publish();
    registry.delay(200);
    const registryService = service();
    const first = new AbortController();
    const one = registryService.index('always', first.signal);
    const two = registryService.index('always', new AbortController().signal);
    first.abort();
    await expect(one).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await two).toMatchObject({ state: 'fresh', problem: null });
    expect(fetches()).toBe(1);
  });

  it('ends the shared fetch once every caller has cancelled (item 4)', async () => {
    publish();
    registry.delay(500);
    const registryService = service();
    const callers = [new AbortController(), new AbortController()];
    const answers = callers.map((caller) => registryService.index('always', caller.signal));
    for (const caller of callers) caller.abort();
    for (const answer of answers) await expect(answer).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(row).toBeNull();
    // The next ask starts a new fetch rather than joining the cancelled one.
    registry.delay(0);
    expect(await registryService.index('always')).toMatchObject({ state: 'fresh' });
  });
});
