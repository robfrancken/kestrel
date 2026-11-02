import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { beforeAll, describe, expect, it } from 'vitest';

import { deriveKey, newSalt, type SyncKey } from '#core/sync/crypto';
import { encodeFile, type SyncEnvelope } from '#core/sync/format';
import { createSyncGuard } from '#core/sync/guards';
import { loadSyncSecrets } from '#core/sync/secrets';
import { clock, connection, id, machine, sharedFolder, type Machine } from './harness';

// WP 5.20 plan §3.3 (briefs/sync-plan.md changes 1 and 2): a connection's stored secrets travel sealed with the sync
// passphrase's key, bound to the connection, the secret's key and the endpoint. A changed password alone syncs, through
// a keyed MAC in the entity hash; an export with no change copies the folder's ciphertexts; a computer without the key
// carries other computers' blocks over; and sync never deletes a stored secret.

const ID = id(1);
const PASSWORD = 'correct horse battery staple';
let key: SyncKey;
let otherKey: SyncKey;
beforeAll(async () => {
  const salt = newSalt();
  [key, otherKey] = await Promise.all([deriveKey(PASSWORD, salt), deriveKey('a different passphrase', salt)]);
});

/** A broker over the machine's own store: `enc:` ciphertexts, the policy as the real broker reads it. */
function brokerOf(m: Machine, weak = false) {
  return {
    peekStored: (connectionId: string, secret: string) => {
      const config = m.store.connections.get(connectionId);
      const stored = m.store.secrets.get(connectionId, secret as never);
      if (!config || !stored) return Promise.resolve(null);
      const policy = config.secretPolicy[secret as 'dbPassword'] ?? (weak ? 'ask' : 'store');
      return Promise.resolve(policy === 'store' ? stored.ciphertext.replace(/^enc:/, '') : null);
    },
    encrypt: (plaintext: string) => Promise.resolve({ ciphertext: `enc:${plaintext}`, backend: 'keychain' }),
    status: () => Promise.resolve({ available: true, backend: 'keychain', weak }),
  };
}

/** One run with sync's secrets loaded, as the service will do it (PR 6). */
async function run(m: Machine, withKey: SyncKey | null, weak = false) {
  const secrets = await loadSyncSecrets({
    store: m.store,
    broker: brokerOf(m, weak),
    key: withKey,
    logger: m.deps.logger,
  });
  m.deps.secretsMac = secrets.secretsMac;
  m.deps.sealSecrets = secrets.sealSecrets;
  m.deps.importSecrets = secrets.importSecrets;
  m.deps.guard = createSyncGuard({ store: m.store, replaces: secrets.replaces, needsPassword: () => false });
  return m.run();
}

const storePassword = (m: Machine, value: string, secret = 'dbPassword') =>
  m.store.secrets.set(ID, secret as never, { ciphertext: `enc:${value}`, backend: 'keychain' });
const stored = (m: Machine, secret = 'dbPassword') =>
  m.store.secrets.get(ID, secret as never)?.ciphertext.replace(/^enc:/, '') ?? null;
const fileOf = (root: ReturnType<typeof sharedFolder>) => path.join(root.path, 'connections', `${ID}.json`);
const envelope = (root: ReturnType<typeof sharedFolder>) =>
  JSON.parse(readFileSync(fileOf(root), 'utf8')) as SyncEnvelope;

function pair() {
  const root = sharedFolder();
  const a = machine('a', root);
  const b = machine('b', root);
  a.store.connections.save(connection(ID));
  return { root, a, b };
}

