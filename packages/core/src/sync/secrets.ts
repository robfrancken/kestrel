import { SecretKeySchema, type SecretKey, type SyncEntityKind } from '@suite/contracts';

import type { Logger } from '../services';
import type { AppStore } from '../store/types';
import { open, seal, secretAad, secretsMac, type SyncKey } from './crypto';
import type { EngineDeps } from './engine';
import { PortableConnectionSchema, type PortableConnection } from './entities/connections';
import type { SealedSecrets } from './entities/types';
import type { SyncEnvelope } from './format';
import { endpointOf, type GuardDeps } from './guards';

// A connection's secrets in the sync folder (WP 5.20 plan §3.3; briefs/sync-plan.md changes 1 and 2), with PR 2's
// crypto: each stored `store` secret sealed with the passphrase's key, bound to the connection, the secret's key and
// the endpoint fingerprint (guards.ts endpointOf). Loaded once per run, since main decrypts what the keyring holds:
// the engine's hooks then answer from that snapshot.
// - The entity hash takes a keyed MAC of the secrets (never a plain hash), so a changed password alone syncs. Both
//   sides count only the keys this computer stores or would store, so a value it can't keep (policy `ask`, a weak
//   keyring) never reads as a change, and its own side never depends on the folder's.
// - The guard's `replaces` counts a sealed value as a replacement only if it opens under the new endpoint, isn't the
//   value stored here already, and would be stored here (review of #515, items 2 and 3).
// - An export reuses the folder's ciphertext of each value that still opens to the same text, so an unchanged file is
//   written byte for byte; a value only another computer stores is carried over while it still opens.
// - An import stores what opens, under policy `store` on a keyring that isn't weak. Sync never deletes a stored secret:
//   a block lacking a key, or no block, leaves this computer's as it is (change 2).
// - Without the key, the engine carries the folder's block over unchanged while the endpoint stays the same.

export interface SyncSecretsDeps {
  store: Pick<AppStore, 'connections' | 'secrets'>;
  /** The secret broker's non-prompting read, its encrypt, and the keyring's status. */
  broker: {
    peekStored(connectionId: string, key: SecretKey): Promise<string | null>;
    encrypt(plaintext: string): Promise<{ ciphertext: string; backend: string }>;
    status(): Promise<{ available: boolean; backend: string; weak: boolean }>;
  };
  /** The passphrase's key; null when secrets are excluded or no passphrase is known here. */
  key: SyncKey | null;
  logger: Pick<Logger, 'warn'>;
}

export interface SyncSecrets {
  secretsMac: NonNullable<EngineDeps['secretsMac']>;
  sealSecrets: NonNullable<EngineDeps['sealSecrets']>;
  importSecrets: NonNullable<EngineDeps['importSecrets']>;
  /** Whether `sealed` replaces `id`'s `key` under `endpoint` (the guard's `endpointWithSecret`). */
  replaces: GuardDeps['replaces'];
}

const isSecretKey = (key: string): key is SecretKey => SecretKeySchema.safeParse(key).success;

