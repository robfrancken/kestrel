import { createHash } from 'node:crypto';

import type { SyncConfigRecord } from '../store/types';
import { open, seal, secretAad, type SyncKey } from './crypto';
import { PortableConnectionSchema } from './entities/connections';
import { readTarget, writeEntity, type SyncRoot } from './folder';
import { EncryptionSchema, type SyncEncryption } from './format';
import { endpointOf } from './guards';

// The passphrase's state in sync's config (WP 5.20 plan §3.3): the manifest pin, a replace waiting to finish, and the
// re-sealing a replace does. The service (service.ts) decides when; this holds the formats and the folder pass.

/** What the manifest pin holds (plan §3.3 "Pinning"): the version last read, and the verifier's hash once it opened. */
export interface Pin {
  version: number;
  encryption: string | null;
}

export const pinOf = (config: SyncConfigRecord | null): Pin => {
  try {
    const value = JSON.parse(config?.manifestPin ?? 'null') as Partial<Pin> | null;
    return {
      version: typeof value?.version === 'number' ? value.version : 0,
      encryption: typeof value?.encryption === 'string' ? value.encryption : null,
    };
  } catch {
    return { version: 0, encryption: null };
  }
};

export const encryptionHash = (encryption: SyncEncryption): string =>
  createHash('sha256').update(`${encryption.salt}\n${encryption.verifier}`).digest('base64url');

/** A replace waiting to finish (plan §3.3): the new encryption block, and the new passphrase sealed by main. */
export interface Pending {
  encryption: SyncEncryption;
  passphraseCiphertext: string | null;
  passphraseBackend: string | null;
}
export const pendingOf = (record: SyncConfigRecord): Pending | null => {
  try {
    const value = JSON.parse(record.replacePending ?? 'null') as Partial<Pending> | null;
    const encryption = EncryptionSchema.safeParse(value?.encryption);
    return value && encryption.success
      ? {
          encryption: encryption.data,
          passphraseCiphertext: value.passphraseCiphertext ?? null,
          passphraseBackend: value.passphraseBackend ?? null,
        }
      : null;
  } catch {
    return null;
  }
};

/**
 * Re-seals every connection value in the folder that opens with `from` under `to`, whichever computer stored it;
 * values that already open with `to` (a replace resumed) or with neither stay as they are. Entity files first.
 */
export async function reseal(
  root: SyncRoot,
  versionPin: number | null,
  from: SyncKey,
  to: SyncKey,
): Promise<void> {
  const snapshot = await readTarget(root, { versionPin });
  for (const envelope of snapshot.entries.values()) {
    if (envelope.kind !== 'connection' || envelope.secrets === undefined) continue;
    const portable = PortableConnectionSchema.safeParse(envelope.data);
    if (!portable.success) continue;
    const endpoint = endpointOf(portable.data);
    let touched = false;
    const secrets = { ...envelope.secrets };
    for (const [name, sealed] of Object.entries(secrets)) {
      const aad = secretAad(envelope.id, name, endpoint);
      const plain = open(from, sealed, aad);
      if (plain === null) continue;
      secrets[name] = seal(to, plain, aad);
      touched = true;
    }
    if (touched) await writeEntity(root, { ...envelope, secrets });
  }
}
