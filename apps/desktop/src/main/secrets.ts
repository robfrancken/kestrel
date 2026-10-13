import { suiteError, type MainMethods } from '@suite/contracts';

// The secret service (WP 1.8 item 4, spec 01 §4.7): Electron safeStorage, which only works in the main process.
// Ciphertext crosses to the core as base64; plaintext only ever goes back to the core that asked.

/** The part of Electron's `safeStorage` this uses, typed structurally so it is unit-tested with a fake. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(plaintext: string): Buffer;
  decryptString(ciphertext: Buffer): string;
  /** Linux only. */
  getSelectedStorageBackend?(): string;
}

type Status = MainMethods['main.secrets.status']['result'];
type Params<M extends keyof MainMethods> = MainMethods[M]['params'];
type Result<M extends keyof MainMethods> = MainMethods[M]['result'];

export interface SecretService {
  status(): Status;
  encrypt(params: Params<'main.secrets.encrypt'>): Result<'main.secrets.encrypt'>;
  decrypt(params: Params<'main.secrets.decrypt'>): Result<'main.secrets.decrypt'>;
}

/** Without a keyring, Linux falls back to a hard-coded key: such secrets are only obfuscated. */
const WEAK_BACKENDS = new Set(['basic_text', 'unknown']);

function backendName(storage: SafeStorageLike, platform: NodeJS.Platform): string {
  if (platform === 'darwin') return 'keychain';
  if (platform === 'win32') return 'dpapi';
  try {
    return storage.getSelectedStorageBackend?.() ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

export function createSecretService(storage: SafeStorageLike, platform: NodeJS.Platform): SecretService {
  const available = (): boolean => {
    try {
      return storage.isEncryptionAvailable();
    } catch {
      return false;
    }
  };
  const requireAvailable = (): void => {
    if (!available())
      throw suiteError('SECRET_UNAVAILABLE', 'The system secret store is not available.', {
        retryable: true,
      });
  };

  return {
    status() {
      const backend = backendName(storage, platform);
      return { available: available(), backend, weak: WEAK_BACKENDS.has(backend) };
    },
    encrypt({ plaintext }) {
      requireAvailable();
      try {
        return { ciphertext: storage.encryptString(plaintext).toString('base64') };
      } catch {
        // Never pass the native message on: it could quote the input.
        throw suiteError('SECRET_UNAVAILABLE', 'The system secret store could not encrypt the secret.');
      }
    },
    decrypt({ ciphertext }) {
      requireAvailable();
      try {
        return { plaintext: storage.decryptString(Buffer.from(ciphertext, 'base64')) };
      } catch {
        throw suiteError(
          'SECRET_UNAVAILABLE',
          'The stored secret could not be decrypted; it may have been saved on another computer or user account.',
        );
      }
    },
  };
}
