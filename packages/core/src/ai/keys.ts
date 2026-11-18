import { suiteError } from '@suite/contracts';

import type { AppStore, StoredSecret } from '../store/types';

// AI providers' keys (WP 5.16, plan §3.1.3): write-only from the renderer, which learns only whether one is set. Each is
// sealed through main's secret storage, one per provider, and opened only for a request, never kept in memory between
// requests. Nothing here logs, and no error carries a key.

export interface AiKeysDeps {
  store: Pick<AppStore, 'ai'>;
  encrypt(plaintext: string): Promise<StoredSecret>;
  decrypt(stored: StoredSecret): Promise<string>;
}

export interface AiKeys {
  has(providerId: string): boolean;
  /** Seals the key, or forgets it (null). */
  set(providerId: string, key: string | null): Promise<void>;
  /** The key for one request; null when the provider has none. */
  read(providerId: string): Promise<string | null>;
}

export function aiKeys(deps: AiKeysDeps): AiKeys {
  return {
    has: (providerId) => deps.store.ai.secret(providerId) !== null,
    async set(providerId, key) {
      deps.store.ai.setSecret(providerId, key === null ? null : await deps.encrypt(key));
    },
    async read(providerId) {
      const stored = deps.store.ai.secret(providerId);
      if (stored === null) return null;
      try {
        return await deps.decrypt(stored);
      } catch {
        throw suiteError(
          'SECRET_UNAVAILABLE',
          'The AI provider’s key couldn’t be read. Set it again in Settings → AI.',
        );
      }
    },
  };
}