export async function loadSyncSecrets(deps: SyncSecretsDeps): Promise<SyncSecrets> {
  const { store, broker, key } = deps;
  /** Each connection's stored `store` secrets, as plaintext, in this core's memory for the run. */
  const plain = new Map<string, Map<string, string>>();
  const status = await broker.status().catch(() => ({ available: false, backend: 'none', weak: true }));
  const storesHere = status.available && !status.weak;
  if (key !== null)
    for (const config of store.connections.list()) {
      const values = new Map<string, string>();
      for (const secret of store.secrets.keys(config.id)) {
        const value = await broker.peekStored(config.id, secret);
        if (value !== null) values.set(secret, value);
      }
      plain.set(config.id, values);
    }

  const opened = (id: string, secret: string, sealed: string, endpoint: string): string | null =>
    key === null ? null : open(key, sealed, secretAad(id, secret, endpoint));

  /** The values of a block that open under `endpoint`, by key. */
  const openBlock = (
    id: string,
    block: SealedSecrets | null | undefined,
    endpoint: string,
  ): Map<string, string> => {
    const values = new Map<string, string>();
    for (const [secret, sealed] of Object.entries(block ?? {})) {
      const value = opened(id, secret, sealed, endpoint);
      if (value !== null && isSecretKey(secret)) values.set(secret, value);
    }
    return values;
  };

  const portableOf = (data: unknown): PortableConnection | null => {
    const parsed = PortableConnectionSchema.safeParse(data);
    return parsed.success ? parsed.data : null;
  };

  /** Whether this computer would store `secret` for `id`: policy `store` (the default) on a keyring that isn't weak. */
  const wouldStore = (id: string, secret: string): boolean =>
    storesHere &&
    isSecretKey(secret) &&
    (store.connections.get(id)?.secretPolicy[secret] ?? 'store') === 'store';

  /** What this computer would seal for `id` under `endpoint`: its own values, then the folder's it carries over. */
  const carriedValues = (id: string, endpoint: string, folder: SealedSecrets | null | undefined) => {
    const values = new Map(plain.get(id) ?? []);
    for (const [secret, value] of openBlock(id, folder, endpoint))
      if (!values.has(secret)) values.set(secret, value);
    return values;
  };

  return {
    secretsMac(kind: SyncEntityKind, id: string, envelope: SyncEnvelope | null) {
      if (kind !== 'connection' || key === null) return null;
      if (envelope === null) return secretsMac(key, [...(plain.get(id) ?? [])]);
      const portable = portableOf(envelope.data);
      if (portable === null) return null;
      // Only the keys this computer stores or would store: what it can't keep never reads as a change on either side.
      const tracked = [...openBlock(id, envelope.secrets, endpointOf(portable))].filter(
        ([secret]) => plain.get(id)?.has(secret) === true || wouldStore(id, secret),
      );
      return secretsMac(key, tracked);
    },

    sealSecrets(kind, id, local, carried) {
      if (kind !== 'connection' || key === null) return carried;
      const endpoint = endpointOf(local as PortableConnection);
      const block: SealedSecrets = {};
      for (const [secret, value] of carriedValues(id, endpoint, carried)) {
        const previous = carried?.[secret];
        // The folder's ciphertext when it still opens to this value: the file doesn't change for nothing.
        block[secret] =
          previous !== undefined && opened(id, secret, previous, endpoint) === value
            ? previous
            : seal(key, value, secretAad(id, secret, endpoint));
      }
      return Object.keys(block).length === 0 ? null : block;
    },

    async importSecrets(id, incoming, block) {
      if (key === null || block === null || !storesHere) return;
      const config = store.connections.get(id);
      if (!config) return;
      const values = plain.get(id) ?? new Map<string, string>();
      plain.set(id, values);
      let failed = false;
      for (const [secret, value] of openBlock(id, block, endpointOf(incoming))) {
        if (!isSecretKey(secret) || (config.secretPolicy[secret] ?? 'store') !== 'store') continue;
        if (values.get(secret) === value) continue;
        try {
          const { ciphertext, backend } = await broker.encrypt(value);
          store.secrets.set(id, secret, { ciphertext, backend });
          values.set(secret, value);
        } catch (cause) {
          failed = true;
          deps.logger.warn('A synced secret could not be stored', {
            connectionId: id,
            secret,
            code:
              typeof cause === 'object' && cause !== null && 'code' in cause ? String(cause.code) : 'unknown',
          });
        }
      }
      // The adapter decides: an endpoint that moved on the strength of these secrets moves back (review of #515).
      if (failed) throw new Error('A synced secret could not be stored');
    },

    // A replacement this computer would store, and not the value it holds already (review of #515, items 2 and 3).
    replaces(id, secret, sealed, endpoint) {
      const value = opened(id, secret, sealed, endpoint);
      return value !== null && wouldStore(id, secret) && plain.get(id)?.get(secret) !== value;
    },
  };
}
