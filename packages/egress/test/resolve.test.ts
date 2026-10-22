import dns, { type LookupAddress } from 'node:dns';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { resolvesToLoopback } from '../src';
import { installRecorder } from '../src/testing/recorder';

// The health ladder's `*.localhost` check (sites design §7.2): one system lookup, true only when every address it
// finds is loopback. It looks up `*.localhost` names only, so it never becomes a way to resolve anything else.

type LookupCallback = (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void;

/** Makes dns.lookup answer with `answer`, or never when it is null. */
function fakeLookup(answer: { error?: NodeJS.ErrnoException; addresses?: LookupAddress[] } | null) {
  return vi.spyOn(dns, 'lookup').mockImplementation(((
    _name: string,
    _options: unknown,
    callback: LookupCallback,
  ) => {
    if (answer !== null) queueMicrotask(() => callback(answer.error ?? null, answer.addresses ?? []));
  }) as unknown as typeof dns.lookup);
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('resolvesToLoopback', () => {
  it.each([
    'example.com',
    'localhost',
    'localhost.example.com',
    'xlocalhost',
    'a.localhost.example',
    'a b.localhost',
    '',
  ])('refuses %j, and looks nothing up', async (name) => {
    const lookup = fakeLookup({ addresses: [{ address: '127.0.0.1', family: 4 }] });
    await expect(resolvesToLoopback(name)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(lookup).not.toHaveBeenCalled();
  });

  it('is true when every address is loopback', async () => {
    const lookup = fakeLookup({
      addresses: [
        { address: '127.0.0.1', family: 4 },
        { address: '::1', family: 6 },
      ],
    });
    await expect(resolvesToLoopback('resolver-check.localhost')).resolves.toBe(true);
    expect(lookup).toHaveBeenCalledWith('resolver-check.localhost', { all: true }, expect.any(Function));
  });

  it('is false when any address is not loopback', async () => {
    fakeLookup({
      addresses: [
        { address: '127.0.0.1', family: 4 },
        { address: '192.0.2.7', family: 4 },
      ],
    });
    await expect(resolvesToLoopback('resolver-check.localhost')).resolves.toBe(false);
  });

  it('is false when the lookup fails or finds nothing', async () => {
    fakeLookup({ error: Object.assign(new Error('not found'), { code: 'ENOTFOUND' }) });
    await expect(resolvesToLoopback('resolver-check.localhost')).resolves.toBe(false);
    vi.restoreAllMocks();
    fakeLookup({ addresses: [] });
    await expect(resolvesToLoopback('resolver-check.localhost')).resolves.toBe(false);
  });

  it('is false when there is no answer within 2 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fakeLookup(null);
    let result: boolean | null = null;
    const pending = resolvesToLoopback('resolver-check.localhost').then((value) => (result = value));

    await vi.advanceTimersByTimeAsync(1_999);
    expect(result).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(result).toBe(false);
  });
});

describe('the network recorder and *.localhost', () => {
  it('treats a lookup of a *.localhost name as a loopback query, not a host for the ledger', async () => {
    const lookup = () =>
      new Promise<void>((resolve) => dns.lookup('resolver-check.localhost', () => resolve()));

    const recorder = installRecorder();
    try {
      await lookup();
      expect(recorder.destinations()).toEqual([]);
    } finally {
      recorder.uninstall();
    }

    const listed = installRecorder({ loopback: true });
    try {
      await lookup();
      expect(listed.destinations()).toEqual([{ host: 'resolver-check.localhost', port: null }]);
    } finally {
      listed.uninstall();
    }
  });
});
