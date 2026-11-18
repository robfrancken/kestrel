import {
  ConnectionConfigSchema,
  SshHopSchema,
  SslConfigSchema,
  TunnelConfigSchema,
  type ConnectionConfig,
  type SshHop,
} from '@suite/contracts';
import { z } from 'zod';

import { endpointChanged } from '#core/runtime/endpoint';
import { endpointOf } from '../guards';
import { SyncHold, type AdapterContext, type EntityAdapter } from './types';

// Connections (WP 5.20 plan §3.1): everything but what belongs to this computer. Kept here: the SQLite file and
// socket, TLS files, each hop's key file, options of kind `file`, the kubeconfig, the pre-connect command, the secret
// policy and the timestamps. Secrets travel separately, sealed (PR 5).

const [awsSsm, kubernetes] = TunnelConfigSchema.options;
const PortableTunnelSchema = z.discriminatedUnion('kind', [awsSsm, kubernetes.omit({ kubeconfig: true })]);
const PortableHopSchema = SshHopSchema.omit({ keyFile: true });

export const PortableConnectionSchema = ConnectionConfigSchema.omit({
  id: true,
  storedSecrets: true,
  createdAt: true,
  updatedAt: true,
  lastUsedAt: true,
  preConnect: true,
  secretPolicy: true,
  file: true,
  socketPath: true,
  ssl: true,
  ssh: true,
  tunnel: true,
}).extend({
  ssl: SslConfigSchema.pick({ mode: true }),
  ssh: z.object({ hops: z.array(PortableHopSchema).min(1).max(5) }).nullable(),
  tunnel: PortableTunnelSchema.nullable().optional(),
});
export type PortableConnection = z.output<typeof PortableConnectionSchema>;

type Stored = Omit<ConnectionConfig, 'storedSecrets'>;

/** At most this many `options` in a folder's version (review of #508): the review list stays readable. */
export const PORTABLE_OPTIONS_MAX = 64;

const withoutKeys = (options: Record<string, string>, keys: ReadonlySet<string>): Record<string, string> =>
  Object.fromEntries(Object.entries(options).filter(([key]) => !keys.has(key)));
const onlyKeys = (options: Record<string, string>, keys: ReadonlySet<string>): Record<string, string> =>
  Object.fromEntries(Object.entries(options).filter(([key]) => keys.has(key)));

/** A hop's identity: its key file belongs to the hop with the same alias, host, port and user, never to an index. */
const hopId = (hop: Pick<SshHop, 'alias' | 'host' | 'port' | 'user'>): string =>
  JSON.stringify([hop.alias, hop.host, hop.port, hop.user]);

/**
 * The portable data of a stored connection. The schema's objects strip what they don't name, so the TLS files, each
 * hop's key file, the kubeconfig and the omitted fields go; file options go by name.
 */
export function portableConnection(
  config: ConnectionConfig,
  ctx: Pick<AdapterContext, 'fileOptions'>,
): PortableConnection {
  return PortableConnectionSchema.parse({
    ...config,
    options: withoutKeys(config.options, ctx.fileOptions(config.engine)),
  });
}

/** The folder's version, with this computer's per-machine fields from `local` (null: a new connection here). */
export function mergeConnection(
  ctx: Pick<AdapterContext, 'fileOptions' | 'now'>,
  id: string,
  local: ConnectionConfig | null,
  incoming: PortableConnection,
): Stored {
  const fileKeys = ctx.fileOptions(incoming.engine);
  const localHops = new Map((local?.ssh?.hops ?? []).map((hop) => [hopId(hop), hop.keyFile]));
  const now = ctx.now();
  const { tunnel, ...rest } = incoming;
  return {
    ...rest,
    id,
    options: { ...withoutKeys(incoming.options, fileKeys), ...onlyKeys(local?.options ?? {}, fileKeys) },
    file: local?.file ?? null,
    socketPath: local?.socketPath ?? null,
    ssl: {
      mode: incoming.ssl.mode,
      caFile: local?.ssl.caFile ?? null,
      certFile: local?.ssl.certFile ?? null,
      keyFile: local?.ssl.keyFile ?? null,
    },
    ssh: incoming.ssh
      ? { hops: incoming.ssh.hops.map((hop) => ({ ...hop, keyFile: localHops.get(hopId(hop)) ?? null })) }
      : null,
    ...(tunnel === undefined
      ? {}
      : {
          tunnel:
            tunnel?.kind === 'kubernetes'
              ? {
                  ...tunnel,
                  kubeconfig: local?.tunnel?.kind === 'kubernetes' ? local.tunnel.kubeconfig : null,
                }
              : tunnel,
        }),
    preConnect: local?.preConnect ?? null,
    secretPolicy: local?.secretPolicy ?? {},
    createdAt: local?.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: local?.lastUsedAt ?? null,
  };
}

export const connectionsAdapter: EntityAdapter<PortableConnection> = {
  kind: 'connection',
  list: (ctx) =>
    new Map(ctx.store.connections.list().map((config) => [config.id, portableConnection(config, ctx)])),
  parse(_id, data) {
    const parsed = PortableConnectionSchema.parse(data);
    if (Object.keys(parsed.options).length > PORTABLE_OPTIONS_MAX)
      throw new Error(`At most ${PORTABLE_OPTIONS_MAX} options`);
    return parsed;
  },
  async apply(ctx, id, incoming, secrets) {
    const existing = ctx.store.connections.get(id);
    const merged = mergeConnection(ctx, id, existing, incoming);
    ctx.validateConnection(merged);
    ctx.store.connections.save(merged);
    // Only what opens under this version's endpoint is stored; a missing key or block deletes nothing (change 2).
    try {
      await ctx.importSecrets?.(id, incoming, secrets);
    } catch {
      // The guard let a moved endpoint through on these replacements: without them stored, the connection goes back
      // to where it was, and the version waits for the user (review of #515, item 3).
      if (existing && endpointOf(portableConnection(existing, ctx)) !== endpointOf(incoming)) {
        const restored: Partial<ConnectionConfig> = { ...existing };
        delete restored.storedSecrets;
        ctx.store.connections.save(restored as Stored);
        throw new SyncHold(['endpointWithSecret']);
      }
    }
    if (existing && endpointChanged(existing, merged)) ctx.onEndpointChanged?.(id);
  },
  remove: (ctx, id) => ctx.store.connections.delete(id),
  name: (_id, data) => data.name,
  // A block is bound to the endpoint fingerprint (every non-file option included): only an unchanged one keeps it.
  keepsSecrets: (local, sealedFor) => endpointOf(local) === endpointOf(sealedFor),
};
