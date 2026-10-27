import { describe, expect, it, vi } from 'vitest';

import { tunnelTokens } from '#core/applets/sites/shares/tokens';
import { createMemoryStore } from '#core/store/memory';
import type { StoredSecret } from '#core/store/types';

// Tunnel tokens (sites Phase 3 plan §3.4): write-only from the renderer, stored only as main's ciphertext in
// tunnel_secrets, one per provider, and decrypted only when a share starts. No log line carries one.

describe('tunnelTokens', () => {
  function setup() {
    const store = createMemoryStore();
    const sealed: string[] = [];
    const log = vi.fn();
    const tokens = tunnelTokens({
      store,
      encrypt: (plaintext: string): Promise<StoredSecret> => {
        sealed.push(plaintext);
        return Promise.resolve({ ciphertext: `sealed-${sealed.length - 1}`, backend: 'keychain' });
      },
      decrypt: ({ ciphertext }) => Promise.resolve(sealed[Number(ciphertext.replace('sealed-', ''))] ?? ''),
    });
    return { store, tokens, log };
  }

  it('stores a token only as ciphertext, says only whether one is set, and decrypts it for a share', async () => {
    const { store, tokens } = setup();
    expect(tokens.has('ngrok')).toBe(false);

    await tokens.set('ngrok', 'tok-2Xy9');

    expect(store.tunnelSecrets.get('ngrok')).toEqual({ ciphertext: 'sealed-0', backend: 'keychain' });
    expect(JSON.stringify(store.tunnelSecrets.get('ngrok'))).not.toContain('tok-2Xy9');
    expect(tokens.has('ngrok')).toBe(true);
    expect(await tokens.read('ngrok')).toBe('tok-2Xy9');
    expect(await tokens.read('expose')).toBeNull();
  });

  it('forgets a token set to null', async () => {
    const { store, tokens } = setup();
    await tokens.set('ngrok', 'tok-2Xy9');

    await tokens.set('ngrok', null);

    expect(store.tunnelSecrets.get('ngrok')).toBeNull();
    expect(tokens.has('ngrok')).toBe(false);
  });

  it('refuses a token for Expose, which keeps its own', async () => {
    const { store, tokens } = setup();

    await expect(tokens.set('expose', 'tok-2Xy9')).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tokenNotUsed' },
    });
    expect(store.tunnelSecrets.get('expose')).toBeNull();
  });
});
