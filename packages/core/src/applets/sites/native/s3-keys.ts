import { randomInt } from 'node:crypto';

import { suiteError } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import type { AppStore, LocalS3KeysRow, StoredSecret } from '#core/store/types';

// The S3 service's key pair (B8, 2.78.0; WP 13.25): one per computer, so a page that rebinds its DNS to 127.0.0.1 can't
// sign a request with a pair everyone knows (the maintainer's call on #884). It is made from the CSPRNG the first time
// an S3 instance is set up, a native start or a generated Compose service, and kept with its secret key as main's
// ciphertext; the native instance and every generated service use the same pair. The access key id is no secret: the
// .env lines show it. The secret key goes only into RustFS's environment and, through sites.services.copyEnv, onto
// main's clipboard: never into a result, an event, a log or an error.

const ACCESS_KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** Letters and digits only, so a `.env` line needs no quotes. */
const SECRET_KEY_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export const ACCESS_KEY_LENGTH = 20;
export const SECRET_KEY_LENGTH = 40;

export interface LocalS3Keys {
  accessKeyId: string;
  secretAccessKey: string;
}

export interface LocalS3KeyDeps {
  store: Pick<AppStore, 'localS3Keys'>;
  encrypt(plaintext: string): Promise<StoredSecret>;
  decrypt(stored: StoredSecret): Promise<string>;
  /** A uniform integer below `max`: node:crypto's randomInt, or a fake. */
  random?: (max: number) => number;
}

export interface LocalS3KeyStore {
  /** The access key id, or null before the first set-up. */
  accessKeyId(): string | null;
  /** The pair, made the first time it is asked for. */
  ensure(): Promise<LocalS3Keys>;
  /** The secret key, or null before the first set-up. */
  secretKey(): Promise<string | null>;
}

export function localS3Keys(deps: LocalS3KeyDeps): LocalS3KeyStore {
  const random = deps.random ?? ((max: number) => randomInt(max));
  const text = (alphabet: string, length: number): string =>
    Array.from({ length }, () => alphabet[random(alphabet.length)]).join('');

  async function secretOf(row: LocalS3KeysRow): Promise<string> {
    try {
      return await deps.decrypt(row.secret);
    } catch {
      throw suiteError(
        'SECRET_UNAVAILABLE',
        'The S3 service’s secret key couldn’t be read from the keychain.',
      );
    }
  }

  return {
    accessKeyId: () => deps.store.localS3Keys.get()?.accessKeyId ?? null,
    async ensure() {
      let row = deps.store.localS3Keys.get();
      // Two set-ups at once may both make one: the store keeps the first, and both use it.
      row ??= deps.store.localS3Keys.create({
        accessKeyId: text(ACCESS_KEY_ALPHABET, ACCESS_KEY_LENGTH),
        secret: await deps.encrypt(text(SECRET_KEY_ALPHABET, SECRET_KEY_LENGTH)),
      });
      return { accessKeyId: row.accessKeyId, secretAccessKey: await secretOf(row) };
    },
    async secretKey() {
      const row = deps.store.localS3Keys.get();
      return row === null ? null : secretOf(row);
    },
  };
}

const cores = new WeakMap<CoreServices, LocalS3KeyStore>();

/** The core's key pair store, sealed and opened through main as other secrets are. */
export function localS3KeysOf(core: CoreServices): LocalS3KeyStore {
  const existing = cores.get(core);
  if (existing) return existing;
  const keys = localS3Keys({
    store: core.store,
    encrypt: (plaintext) => core.secrets.encrypt(plaintext),
    decrypt: async ({ ciphertext }) => (await core.main.main.secrets.decrypt({ ciphertext })).plaintext,
  });
  cores.set(core, keys);
  return keys;
}
