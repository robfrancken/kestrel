import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import {
  defaultSettings,
  DEFAULT_SAFETY_LADDER,
  EnvironmentTagSchema,
  RISK_CLASSES,
  type ConnectionConfig,
  type SyncHoldReason,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { GuardInput } from '#core/sync/engine';
import {
  mergeConnection,
  portableConnection,
  type PortableConnection,
} from '#core/sync/entities/connections';
import { createSyncGuard, endpointOf } from '#core/sync/guards';
import { clock, connection, id, machine, sharedFolder } from './harness';

// WP 5.20 plan §3.4 (briefs/sync-plan.md changes 3, 4 and 7; review of #492's follow-ups): a version from the folder
// waits for the user here when it would run code, send a credential to a new endpoint, lower protection, or delete
// most of a kind.

const FILE_OPTIONS = { fileOptions: () => new Set(['sslrootcert']) };
const ID = id(1);

/** A guard over a store holding `local` (with `secrets` stored), and whether a sealed value replaces one here. */
function guardFor(
  local: Omit<ConnectionConfig, 'storedSecrets'> | null,
  opts: {
    stored?: string[];
    replaces?: (key: string, sealed: string, endpoint: string) => boolean;
    needsPassword?: boolean;
  } = {},
) {
  const { store } = machine('g', sharedFolder());
  if (local) {
    store.connections.save(local);
    for (const key of opts.stored ?? [])
      store.secrets.set(local.id, key as never, { ciphertext: `enc:${key}`, backend: 'keychain' });
  }
  const guard = createSyncGuard({
    store,
    replaces: (_id, key, sealed, endpoint) => opts.replaces?.(key, sealed, endpoint) ?? false,
    needsPassword: () => opts.needsPassword ?? false,
  });
  return { guard, store };
}

const portable = (config: Omit<ConnectionConfig, 'storedSecrets'>): PortableConnection =>
  portableConnection({ ...config, storedSecrets: [] }, FILE_OPTIONS);

const input = (patch: Partial<GuardInput>): GuardInput => ({
  kind: 'connection',
  id: ID,
  local: null,
  incoming: null,
  secrets: null,
  deletions: { count: 0, of: 1 },
  ...patch,
});

/** The reasons for `local` → `incoming`, both whole connections. */
function reasons(
  local: Omit<ConnectionConfig, 'storedSecrets'>,
  incoming: Omit<ConnectionConfig, 'storedSecrets'>,
  opts: Parameters<typeof guardFor>[1] & { secrets?: Record<string, string> } = {},
): SyncHoldReason[] {
  const { guard } = guardFor(local, opts);
  return guard(
    input({ local: portable(local), incoming: portable(incoming), secrets: opts.secrets ?? null }),
  );
}

const base = connection(ID);

describe('endpointOf', () => {
  it('changes with each endpoint field and every non-file option, not with a name, a tag or a file option', () => {
    const before = endpointOf(portable(base));
    for (const patch of [
      { host: 'db2.example.com' },
      { port: 5433 },
      { user: 'admin' },
      { engine: 'mysql' },
      { ssl: { ...base.ssl, mode: 'require' as const } },
      { options: { application_name: 'x' } },
      {
        ssh: {
          hops: [{ alias: null, host: 'b', port: 22, user: 'u', auth: 'agent' as const, keyFile: null }],
        },
      },
      { auth: { kind: 'awsRdsIam' as const, accessKeyId: null, profile: null, region: 'eu-west-1' } },
      { sshServerId: 's1' },
    ])
      expect(endpointOf(portable({ ...base, ...patch })), JSON.stringify(patch)).not.toBe(before);
    for (const patch of [
      { name: 'renamed' },
      { environment: 'production' as const },
      { options: { sslrootcert: '/etc/ca.pem' } },
      { database: 'other' },
      // 2.55.0: a row without a Server keeps the fingerprint its sealed secrets were bound to.
      { sshServerId: null },
    ])
      expect(endpointOf(portable({ ...base, ...patch })), JSON.stringify(patch)).toBe(before);
  });

  it('carries the Server a connection tunnels through to the folder (2.55.0)', () => {
    expect(portable({ ...base, sshServerId: 's1' }).sshServerId).toBe('s1');
  });
});

describe('endpointWithSecret', () => {
  const moved = { ...base, host: 'db2.example.com' };
  const hop = (patch: Partial<NonNullable<ConnectionConfig['ssh']>['hops'][number]> = {}) => ({
    alias: null,
    host: 'bastion',
    port: 22,
    user: 'u',
    auth: 'password' as const,
    keyFile: null,
    ...patch,
  });

  it('holds an endpoint change when this computer would send each kind of credential', () => {
    expect(reasons(base, moved, { stored: ['dbPassword'] })).toContain('endpointWithSecret');
    for (const output of ['password', 'credentials'] as const)
      expect(
        reasons(
          {
            ...base,
            preConnect: { command: '/bin/vault', args: [], cwd: null, env: {}, output, timeoutSeconds: 10 },
          },
          moved,
        ),
        output,
      ).toContain('endpointWithSecret');
    for (const h of [hop({ keyFile: '/home/me/.ssh/id' }), hop({ auth: 'agent' }), hop({ auth: 'key' })])
      expect(
        reasons({ ...base, ssh: { hops: [h] } }, { ...moved, ssh: { hops: [h] } }),
        JSON.stringify(h),
      ).toContain('endpointWithSecret');
  });

  it('lets an endpoint change through with no credential, or with a command that outputs nothing', () => {
    expect(reasons(base, moved)).not.toContain('endpointWithSecret');
    expect(
      reasons(
        {
          ...base,
          preConnect: {
            command: '/bin/true',
            args: [],
            cwd: null,
            env: {},
            output: 'none',
            timeoutSeconds: 10,
          },
        },
        moved,
      ),
    ).not.toContain('endpointWithSecret');
  });

  it('lets it through when every stored secret has a replacement that opens under the new endpoint', () => {
    const newEndpoint = endpointOf(portable(moved));
    const replaces = (_key: string, sealed: string, endpoint: string) =>
      sealed.startsWith('ok') && endpoint === newEndpoint;
    expect(
      reasons(base, moved, { stored: ['dbPassword'], secrets: { dbPassword: 'ok1' }, replaces }),
    ).not.toContain('endpointWithSecret');
    expect(
      reasons(base, moved, { stored: ['dbPassword'], secrets: { dbPassword: 'bad' }, replaces }),
    ).toContain('endpointWithSecret');
    expect(
      reasons(base, moved, {
        stored: ['dbPassword', 'cloudSecret'],
        secrets: { dbPassword: 'ok1' },
        replaces,
      }),
    ).toContain('endpointWithSecret');
  });

  it('a fresh dbPassword alone does not release a kept sshPassword:0 to a new hop 0', () => {
    const withHop = { ...moved, ssh: { hops: [hop({ host: 'new-bastion' })] } };
    const replaces = () => true;
    expect(
      reasons(base, withHop, {
        stored: ['dbPassword', 'sshPassword:0'],
        secrets: { dbPassword: 'ok' },
        replaces,
      }),
    ).toContain('endpointWithSecret');
  });

  // Review of #515, L4 (coordinator): the password the user would type for the new host is a credential too.
  it('holds any endpoint change on a connection whose engine needs a password, ask policy included', () => {
    expect(reasons(base, moved, { needsPassword: true })).toContain('endpointWithSecret');
    expect(
      reasons(base, moved, { needsPassword: true, secrets: { dbPassword: 'fresh' }, replaces: () => true }),
    ).not.toContain('endpointWithSecret');
    expect(reasons(base, { ...base, name: 'renamed' }, { needsPassword: true })).toEqual([]);
  });

  it('counts an agent or key hop the version brings, even with none here', () => {
    expect(reasons(base, { ...moved, ssh: { hops: [hop({ auth: 'agent' })] } })).toContain(
      'endpointWithSecret',
    );
  });

  it("keeps a hop's key file only for the hop with the same alias, host, port and user", () => {
    const local = {
      ...base,
      ssh: { hops: [hop({ keyFile: '/k0' }), hop({ host: 'second', keyFile: '/k1' })] },
    };
    const swapped = portable({ ...local, ssh: { hops: [hop({ host: 'second' }), hop({ host: 'third' })] } });
    const merged = mergeConnection(
      { ...FILE_OPTIONS, now: () => clock.now.toISOString() },
      ID,
      { ...local, storedSecrets: [] },
      swapped,
    );
    expect(merged.ssh?.hops.map((h) => h.keyFile)).toEqual(['/k1', null]);
  });

  it('a new connection is never held for a secret: none is stored here', () => {
    const { guard } = guardFor(null, { needsPassword: true });
    expect(guard(input({ incoming: portable(moved) }))).not.toContain('endpointWithSecret');
  });

  // Review of #515, L5 (coordinator): a new connection whose hop offers this computer's keys is held, like runsCode.
  it('holds a new connection whose hop signs in with the agent, a key or auto', () => {
    const { guard } = guardFor(null);
    for (const auth of ['agent', 'key', 'auto'] as const)
      expect(
        guard(input({ incoming: portable({ ...base, ssh: { hops: [hop({ auth })] } }) })),
        auth,
      ).toContain('endpointWithSecret');
    expect(guard(input({ incoming: portable({ ...base, ssh: { hops: [hop()] } }) }))).toEqual([]);
  });
});

describe('runsCode', () => {
  const tunnel = {
    kind: 'kubernetes' as const,
    kubeconfig: null,
    context: 'prod',
    namespace: 'data',
    resource: { kind: 'service' as const, name: 'pg' },
    remotePort: 5432,
  };
  const auth = { kind: 'awsRdsIam' as const, accessKeyId: null, profile: null, region: 'eu-west-1' };

  it('holds startup SQL, a tunnel or sign-in added or changed; removing one is not held', () => {
    expect(reasons(base, { ...base, startupSql: 'SET x = 1' })).toContain('runsCode');
    expect(reasons({ ...base, startupSql: 'SET x = 1' }, { ...base, startupSql: 'SET x = 2' })).toContain(
      'runsCode',
    );
    expect(reasons({ ...base, startupSql: 'SET x = 1' }, { ...base, startupSql: null })).not.toContain(
      'runsCode',
    );
    expect(reasons(base, { ...base, tunnel })).toContain('runsCode');
    expect(reasons({ ...base, tunnel }, { ...base, tunnel: { ...tunnel, namespace: 'other' } })).toContain(
      'runsCode',
    );
    expect(reasons({ ...base, tunnel }, { ...base, tunnel: null })).not.toContain('runsCode');
    expect(reasons(base, { ...base, auth })).toContain('runsCode');
    expect(reasons({ ...base, auth }, { ...base, auth: null })).not.toContain('runsCode');
  });

  it('kubeconfig alone changes nothing', () => {
    expect(
      reasons({ ...base, tunnel }, { ...base, tunnel: { ...tunnel, kubeconfig: '/home/me/.kube/other' } }),
    ).toEqual([]);
  });

  it('a new connection with any of them is held', () => {
    const { guard } = guardFor(null);
    expect(guard(input({ incoming: portable({ ...base, startupSql: 'SELECT 1' }) }))).toContain('runsCode');
    expect(guard(input({ incoming: portable(base) }))).toEqual([]);
  });
});

describe('lowersProtection, connections', () => {
  const TAGS = ['local', 'development', 'testing', 'staging', 'production'] as const;
  const MODES = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'] as const;
  const TLS = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;

  it('each tag, safe-mode and TLS step down is held, and each step up is not', () => {
    for (let i = 1; i < TAGS.length; i++) {
      const high = { ...base, environment: TAGS[i]!, safeMode: 'readOnly' as const };
      const low = { ...base, environment: TAGS[i - 1]!, safeMode: 'readOnly' as const };
      expect(reasons(high, low), TAGS[i]).toContain('lowersProtection');
      expect(reasons(low, high), TAGS[i]).not.toContain('lowersProtection');
    }
    for (let i = 1; i < MODES.length; i++) {
      expect(reasons({ ...base, safeMode: MODES[i]! }, { ...base, safeMode: MODES[i - 1]! })).toContain(
        'lowersProtection',
      );
      expect(reasons({ ...base, safeMode: MODES[i - 1]! }, { ...base, safeMode: MODES[i]! })).toEqual([]);
    }
    for (let i = 1; i < TLS.length; i++) {
      const ssl = (mode: (typeof TLS)[number]) => ({ ...base.ssl, mode });
      expect(reasons({ ...base, ssl: ssl(TLS[i]!) }, { ...base, ssl: ssl(TLS[i - 1]!) })).toContain(
        'lowersProtection',
      );
      expect(reasons({ ...base, ssl: ssl(TLS[i - 1]!) }, { ...base, ssl: ssl(TLS[i]!) })).not.toContain(
        'lowersProtection',
      );
    }
  });

  it("resolves a default safe mode with this computer's settings", () => {
    // production's default level here is readOnly: an explicit `off` lowers it.
    const local = { ...base, environment: 'production' as const, safeMode: 'default' as const };
    expect(reasons(local, { ...local, safeMode: 'off' })).toContain('lowersProtection');
    expect(reasons(local, { ...local, safeMode: 'readOnly' })).toEqual([]);
  });

  it('options.strictEncryption true → false is lowersProtection', () => {
    const local = { ...base, engine: 'sqlserver', options: { strictEncryption: 'true' } };
    expect(reasons(local, { ...local, options: { strictEncryption: 'false' } })).toContain(
      'lowersProtection',
    );
    expect(reasons(local, { ...local, options: {} })).toContain('lowersProtection');
  });

  it('options.allowPublicKeyRetrieval false → true is lowersProtection', () => {
    const local = { ...base, engine: 'mysql', options: {} };
    expect(reasons(local, { ...local, options: { allowPublicKeyRetrieval: 'true' } })).toContain(
      'lowersProtection',
    );
    expect(reasons({ ...local, options: { allowPublicKeyRetrieval: 'true' } }, local)).not.toContain(
      'lowersProtection',
    );
  });
});

describe('lowersProtection, settings', () => {
  const settingGuard = (
    key: string,
    local: unknown,
    incoming: unknown,
    settings: Record<string, unknown> = {},
  ) => {
    const { guard, store } = guardFor(null);
    for (const [name, value] of Object.entries(settings)) store.settings.set(name as never, value);
    return guard({
      kind: 'setting',
      id: key,
      local,
      incoming,
      secrets: null,
      deletions: { count: incoming === null ? 1 : 0, of: 100 },
    });
  };
  const defaults = defaultSettings();

  it('every safety.ladder tag × class step down is held, and readOnlyByDefault off', () => {
    const strict = structuredClone(DEFAULT_SAFETY_LADDER) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    for (const tag of EnvironmentTagSchema.options)
      for (const risk of RISK_CLASSES) {
        const up = structuredClone(strict);
        up[tag]![risk] = 'block';
        const down = structuredClone(up);
        down[tag]![risk] = 'allow';
        expect(settingGuard('safety.ladder', up, down), `${tag} ${risk}`).toContain('lowersProtection');
        expect(settingGuard('safety.ladder', down, up), `${tag} ${risk}`).toEqual([]);
      }
    const on = structuredClone(strict);
    on['production']!['readOnlyByDefault'] = true;
    const off = structuredClone(on);
    off['production']!['readOnlyByDefault'] = false;
    expect(settingGuard('safety.ladder', on, off)).toContain('lowersProtection');
  });

  it('a deleted safety.ladder file is held when the ladder here is stricter than the default', () => {
    const stricter = structuredClone(DEFAULT_SAFETY_LADDER) as unknown as Record<
      string,
      Record<string, unknown>
    >;
    stricter['development']!['write'] = 'block';
    expect(settingGuard('safety.ladder', stricter, null)).toContain('lowersProtection');
  });

  it('safety.defaultLevels lowering a tag, and typedConfirmationForProduction off, are held', () => {
    const levels = { ...defaults['safety.defaultLevels'], production: 'readOnly' };
    expect(settingGuard('safety.defaultLevels', levels, { ...levels, production: 'confirmAll' })).toContain(
      'lowersProtection',
    );
    expect(settingGuard('safety.typedConfirmationForProduction', true, false)).toContain('lowersProtection');
    expect(settingGuard('safety.typedConfirmationForProduction', false, true)).toEqual([]);
  });

  it('raising mcp.maxRows or mcp.timeoutSeconds, and code.history.keepOutput → all, are lowersProtection', () => {
    expect(settingGuard('mcp.maxRows', 500, 1000)).toContain('lowersProtection');
    expect(settingGuard('mcp.maxRows', 1000, 500)).toEqual([]);
    expect(settingGuard('mcp.timeoutSeconds', 30, 60)).toContain('lowersProtection');
    expect(settingGuard('code.history.keepOutput', 'none', 'unprotected')).toContain('lowersProtection');
    expect(settingGuard('code.history.keepOutput', 'unprotected', 'all')).toContain('lowersProtection');
    expect(settingGuard('code.history.keepOutput', 'all', 'none')).toEqual([]);
  });

  it('updates.autoCheck and query.confirmCloseWithTransaction off, and capture.bodyKiB from 0, are held (review of #492)', () => {
    expect(settingGuard('updates.autoCheck', true, false)).toContain('lowersProtection');
    expect(settingGuard('query.confirmCloseWithTransaction', true, false)).toContain('lowersProtection');
    expect(settingGuard('capture.bodyKiB', 0, 64)).toContain('lowersProtection');
    expect(settingGuard('capture.bodyKiB', 16, 64)).toEqual([]);
    // A file going away means the default: updates.autoCheck's default is on, so deleting `false` raises it.
    expect(settingGuard('updates.autoCheck', false, null)).toEqual([]);
    expect(settingGuard('editor.fontSize', 13, 20)).toEqual([]);
  });
});

describe('bulkDelete', () => {
  it('holds a run that deletes more than half of a kind here, at any count', () => {
    const { guard } = guardFor(base);
    const deleting = (count: number, of: number) =>
      guard(input({ local: portable(base), incoming: null, deletions: { count, of } }));
    expect(deleting(5, 10)).toEqual([]);
    expect(deleting(6, 10)).toEqual(['bulkDelete']);
    expect(deleting(1, 1)).toEqual(['bulkDelete']);
    expect(deleting(1, 3)).toEqual([]);
    expect(deleting(2, 3)).toEqual(['bulkDelete']);
  });
});

describe('the engine with the guard', () => {
  const guarded = (root: ReturnType<typeof sharedFolder>, name: string) => {
    const m = machine(name, root);
    m.deps.guard = createSyncGuard({ store: m.store, replaces: () => false, needsPassword: () => false });
    return m;
  };

  it("Keep this computer's ignores that version; a later local edit is exported", async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = guarded(root, 'b');
    a.store.connections.save(connection(ID));
    await a.run();
    await b.run();
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, startupSql: 'SET role admin' });
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1 });
    const [held] = b.store.sync.items.list();
    await b.resolve([held!.id], 'local');
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 0, imported: 0, exported: 0 });
    expect(b.store.connections.get(ID)?.startupSql ?? null).toBeNull();
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(ID)!, name: 'mine' });
    expect(await b.run()).toMatchObject({ exported: 1 });
  });

  it('a held entity is not exported', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = guarded(root, 'b');
    a.store.connections.save(connection(ID, { startupSql: 'SELECT 1' }));
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1, exported: 0 });
    expect(b.store.connections.get(ID)).toBeNull();
  });

  it('a held item whose folder version returns to the base is removed', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = guarded(root, 'b');
    a.store.connections.save(connection(ID));
    await a.run();
    await b.run();
    const file = path.join(root.path, 'connections', `${ID}.json`);
    const original = readFileSync(file);
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, startupSql: 'SET role admin' });
    await a.run();
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 1 });
    // The folder's file goes back to the version both agreed on (a revert, or a cloud client restoring it).
    writeFileSync(file, original);
    clock.tick();
    expect(await b.run()).toMatchObject({ held: 0, imported: 0 });
    expect(b.store.sync.items.list()).toEqual([]);
  });

  it('Use the other version on a conflict guards the loser, and holds it instead of applying it', async () => {
    const root = sharedFolder();
    const a = machine('a', root);
    const b = guarded(root, 'b');
    a.store.connections.save(connection(ID));
    await a.run();
    await b.run();
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(ID)!, name: 'b wins' });
    clock.tick();
    a.store.connections.save({ ...a.store.connections.get(ID)!, startupSql: 'SET role admin' });
    await a.run();
    clock.tick();
    b.store.connections.save({ ...b.store.connections.get(ID)!, name: 'b wins, later' });
    await b.run();
    const conflict = b.store.sync.items.list().find((item) => item.type === 'conflict');
    expect(conflict).toBeDefined();
    await b.resolve([conflict!.id], 'remote');
    expect(b.store.connections.get(ID)?.startupSql ?? null).toBeNull();
    const [held] = b.store.sync.items.list();
    expect(held).toMatchObject({ type: 'held' });
    expect((JSON.parse(held!.data) as { reasons: string[] }).reasons).toEqual(['runsCode']);
    // Review of #515, item 1: the folder still holds b's winning version, the base; the converted hold stays.
    clock.tick();
    await b.run();
    expect(b.store.sync.items.list().map((item) => item.type)).toEqual(['held']);
    expect(b.store.connections.get(ID)?.startupSql ?? null).toBeNull();
  });
});
