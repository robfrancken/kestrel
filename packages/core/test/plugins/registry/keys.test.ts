import { generateKeyPairSync } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { builtInKeys, keyIdOf, parseRegistryKeys } from '#core/plugins/registry/keys';
import BUILT_IN from '#core/plugins/registry/keys.json';

// Review of #506, item 1: keys.json is parsed strictly at load, so a typo in a status can't make a key verify new lists.

const publicKey = (): string =>
  generateKeyPairSync('ed25519')
    .publicKey.export({ format: 'der', type: 'spki' })
    .subarray(-32)
    .toString('base64');
const entry = (status: string, key = publicKey()) => ({ keyId: keyIdOf(key), publicKey: key, status });

describe('parseRegistryKeys', () => {
  it('reads each status and the shipped keys.json', () => {
    const keys = ['active', 'next', 'retired', 'revoked'].map((status) => entry(status));
    expect(parseRegistryKeys(keys)).toEqual(keys);
    expect(() => parseRegistryKeys(BUILT_IN)).not.toThrow();
  });

  it.each<[string, () => unknown]>([
    ['a status that is a typo', () => [entry('Active')]],
    ['a missing status', () => [{ ...entry('active'), status: undefined }]],
    ['a key id that is not the key’s', () => [{ ...entry('active'), keyId: '0123456789abcdef' }]],
    ['a key id in capitals', () => [{ ...entry('active'), keyId: entry('active').keyId?.toUpperCase() }]],
    [
      'a key that is not 32 bytes',
      () => [{ keyId: '0123456789abcdef', publicKey: 'AAAA', status: 'active' }],
    ],
    ['an extra field', () => [{ ...entry('active'), note: 'x' }]],
    [
      'the same key twice',
      () => {
        const key = publicKey();
        return [entry('active', key), entry('retired', key)];
      },
    ],
    ['not a list', () => ({})],
  ])('refuses %s', (_, keys) => {
    expect(() => parseRegistryKeys(keys())).toThrow();
  });
});

describe('builtInKeys', () => {
  it('answers no keys for a bad list, so the registry answers notSetUp instead of trusting it', () => {
    expect(builtInKeys([entry('acitve')])).toEqual([]);
    const good = [entry('active')];
    expect(builtInKeys(good)).toEqual(good);
  });
});
