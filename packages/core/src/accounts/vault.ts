import { suiteError, type Account } from '@suite/contracts';

import type { AccountSecretKey, AppStore, StoredAccount, StoredSecret } from '../store/types';

// Review design §3.3 and §3.13: where sign-ins and their tokens live. Saved accounts are rows with ciphertext only,
// encrypted through main; memory-only ones live here and are gone when the core stops. A token is decrypted only to
// be sent.

export interface Tokens {
  accessToken: string;
  refreshToken: string | null;
  accessExpiresAt: string | null;
  refreshExpiresAt: string | null;
}

export interface VaultDeps {
  store: Pick<AppStore, 'accounts' | 'accountSecrets'>;
  /** Through main's safeStorage (spec 01 §4.7). */
  secrets: {
    encrypt(plaintext: string): Promise<StoredSecret>;
    decrypt(secret: StoredSecret): Promise<string>;
  };
}

export interface Vault {
  all(): StoredAccount[];
  /** NOT_FOUND for an unknown id. */
  get(id: string): StoredAccount;
  view(account: StoredAccount): Account;
  token(id: string, key: AccountSecretKey): Promise<string | null>;
  /** New tokens from a refresh; the account is ok again. */
  keep(id: string, tokens: Tokens): Promise<void>;
  /** True when the state changed. */
  expire(id: string): boolean;
  /**
   * Encrypts the tokens first, then returns the write: a refusal from main leaves nothing changed, so the caller can
   * replace the old sign-in only once the new one is sure to be saved.
   */
  prepare(account: StoredAccount, tokens: Tokens, memoryOnly: boolean): Promise<() => void>;
  remove(id: string): void;
  /** Forgets every memory-only account. */
  clear(): void;
}

export function createVault({ store, secrets }: VaultDeps): Vault {
  const memory = new Map<string, { account: StoredAccount; tokens: Map<AccountSecretKey, string> }>();

  const seal = async (tokens: Tokens) => ({
    access: await secrets.encrypt(tokens.accessToken),
    refresh: tokens.refreshToken === null ? null : await secrets.encrypt(tokens.refreshToken),
  });
  const expiries = (tokens: Tokens) => ({
    accessExpiresAt: tokens.accessExpiresAt,
    refreshExpiresAt: tokens.refreshExpiresAt,
    state: 'ok' as const,
  });

  const get = (id: string): StoredAccount => {
    const found = memory.get(id)?.account ?? store.accounts.get(id);
    if (!found) throw suiteError('NOT_FOUND', `Account ${id} not found`);
    return found;
  };

  return {
    all: () => [...store.accounts.list(), ...[...memory.values()].map((m) => m.account)],
    get,
    view: (a) => ({
      id: a.id,
      kind: a.kind,
      host: a.host,
      login: a.login,
      name: a.name,
      auth: a.auth,
      state: a.state,
      refreshExpiresAt: a.refreshExpiresAt,
      // Review Phase 3 plan §3.3.2: a pasted token is its own access token, so its expiry (GitLab's) is the token's.
      tokenExpiresAt: a.auth === 'token' ? a.accessExpiresAt : null,
      memoryOnly: memory.has(a.id),
    }),

    async token(id, key) {
      const kept = memory.get(id);
      if (kept) return kept.tokens.get(key) ?? null;
      const secret = store.accountSecrets.get(id, key);
      return secret === null ? null : secrets.decrypt(secret);
    },

    async keep(id, tokens) {
      const kept = memory.get(id);
      if (kept) {
        kept.tokens.set('accessToken', tokens.accessToken);
        if (tokens.refreshToken === null) kept.tokens.delete('refreshToken');
        else kept.tokens.set('refreshToken', tokens.refreshToken);
        Object.assign(kept.account, expiries(tokens));
        return;
      }
      const sealed = await seal(tokens);
      store.accountSecrets.set(id, 'accessToken', sealed.access);
      store.accountSecrets.set(id, 'refreshToken', sealed.refresh);
      store.accounts.update(id, expiries(tokens));
    },

    expire(id) {
      const account = get(id);
      if (account.state === 'expired') return false;
      if (memory.has(id)) account.state = 'expired';
      else store.accounts.update(id, { state: 'expired' });
      return true;
    },

    async prepare(account, tokens, memoryOnly) {
      if (memoryOnly) {
        const kept = new Map<AccountSecretKey, string>([['accessToken', tokens.accessToken]]);
        if (tokens.refreshToken !== null) kept.set('refreshToken', tokens.refreshToken);
        return () => memory.set(account.id, { account, tokens: kept });
      }
      const sealed = await seal(tokens);
      return () => {
        store.accounts.put(account);
        store.accountSecrets.set(account.id, 'accessToken', sealed.access);
        store.accountSecrets.set(account.id, 'refreshToken', sealed.refresh);
      };
    },

    remove(id) {
      if (!memory.delete(id)) store.accounts.remove(id);
    },

    clear: () => memory.clear(),
  };
}
