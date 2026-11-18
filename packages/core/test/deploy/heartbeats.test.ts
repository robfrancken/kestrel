import { HEARTBEATS_MAX, type ServerDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createDeployHeartbeats } from '#core/applets/deploy/heartbeats';
import { createMemoryStore } from '#core/store/memory';

// deploy.heartbeats.* (deploy Phase 4 plan §3.5, DEPLOY-42) and, from #416's review, the digest of the URL the last
// succeeded job wrote: the core keeps it encrypted under `heartbeat-applied:<slug>`, a key no prompt or window names,
// and it counts as no heartbeat of the Server's.

const PING = 'https://ping.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';
const DIGEST = `${'a'.repeat(32)}:${'b'.repeat(64)}`;

function setup() {
  const store = createMemoryStore();
  const server = store.servers.insert({
    name: 'web-1',
    host: 'web-1.example.com',
    port: 22,
    user: 'deploy',
    auth: 'agent',
    keyPath: null,
    jumpHosts: [],
    environment: 'staging',
    color: null,
    secretPolicy: 'store',
  } satisfies ServerDraft);
  const heartbeats = createDeployHeartbeats({
    store,
    encrypt: (plaintext) => Promise.resolve({ ciphertext: `enc(${plaintext})`, backend: 'test' }),
    decrypt: ({ ciphertext }) => Promise.resolve(ciphertext.slice('enc('.length, -1)),
    open: () => Promise.reject(new Error('not used')),
  });
  return { store, serverId: server.id, heartbeats };
}

describe('the digest of the URL a job applied', () => {
  it('keeps it encrypted under its own key, reads it back, and forgets it', async () => {
    const t = setup();
    await t.heartbeats.keep(t.serverId, 'heartbeat-applied:app', DIGEST);
    expect(t.store.serverSecrets.get(t.serverId, 'heartbeat-applied:app')).toEqual({
      ciphertext: `enc(${DIGEST})`,
      backend: 'test',
    });
    expect(await t.heartbeats.secret(t.serverId, 'heartbeat-applied:app')).toBe(DIGEST);
    await t.heartbeats.keep(t.serverId, 'heartbeat-applied:app', null);
    expect(t.store.serverSecrets.get(t.serverId, 'heartbeat-applied:app')).toBeNull();
    expect(await t.heartbeats.secret(t.serverId, 'heartbeat-applied:app')).toBeNull();
  });

  it('keeps nothing under any other key: a URL’s, a login’s, or a slug the contract refuses', async () => {
    const t = setup();
    await t.heartbeats.setUrl({ serverId: t.serverId, slug: 'app', secret: PING });
    for (const key of ['heartbeat:app', 'password', 'heartbeat-applied:Bad', 'heartbeat-applied:'])
      await expect(t.heartbeats.keep(t.serverId, key, DIGEST), key).rejects.toThrow();
    expect(await t.heartbeats.secret(t.serverId, 'heartbeat:app')).toBe(PING);
    expect(t.store.serverSecrets.keys(t.serverId, '')).toEqual(['heartbeat:app']);
  });

  // 2.41.0 (the review of #416): a remove that succeeded forgets the URL too. Only forgets: keep never stores one.
  it('forgets a heartbeat’s URL, and never keeps one', async () => {
    const t = setup();
    await t.heartbeats.setUrl({ serverId: t.serverId, slug: 'app', secret: PING });
    await expect(t.heartbeats.keep(t.serverId, 'heartbeat:app', PING)).rejects.toThrow();
    expect(await t.heartbeats.secret(t.serverId, 'heartbeat:app')).toBe(PING);
    await t.heartbeats.keep(t.serverId, 'heartbeat:app', null);
    expect(await t.heartbeats.secret(t.serverId, 'heartbeat:app')).toBeNull();
    expect(t.store.serverSecrets.keys(t.serverId, '')).toEqual([]);
  });

  it('counts as no heartbeat: a Server with the most heartbeats still takes a new URL for one of them', async () => {
    const t = setup();
    for (let n = 0; n < HEARTBEATS_MAX; n++) {
      await t.heartbeats.setUrl({ serverId: t.serverId, slug: `hb${n}`, secret: PING });
      await t.heartbeats.keep(t.serverId, `heartbeat-applied:hb${n}`, DIGEST);
    }
    await expect(
      t.heartbeats.setUrl({ serverId: t.serverId, slug: 'hb0', secret: `${PING}-new` }),
    ).resolves.toBeUndefined();
    await expect(t.heartbeats.setUrl({ serverId: t.serverId, slug: 'more', secret: PING })).rejects.toThrow(
      `at most ${HEARTBEATS_MAX}`,
    );
  });
});
