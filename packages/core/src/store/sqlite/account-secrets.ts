import type { AppStore } from '../types';
import type { RepoContext } from './context';

// Review design §3.13: an account's tokens, ciphertext only (spec 01 §4.7). Rows cascade with their account.

export function createAccountSecretsRepo({ db, open }: RepoContext): AppStore['accountSecrets'] {
  const read = db.prepare<[string, string], { ciphertext: string; backend: string }>(
    'SELECT ciphertext, backend FROM account_secrets WHERE account_id = ? AND key = ?',
  );
  const write = db.prepare<[string, string, string, string]>(
    `INSERT INTO account_secrets (account_id, key, ciphertext, backend) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, key) DO UPDATE SET ciphertext = excluded.ciphertext, backend = excluded.backend`,
  );
  const drop = db.prepare<[string, string]>('DELETE FROM account_secrets WHERE account_id = ? AND key = ?');

  return {
    get(accountId, key) {
      open();
      const row = read.get(accountId, key);
      return row ? { ciphertext: row.ciphertext, backend: row.backend } : null;
    },
    set(accountId, key, value) {
      open();
      if (value === null) drop.run(accountId, key);
      else write.run(accountId, key, value.ciphertext, value.backend);
    },
  };
}
