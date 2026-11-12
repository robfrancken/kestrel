import { describe, expect, it } from 'vitest';

import {
  cloudConflict,
  ConnectionConfigSchema,
  ConnectionDraftSchema,
  CORE_METHODS,
  isSameMachine,
  serverHops,
  sshRouteConflict,
  ServerDraftSchema,
  ServerSchema,
  ServerInUseDataSchema,
  ServerSecretKeySchema,
  type ConnectionDraft,
  type ServerDraft,
} from '../index';

// Suite integration design §3.5: shared Servers.
const hop = { alias: null, host: 'bastion.example.com', port: 22, user: 'ops', auth: 'agent', keyFile: null };
const draft: ServerDraft = {
  name: 'shop-prod',
  host: 'web1.example.com',
  port: 22,
  user: 'deploy',
  auth: 'key',
  keyPath: '~/.ssh/id_ed25519',
  jumpHosts: [hop as ServerDraft['jumpHosts'][number]],
  environment: 'production',
  color: '#dc2626',
  secretPolicy: 'store',
};

describe('ServerDraftSchema', () => {
  it('accepts a valid draft, and a Server with an id', () => {
    expect(ServerDraftSchema.parse(draft)).toEqual(draft);
    expect(ServerSchema.parse({ ...draft, id: 's1' })).toEqual({ ...draft, id: 's1' });
    expect(ServerDraftSchema.safeParse({ ...draft, color: null, jumpHosts: [] }).success).toBe(true);
  });

  it('bounds the port', () => {
    expect(ServerDraftSchema.safeParse({ ...draft, port: 0 }).success).toBe(false);
    expect(ServerDraftSchema.safeParse({ ...draft, port: 65535 }).success).toBe(true);
    expect(ServerDraftSchema.safeParse({ ...draft, port: 65536 }).success).toBe(false);
  });

  it('allows at most four jump hosts', () => {
    expect(ServerDraftSchema.safeParse({ ...draft, jumpHosts: Array(4).fill(hop) }).success).toBe(true);
    expect(ServerDraftSchema.safeParse({ ...draft, jumpHosts: Array(5).fill(hop) }).success).toBe(false);
  });

  it('rejects a malformed colour', () => {
    expect(ServerDraftSchema.safeParse({ ...draft, color: 'red' }).success).toBe(false);
    expect(ServerDraftSchema.safeParse({ ...draft, color: '#abc' }).success).toBe(false);
  });
});

describe('ServerSecretKeySchema', () => {
  it('carries a hop index on hop secrets', () => {
    for (const key of ['password', 'passphrase', 'hopPassword:2', 'hopPassphrase:0'])
      expect(ServerSecretKeySchema.safeParse(key).success, key).toBe(true);
    for (const key of ['hopPassword:x', 'hopPassword:', 'dbPassword'])
      expect(ServerSecretKeySchema.safeParse(key).success, key).toBe(false);
  });
});

// Deploy Phase 3 plan §3.6: a deploy user's Server record and the provisioning login's reach the same machine.
describe('isSameMachine', () => {
  it('matches the same host, port and jump hosts, whatever the user', () => {
    const root: ServerDraft = { ...draft, user: 'root', name: 'shop-prod (root)', auth: 'agent' };
    expect(isSameMachine(draft, root)).toBe(true);
    expect(isSameMachine(draft, { ...draft, host: 'WEB1.example.com' })).toBe(true);
    expect(
      isSameMachine(draft, { ...draft, jumpHosts: [{ ...hop, auth: 'key', keyFile: '~/.ssh/ops' }] }),
    ).toBe(true);
  });

  it('tells apart another port, host or route', () => {
    for (const other of [
      { ...draft, port: 2222 },
      { ...draft, host: 'web2.example.com' },
      { ...draft, jumpHosts: [] },
      { ...draft, jumpHosts: [{ ...hop, host: 'bastion-2.example.com' }] },
      { ...draft, jumpHosts: [{ ...hop, user: 'admin' }] },
      { ...draft, jumpHosts: [{ ...hop, port: 2200 }] },
      { ...draft, jumpHosts: [hop, hop] },
    ] as ServerDraft[])
      expect(isSameMachine(draft, other), JSON.stringify(other.jumpHosts)).toBe(false);
  });
});

