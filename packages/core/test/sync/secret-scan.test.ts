import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { deriveKey, newSalt, type SyncKey } from '#core/sync/crypto';
import { loadSyncSecrets } from '#core/sync/secrets';
import { clock, connection, id, machine, sharedFolder, type Machine } from './harness';

// WP 5.20 acceptance 2 (plan §3.3, PR 5): a canary password, excluded, is in no byte under the sync folder; included,
// it is never there in plaintext and opens on the second computer. Neither the password nor the passphrase reaches
// a log line, an event, the review list or the store's own bytes.

const ID = id(7);
const CANARY = 'canary-pw-5f2e91c7';
const PASSPHRASE = 'canary-passphrase-a81d';
let key: SyncKey;
beforeAll(async () => {
  key = await deriveKey(PASSPHRASE, newSalt());
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : [full];
  });
}
const folderBytes = (root: string): string =>
  files(root)
    .map((file) => readFileSync(file, 'latin1'))
    .join('\n');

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
    fileOptions: m.deps.fileOptions,
    logger: m.deps.logger,
  });
  Object.assign(m.deps, {
    secretsMac: secrets.secretsMac,
    sealSecrets: secrets.sealSecrets,
    importSecrets: secrets.importSecrets,
  });
  return m.run();
}

/** Every place a secret could leak to on `m`, besides the folder. */
const sinks = (m: Machine): string =>
  JSON.stringify([
    m.warnings,
    m.events,
    m.store.sync.items.list(),
    m.store.sync.entities.all(),
    m.store.sync.config.get(),
  ]);

describe('the secret scan', () => {
  it('excluded: the canary is in no byte of any file under the folder', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    a.store.connections.save(connection(ID));
    a.store.secrets.set(ID, 'dbPassword', { ciphertext: `enc:${CANARY}`, backend: 'keychain' });
    await run(a, null);
    expect(files(root.path).length).toBeGreaterThan(1);
    expect(folderBytes(root.path)).not.toContain(CANARY);
    expect(folderBytes(root.path)).not.toContain(Buffer.from(CANARY).toString('base64'));
    expect(sinks(a)).not.toContain(CANARY);
  });

  it('included: the canary is never there in plaintext, and opens on the second machine', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = machine('b', root);
    a.store.connections.save(connection(ID));
    a.store.secrets.set(ID, 'dbPassword', { ciphertext: `enc:${CANARY}`, backend: 'keychain' });
    await run(a, key);
    const bytes = folderBytes(root.path);
    for (const form of [
      CANARY,
      Buffer.from(CANARY).toString('base64'),
      Buffer.from(CANARY).toString('base64url'),
    ])
      expect(bytes).not.toContain(form);
    expect(bytes).not.toContain(PASSPHRASE);
    clock.tick();
    await run(b, key);
    expect(b.store.secrets.get(ID, 'dbPassword')?.ciphertext).toBe(`enc:${CANARY}`);
    for (const m of [a, b]) {
      expect(sinks(m)).not.toContain(CANARY);
      expect(sinks(m)).not.toContain(PASSPHRASE);
    }
  });
});
