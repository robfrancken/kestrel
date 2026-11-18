import { describe, expect, it } from 'vitest';

import type { StoredAccount } from '#core/store/types';
import { STORES, useStore } from './fixtures';

// Review design §3.3: code-host sign-ins and their ciphertext, in both stores. One account per kind and host; its
// secrets go with it.

const account = (id: string, host = 'github.com'): StoredAccount => ({
  id,
  kind: 'github',
  host,
  login: 'ana',
  name: 'Ana Lima',
  auth: 'app',
  clientId: 'Iv1.x',
  accessExpiresAt: '2026-10-21T18:00:00.000Z',
  refreshExpiresAt: '2027-04-21T10:00:00.000Z',
  state: 'ok',
  createdAt: '2026-10-21T10:00:00.000Z',
});
const secret = { ciphertext: 'enc:abc', backend: 'keychain' };

describe.each(STORES)('%s store: accounts', (_name, make) => {
  const f = useStore(make);

  it('saves, reads and updates an account', () => {
    f.store.accounts.put(account('a1'));
    expect(f.store.accounts.list()).toEqual([account('a1')]);
    expect(f.store.accounts.update('a1', { state: 'expired', accessExpiresAt: null })).toMatchObject({
      state: 'expired',
      accessExpiresAt: null,
      login: 'ana',
    });
    expect(f.store.accounts.get('a1')?.state).toBe('expired');
    expect(() => f.store.accounts.update('nope', { state: 'ok' })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });

  it('keeps one account per kind and host: a new one replaces the old and its secrets', () => {
    f.store.accounts.put(account('a1'));
    f.store.accountSecrets.set('a1', 'accessToken', secret);
    f.store.accounts.put(account('a2', 'acme.ghe.com'));
    f.store.accounts.put(account('a3'));
    expect(f.store.accounts.list().map((a) => a.id).sort()).toEqual(['a2', 'a3']);
    expect(f.store.accountSecrets.get('a1', 'accessToken')).toBeNull();
  });

  it('keeps ciphertext by account and key, and drops it with the account', () => {
    f.store.accounts.put(account('a1'));
    f.store.accountSecrets.set('a1', 'accessToken', secret);
    f.store.accountSecrets.set('a1', 'refreshToken', { ciphertext: 'enc:def', backend: 'keychain' });
    expect(f.store.accountSecrets.get('a1', 'accessToken')).toEqual(secret);
    f.store.accountSecrets.set('a1', 'refreshToken', null);
    expect(f.store.accountSecrets.get('a1', 'refreshToken')).toBeNull();
    f.store.accounts.remove('a1');
    expect(f.store.accountSecrets.get('a1', 'accessToken')).toBeNull();
    expect(() => f.store.accountSecrets.set('a1', 'accessToken', secret)).toThrow();
  });
});
