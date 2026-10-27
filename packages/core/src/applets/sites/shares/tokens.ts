import { suiteError } from '@suite/contracts';

import type { AppStore, StoredSecret, TunnelProvider } from '#core/store/types';
import { TUNNELS } from './tools';

// Tunnel tokens (sites Phase 3 plan §3.4): write-only from the renderer, which learns only whether one is set. Each is
// stored as main's ciphertext in tunnel_secrets, one per provider, and decrypted only when a share starts, into the
// tool's environment. Nothing here logs, and no error carries a token.

export interface TunnelTokensDeps {
  store: Pick<AppStore, 'tunnelSecrets'>;
  encrypt(plaintext: string): Promise<StoredSecret>;
  decrypt(stored: StoredSecret): Promise<string>;
}

export interface TunnelTokens {
  has(kind: TunnelProvider): boolean;
  /** Stores the token, or forgets it (null). Refused for a tool that takes none from {brand}. */
  set(kind: TunnelProvider, token: string | null): Promise<void>;
  read(kind: TunnelProvider): Promise<string | null>;
}

export function tunnelTokens(deps: TunnelTokensDeps): TunnelTokens {
  return {
    has: (kind) => deps.store.tunnelSecrets.get(kind) !== null,
    async set(kind, token) {
      if (token === null) return deps.store.tunnelSecrets.set(kind, null);
      if (TUNNELS[kind].tokenEnv === null)
        throw suiteError('INVALID_INPUT', 'This tool keeps its own token: set it with the tool itself.', {
          data: { reason: 'tokenNotUsed' },
        });
      deps.store.tunnelSecrets.set(kind, await deps.encrypt(token));
    },
    async read(kind) {
      const stored = deps.store.tunnelSecrets.get(kind);
      if (stored === null) return null;
      try {
        return await deps.decrypt(stored);
      } catch {
        throw suiteError('SECRET_UNAVAILABLE', 'The tunnel’s token couldn’t be read. Set it again.');
      }
    },
  };
}