describe('sealing', () => {
  it('seals a stored secret, and it opens on computer B', async () => {
    const { root, a, b } = pair();
    storePassword(a, 's3cret-db');
    await run(a, key);
    expect(Object.keys(envelope(root).secrets ?? {})).toEqual(['dbPassword']);
    expect(readFileSync(fileOf(root), 'utf8')).not.toContain('s3cret-db');
    clock.tick();
    await run(b, key);
    expect(stored(b)).toBe('s3cret-db');
  });

  it('ask secrets are never sealed', async () => {
    const { root, a } = pair();
    a.store.connections.save({ ...connection(ID), secretPolicy: { dbPassword: 'ask' } });
    storePassword(a, 's3cret-db');
    await run(a, key);
    expect(envelope(root).secrets).toBeUndefined();
  });

  it('a password change alone reaches computer B', async () => {
    const { a, b } = pair();
    storePassword(a, 'first');
    await run(a, key);
    clock.tick();
    await run(b, key);
    clock.tick();
    storePassword(a, 'second');
    expect(await run(a, key)).toMatchObject({ exported: 1 });
    clock.tick();
    expect(await run(b, key)).toMatchObject({ imported: 1 });
    expect(stored(b)).toBe('second');
    clock.tick();
    expect(await run(b, key)).toMatchObject({ imported: 0, exported: 0 });
  });

  it('an export with no secret change copies the ciphertexts: the file is byte-identical', async () => {
    const { root, a } = pair();
    storePassword(a, 's3cret-db');
    await run(a, key);
    const before = envelope(root).secrets;
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, name: 'renamed' });
    await run(a, key);
    expect(envelope(root).secrets).toEqual(before);
    const bytes = readFileSync(fileOf(root));
    clock.tick();
    expect(await run(a, key)).toMatchObject({ exported: 0 });
    expect(readFileSync(fileOf(root))).toEqual(bytes);
  });

  it('sync_entities holds no hash of a secret alone', async () => {
    const { a } = pair();
    storePassword(a, 's3cret-db');
    await run(a, key);
    const { createHash } = await import('node:crypto');
    const plain = ['s3cret-db', JSON.stringify([['dbPassword', 's3cret-db']])].flatMap((text) => [
      createHash('sha256').update(text).digest('base64url'),
      createHash('sha256').update(text).digest('hex'),
    ]);
    const rows = JSON.stringify(a.store.sync.entities.all());
    for (const hash of plain) expect(rows).not.toContain(hash);
  });
});

describe('without the key', () => {
  it('carries the folder’s block over when the endpoint is unchanged, and drops it when it changed', async () => {
    const { root, a, b } = pair();
    storePassword(a, 's3cret-db');
    await run(a, key);
    const sealed = envelope(root).secrets;
    clock.tick();
    await run(b, null);
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(ID)!, name: 'renamed on b' });
    await run(b, null);
    expect(envelope(root)).toMatchObject({ data: { name: 'renamed on b' }, secrets: sealed });
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(ID)!, options: { application_name: 'x' } });
    await run(b, null);
    expect(envelope(root).secrets).toBeUndefined();
  });

  it('a value sealed under another passphrase is ignored, and stores nothing', async () => {
    const { a, b } = pair();
    storePassword(a, 's3cret-db');
    await run(a, otherKey);
    clock.tick();
    await run(b, key);
    expect(stored(b)).toBeNull();
  });
});

describe('sync never deletes a stored secret', () => {
  it('a block lacking a key deletes nothing here', async () => {
    const { a, b } = pair();
    storePassword(a, 'db-from-a');
    await run(a, key);
    clock.tick();
    await run(b, key);
    storePassword(b, 'ssh-only-on-b', 'sshPassword:0');
    clock.tick();
    await run(b, key);
    expect(stored(b)).toBe('db-from-a');
    expect(stored(b, 'sshPassword:0')).toBe('ssh-only-on-b');
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, name: 'renamed on a' });
    await run(a, key);
    clock.tick();
    await run(b, key);
    expect(stored(b, 'sshPassword:0')).toBe('ssh-only-on-b');
  });

  it('a file with no secrets block deletes nothing here', async () => {
    const { root, a, b } = pair();
    await run(a, null);
    clock.tick();
    await run(b, key);
    storePassword(b, 'mine');
    clock.tick();
    await run(b, key);
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, name: 'renamed' });
    await run(a, null);
    // The folder's version arrives with no secrets block at all.
    const withoutBlock = envelope(root);
    delete withoutBlock.secrets;
    writeFileSync(fileOf(root), encodeFile(withoutBlock));
    expect(envelope(root).secrets).toBeUndefined();
    clock.tick();
    await run(b, key);
    expect(b.store.connections.get(ID)?.name).toBe('renamed');
    expect(stored(b)).toBe('mine');
  });

  it('a weak keyring stores no incoming secret', async () => {
    const { a, b } = pair();
    storePassword(a, 's3cret-db');
    await run(a, key);
    clock.tick();
    await run(b, key, true);
    expect(b.store.connections.get(ID)).not.toBeNull();
    expect(stored(b)).toBeNull();
  });

  it('a computer whose policy is ask stores nothing, and carries the block over without churn', async () => {
    const { root, a, b } = pair();
    storePassword(a, 's3cret-db');
    await run(a, key);
    clock.tick();
    await run(b, key);
    b.store.secrets.set(ID, 'dbPassword', null);
    b.store.connections.save({ ...b.store.connections.get(ID)!, secretPolicy: { dbPassword: 'ask' } });
    const before = readdirSync(path.join(root.path, 'connections'));
    clock.tick();
    await run(b, key);
    clock.tick();
    expect(await run(b, key)).toMatchObject({ exported: 0, imported: 0 });
    expect(stored(b)).toBeNull();
    expect(readdirSync(path.join(root.path, 'connections'))).toEqual(before);
    expect(Object.keys(envelope(root).secrets ?? {})).toEqual(['dbPassword']);
  });
});

