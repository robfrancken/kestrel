import type { KnownHost } from '@suite/contracts';

import type { AppStore } from '../types';
import type { RepoContext } from './context';

interface Row {
  id: string;
  host: string;
  port: number;
  key_type: string;
  fingerprint_sha256: string;
  added_at: string;
}

const toKnownHost = (row: Row): KnownHost => ({
  id: row.id,
  host: row.host,
  port: row.port,
  keyType: row.key_type,
  fingerprintSha256: row.fingerprint_sha256,
  addedAt: row.added_at,
  source: 'suite',
});

/** {brand}'s own known hosts; OpenSSH's file is merged in by the knownHosts handlers, read-only. */
export function createKnownHostsRepo({ db, now, newId, open }: RepoContext): AppStore['knownHosts'] {
  const all = db.prepare<[], Row>('SELECT * FROM known_hosts ORDER BY added_at, id');
  const find = db.prepare<[string, number], Row>(
    'SELECT * FROM known_hosts WHERE host = ? AND port = ? ORDER BY added_at, id',
  );
  const insert = db.prepare<[string, string, number, string, string, string]>(
    'INSERT INTO known_hosts (id, host, port, key_type, fingerprint_sha256, added_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const remove = db.prepare<[string]>('DELETE FROM known_hosts WHERE id = ?');

  return {
    list() {
      open();
      return all.all().map(toKnownHost);
    },
    find(host, port) {
      open();
      return find.all(host, port).map(toKnownHost);
    },
    add(entry) {
      open();
      const added: KnownHost = {
        id: newId(),
        host: entry.host,
        port: entry.port,
        keyType: entry.keyType,
        fingerprintSha256: entry.fingerprintSha256,
        addedAt: now(),
        source: 'suite',
      };
      insert.run(added.id, added.host, added.port, added.keyType, added.fingerprintSha256, added.addedAt);
      return added;
    },
    remove(id) {
      open();
      remove.run(id);
    },
  };
}
