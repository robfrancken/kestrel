import { suiteError } from '@suite/contracts';

import { definedOnly } from '../patch';
import type { AppStore, StoredAccount } from '../types';
import type { RepoContext } from './context';

// Review design §3.3: code-host sign-ins. One per (kind, host): putting another removes the old one, whose secrets
// cascade.

interface Row {
  id: string;
  kind: StoredAccount['kind'];
  host: string;
  login: string;
  name: string | null;
  auth: StoredAccount['auth'];
  client_id: string | null;
  access_expires_at: string | null;
  refresh_expires_at: string | null;
  state: StoredAccount['state'];
  created_at: string;
}

const toAccount = (row: Row): StoredAccount => ({
  id: row.id,
  kind: row.kind,
  host: row.host,
  login: row.login,
  name: row.name,
  auth: row.auth,
  clientId: row.client_id,
  accessExpiresAt: row.access_expires_at,
  refreshExpiresAt: row.refresh_expires_at,
  state: row.state,
  createdAt: row.created_at,
});

export function createAccountsRepo({ db, open }: RepoContext): AppStore['accounts'] {
  const all = db.prepare<[], Row>('SELECT * FROM accounts ORDER BY created_at, id');
  const one = db.prepare<[string], Row>('SELECT * FROM accounts WHERE id = ?');
  const drop = db.prepare<[string]>('DELETE FROM accounts WHERE id = ?');
  const dropSame = db.prepare<[string, string, string]>(
    'DELETE FROM accounts WHERE kind = ? AND host = ? AND id <> ?',
  );
  const insert = db.prepare<[Row]>(
    `INSERT INTO accounts (id, kind, host, login, name, auth, client_id, access_expires_at, refresh_expires_at, state,
       created_at)
     VALUES (@id, @kind, @host, @login, @name, @auth, @client_id, @access_expires_at, @refresh_expires_at, @state,
       @created_at)
     ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, host = excluded.host, login = excluded.login,
       name = excluded.name, auth = excluded.auth, client_id = excluded.client_id,
       access_expires_at = excluded.access_expires_at, refresh_expires_at = excluded.refresh_expires_at,
       state = excluded.state`,
  );
  const toRow = (a: StoredAccount): Row => ({
    id: a.id,
    kind: a.kind,
    host: a.host,
    login: a.login,
    name: a.name,
    auth: a.auth,
    client_id: a.clientId,
    access_expires_at: a.accessExpiresAt,
    refresh_expires_at: a.refreshExpiresAt,
    state: a.state,
    created_at: a.createdAt,
  });
  const put = db.transaction((account: StoredAccount) => {
    dropSame.run(account.kind, account.host, account.id);
    insert.run(toRow(account));
  });

  return {
    list() {
      open();
      return all.all().map(toAccount);
    },
    get(id) {
      open();
      const row = one.get(id);
      return row ? toAccount(row) : null;
    },
    put(account) {
      open();
      put(account);
    },
    update(id, patch) {
      open();
      const row = one.get(id);
      if (!row) throw suiteError('NOT_FOUND', `Account ${id} not found`);
      const next = { ...toAccount(row), ...definedOnly(patch) };
      insert.run(toRow(next));
      return next;
    },
    remove(id) {
      open();
      drop.run(id);
    },
  };
}