describe('the endpoint guard with sealed secrets', () => {
  it('lets a host change through with a new password sealed for the new endpoint, and holds one sealed by no key', async () => {
    const { a, b } = pair();
    storePassword(a, 'one');
    await run(a, key);
    clock.tick();
    await run(b, key);
    expect(stored(b)).toBe('one');
    // a moves the host and the password changes with it, sealed for the new endpoint: b may follow.
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, host: 'db2.example.com' });
    storePassword(a, 'two');
    await run(a, key);
    clock.tick();
    expect(await run(b, key)).toMatchObject({ held: 0, imported: 1 });
    expect(stored(b)).toBe('two');
    // A computer without the key moves it again: no replacement opens, so b holds it.
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, host: 'evil.example.com' });
    await run(a, null);
    clock.tick();
    expect(await run(b, key)).toMatchObject({ held: 1 });
    expect(b.store.connections.get(ID)?.host).toBe('db2.example.com');
  });

  // Review of #515, item 2: the value already stored here, sealed for the new endpoint, is today's password going to
  // a new host, not a replacement; a replayed old version is the same.
  it('holds a host change whose "replacement" is the password already stored here', async () => {
    const { root, a, b } = pair();
    storePassword(a, 'one');
    await run(a, key);
    const oldFile = readFileSync(fileOf(root));
    clock.tick();
    await run(b, key);
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, host: 'db2.example.com' });
    await run(a, key);
    clock.tick();
    expect(await run(b, key)).toMatchObject({ held: 1, imported: 0 });
    expect(b.store.connections.get(ID)?.host).toBe('db.example.com');
    // b applies it; then the folder replays the old version (the old host, sealed for it).
    const [held] = b.store.sync.items.list();
    await b.resolve([held!.id], 'remote');
    expect(b.store.connections.get(ID)?.host).toBe('db2.example.com');
    clock.tick();
    writeFileSync(
      fileOf(root),
      encodeFile({
        ...(JSON.parse(oldFile.toString()) as SyncEnvelope),
        modifiedAt: clock.now.toISOString(),
      }),
    );
    clock.tick();
    expect(await run(b, key)).toMatchObject({ held: 1 });
    expect(b.store.connections.get(ID)?.host).toBe('db2.example.com');
  });

  // Review of #515, item 3: a replacement counts only if it would be stored here.
  it('holds a host change whose new password this computer would not store (ask, or a weak keyring)', async () => {
    for (const setup of ['ask', 'weak'] as const) {
      const { a, b } = pair();
      storePassword(a, 'one');
      await run(a, key);
      clock.tick();
      await run(b, key);
      storePassword(b, 'one');
      if (setup === 'ask') {
        b.store.connections.save({ ...b.store.connections.get(ID)!, secretPolicy: { dbPassword: 'ask' } });
      }
      clock.tick();
      await run(b, key, setup === 'weak');
      clock.tick();
      a.store.connections.save({ ...a.store.connections.get(ID)!, host: 'db2.example.com' });
      storePassword(a, 'two');
      await run(a, key);
      clock.tick();
      const report = await run(b, key, setup === 'weak');
      expect(report, setup).toMatchObject({ held: 1, imported: 0 });
      expect(b.store.connections.get(ID)?.host, setup).toBe('db.example.com');
    }
  });

  it('holds the version, and leaves the endpoint where it was, when storing the new password fails', async () => {
    const { a, b } = pair();
    storePassword(a, 'one');
    await run(a, key);
    clock.tick();
    await run(b, key);
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, host: 'db2.example.com' });
    storePassword(a, 'two');
    await run(a, key);
    clock.tick();
    const failing = brokerOf(b);
    failing.encrypt = () => Promise.reject(Object.assign(new Error('keyring locked'), { code: 'IO_ERROR' }));
    const secrets = await loadSyncSecrets({
      store: b.store,
      broker: failing,
      key,
      logger: b.deps.logger,
    });
    Object.assign(b.deps, {
      secretsMac: secrets.secretsMac,
      sealSecrets: secrets.sealSecrets,
      importSecrets: secrets.importSecrets,
      guard: createSyncGuard({ store: b.store, replaces: secrets.replaces, needsPassword: () => false }),
    });
    expect(await b.run()).toMatchObject({ held: 1, imported: 0 });
    expect(b.store.connections.get(ID)?.host).toBe('db.example.com');
    expect(stored(b)).toBe('one');
  });
});
