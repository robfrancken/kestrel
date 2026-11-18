import { execFileSync } from 'node:child_process';

import { beforeAll, describe, expect, it } from 'vitest';

import { deriveKey, newSalt, type SyncKey } from '#core/sync/crypto';
import { loadSyncSecrets } from '#core/sync/secrets';
import { connection, id, machine, type Machine } from './harness';
import { bare, clone, GIT, isolatedHome, transportFor } from './git-support';

// WP 5.20 PR 7 (review focus 2): with the git target, the canary password is in no git object when secrets are
// excluded, and in none in plaintext when they are included, where it opens on the second computer.

const ID = id(7);
const CANARY = 'canary-pw-9c41e0b2';
const PASSPHRASE = 'canary-passphrase-77d3';
isolatedHome();
let key: SyncKey;
beforeAll(async () => {
  key = await deriveKey(PASSPHRASE, newSalt());
});

/** Every object in the repository, as git stores them (blobs, trees, commits), decompressed. */
const objects = (repo: string): string =>
  execFileSync(GIT!, ['cat-file', '--batch-all-objects', '--batch'], { cwd: repo, encoding: 'latin1' });

async function run(m: Machine, withKey: SyncKey | null) {
  const secrets = await loadSyncSecrets({
    store: m.store,
    broker: {
      peekStored: (connectionId, secret) =>
        Promise.resolve(m.store.secrets.get(connectionId, secret)?.ciphertext.replace(/^enc:/, '') ?? null),
      encrypt: (plaintext) => Promise.resolve({ ciphertext: `enc:${plaintext}`, backend: 'keychain' }),
      status: () => Promise.resolve({ available: true, backend: 'keychain', weak: false }),
    },
    key: withKey,
    logger: m.deps.logger,
  });
  Object.assign(m.deps, {
    secretsMac: secrets.secretsMac,
    sealSecrets: secrets.sealSecrets,
    importSecrets: secrets.importSecrets,
  });
  return m.run();
}

const onRepo = (name: string, dir: string) =>
  machine(name, { path: dir, realPath: dir }, {}, transportFor(dir));

describe.runIf(GIT !== null && process.platform !== 'win32')(
  'the git secret scan',
  { timeout: 60_000 },
  () => {
    it('excluded: the canary is in no object of the remote or the clone', async () => {
      const remote = bare();
      const dir = clone(remote, true);
      const a = onRepo('a', dir);
      a.store.connections.save(connection(ID));
      a.store.secrets.set(ID, 'dbPassword', { ciphertext: `enc:${CANARY}`, backend: 'keychain' });
      await run(a, null);
      expect(objects(remote)).toContain('connections');
      expect(objects(remote)).not.toContain(CANARY);
      expect(objects(dir)).not.toContain(CANARY);
    });

    it('included: no object holds it in plaintext, and it opens on the second computer', async () => {
      const remote = bare();
      const a = onRepo('a', clone(remote, true));
      a.store.connections.save(connection(ID));
      a.store.secrets.set(ID, 'dbPassword', { ciphertext: `enc:${CANARY}`, backend: 'keychain' });
      await run(a, key);
      expect(objects(remote)).not.toContain(CANARY);
      const bDir = clone(remote);
      const b = onRepo('b', bDir);
      await run(b, key);
      expect(b.store.connections.get(ID)).not.toBeNull();
      expect(b.store.secrets.get(ID, 'dbPassword')?.ciphertext).toBe(`enc:${CANARY}`);
      expect(objects(bDir)).not.toContain(CANARY);
    });
  },
);
