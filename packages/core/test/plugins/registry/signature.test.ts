import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { keyIdOf, REGISTRY_KEYS } from '#core/plugins/registry/keys';
import { openSignedRegistry, RegistryError } from '#core/plugins/registry/signature';
import { sampleIndex, startFakeRegistry, type FakeRegistry } from '../fixtures/fake-registry';

// WP 5.2 §3.2 (approval changes 1 and 4): registry.json is one file, the index's exact text and its Ed25519 signature
// over a domain prefix; a retired key verifies only a cached list, a revoked one nothing.

let registry: FakeRegistry;
beforeAll(async () => {
  registry = await startFakeRegistry();
});
afterAll(() => registry.close());

const reasonOf = (run: () => unknown): string | null => {
  try {
    run();
    return null;
  } catch (error) {
    return error instanceof RegistryError ? error.reason : `not a RegistryError: ${String(error)}`;
  }
};

describe('openSignedRegistry', () => {
  it('verifies a list signed by the active or the next key, and answers the exact index text', () => {
    for (const signWith of ['active', 'next'] as const) {
      const index = JSON.stringify(sampleIndex(registry.origin));
      const opened = openSignedRegistry(registry.publish(index, { signWith }), registry.keys(), {
        cached: false,
      });
      expect(opened).toEqual({ keyId: registry.keyId(signWith), indexText: index });
    }
  });

  it('refuses one changed byte of the index or the signature, and the bare text signed without the prefix', () => {
    for (const tamper of ['index', 'signature', 'noPrefix'] as const)
      expect(
        reasonOf(() =>
          openSignedRegistry(registry.publish(sampleIndex(registry.origin), { tamper }), registry.keys(), {
            cached: false,
          }),
        ),
        tamper,
      ).toBe('signatureInvalid');
  });

  it('refuses an envelope with an extra field, a 63-byte signature or a non-string index, without parsing the index', () => {
    const good = JSON.parse(Buffer.from(registry.publish(sampleIndex(registry.origin))).toString()) as Record<
      string,
      unknown
    >;
    const bad = [
      { ...good, extra: 1 },
      { ...good, signature: Buffer.alloc(63).toString('base64') },
      { ...good, index: { format: 1 } },
    ];
    for (const envelope of bad)
      expect(
        reasonOf(() =>
          openSignedRegistry(Buffer.from(JSON.stringify(envelope)), registry.keys(), { cached: false }),
        ),
      ).toBe('invalid');
  });

  it('names an unknown, revoked or retired key, and lets a retired one verify a cached list', () => {
    const open = (signWith: 'unknown' | 'revoked' | 'retired', cached: boolean) =>
      reasonOf(() =>
        openSignedRegistry(registry.publish(sampleIndex(registry.origin), { signWith }), registry.keys(), {
          cached,
        }),
      );
    expect(open('unknown', false)).toBe('unknownKey');
    expect(open('revoked', true)).toBe('keyRevoked');
    expect(open('retired', false)).toBe('keyRetired');
    expect(open('retired', true)).toBeNull();
  });

  it('refuses an index with a lone surrogate, which UTF-8 would turn into U+FFFD under a valid signature (review of #506, 4)', () => {
    const index = JSON.stringify(sampleIndex(registry.origin)).replace('CSV files', 'CSV \ud800files');
    expect(
      reasonOf(() => openSignedRegistry(registry.publish(index), registry.keys(), { cached: false })),
    ).toBe('invalid');
  });

  it('refuses a file over 4 MiB + 1 KiB', () => {
    expect(
      reasonOf(() =>
        openSignedRegistry(new Uint8Array(4 * 1024 * 1024 + 1024 + 1), registry.keys(), { cached: false }),
      ),
    ).toBe('tooLarge');
  });
});

describe('keys.json', () => {
  it('gives every built-in key the id its key makes', () => {
    for (const key of REGISTRY_KEYS) expect(keyIdOf(key.publicKey), key.keyId).toBe(key.keyId);
  });
});
