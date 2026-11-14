import { describe, expect, it } from 'vitest';

import { STORES, useStore } from './fixtures';

// B8 (2.78.0; migration 037): the S3 service's key pair, one per computer: the first pair made is the one kept, so two
// set-ups at once still agree on it, and the secret key is only ever ciphertext.

const first = {
  accessKeyId: 'AKLOCALS3ABCDEFGHIJK',
  secret: { ciphertext: 'enc:first', backend: 'keychain' },
};
const second = {
  accessKeyId: 'AKLOCALS3ZYXWVUTSRQP',
  secret: { ciphertext: 'enc:second', backend: 'keychain' },
};

describe.each(STORES)('%s store: the local S3 key pair', (_name, make) => {
  const fixture = useStore(make);

  it('has none until one is made, then keeps the first one made', () => {
    const { store } = fixture;
    expect(store.localS3Keys.get()).toBeNull();
    expect(store.localS3Keys.create(first)).toEqual(first);
    expect(store.localS3Keys.create(second)).toEqual(first);
    expect(store.localS3Keys.get()).toEqual(first);
  });
});