// 2.55.0: a connection can tunnel through a saved Server's SSH route (`sshServerId`), with the Server's own secrets.
describe('a connection through a saved Server', () => {
  const connection: ConnectionDraft = {
    name: 'Shop',
    engine: 'postgres',
    groupId: null,
    color: null,
    environment: 'production',
    safeMode: 'default',
    host: 'localhost',
    port: 5432,
    socketPath: null,
    database: 'shop',
    user: 'shop',
    file: null,
    ssl: { mode: 'prefer', caFile: null, certFile: null, keyFile: null },
    ssh: null,
    options: {},
    secretPolicy: {},
  };
  const stored = {
    ...connection,
    id: 'c1',
    order: 0,
    storedSecrets: [],
    createdAt: '2026-11-13T00:00:00.000Z',
    updatedAt: '2026-11-13T00:00:00.000Z',
    lastUsedAt: null,
  };

  it('names the Server by id, or none (missing on rows saved before 2.55.0)', () => {
    for (const sshServerId of ['s1', null, undefined]) {
      expect(ConnectionDraftSchema.safeParse({ ...connection, sshServerId }).success).toBe(true);
      expect(ConnectionConfigSchema.safeParse({ ...stored, sshServerId }).success).toBe(true);
    }
    expect(ConnectionDraftSchema.parse({ ...connection, sshServerId: 's1' }).sshServerId).toBe('s1');
    expect(ConnectionDraftSchema.safeParse({ ...connection, sshServerId: '' }).success).toBe(false);
  });

  it('is never set from a URL', () => {
    const parsed = CORE_METHODS['connections.parseUrl'].result.parse({
      draft: { host: 'db', sshServerId: 's1' },
      warnings: [],
    });
    expect(parsed.draft).not.toHaveProperty('sshServerId');
  });

  it('uses its own hops or a Server, never both', () => {
    expect(
      sshRouteConflict({ ssh: { hops: [hop as ServerDraft['jumpHosts'][number]] }, sshServerId: 's1' }),
    ).toEqual(expect.any(String));
    expect(sshRouteConflict({ ssh: null, sshServerId: 's1' })).toBeNull();
    expect(
      sshRouteConflict({ ssh: { hops: [hop as ServerDraft['jumpHosts'][number]] }, sshServerId: null }),
    ).toBeNull();
    expect(sshRouteConflict({ ssh: null })).toBeNull();
  });

  it('never goes through a Server and a cloud tunnel together', () => {
    const tunnel = {
      kind: 'awsSsm',
      target: 'i-0123',
      remoteHost: 'db.internal',
      remotePort: 5432,
      accessKeyId: null,
      profile: null,
      region: null,
    } as const;
    expect(cloudConflict({ ...connection, sshServerId: 's1', tunnel })).toMatchObject({
      reason: 'tunnelConflict',
      field: 'tunnel',
    });
    expect(cloudConflict({ ...connection, sshServerId: null, tunnel })).toBeNull();
  });

  it("reaches the Server through its jump hosts, the Server's own login last", () => {
    expect(serverHops(draft)).toEqual([
      hop,
      {
        alias: null,
        host: 'web1.example.com',
        port: 22,
        user: 'deploy',
        auth: 'key',
        keyFile: '~/.ssh/id_ed25519',
      },
    ]);
    // An empty user lets ~/.ssh/config or the OS user fill it in.
    expect(serverHops({ ...draft, user: '', jumpHosts: [] })).toEqual([
      {
        alias: null,
        host: 'web1.example.com',
        port: 22,
        user: null,
        auth: 'key',
        keyFile: '~/.ssh/id_ed25519',
      },
    ]);
  });
});

// 2.56.0: servers.remove refuses a Server a connection tunnels through, naming the connection.
describe('what keeps a Server from being removed', () => {
  it('is a Project link or a connection through the Server', () => {
    const uses = [
      { kind: 'projectLink', projectId: 'p1', projectName: 'shop', environmentKey: 'production' },
      { kind: 'connection', connectionId: 'c1', connectionName: 'Shop' },
    ];
    expect(ServerInUseDataSchema.parse({ uses })).toEqual({ uses });
    expect(
      ServerInUseDataSchema.safeParse({ uses: [{ kind: 'connection', connectionId: 'c1' }] }).success,
    ).toBe(false);
    expect(ServerInUseDataSchema.safeParse({ uses: [{ kind: 'site', siteId: 's1' }] }).success).toBe(false);
  });
});
