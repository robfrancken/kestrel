import { suiteError, type ConnectionConfig, type SecretKey } from '@suite/contracts';

import type { DriverRegistry, Logger, MainClient, OriginPort, SecretBroker } from '../services';
import type { AppStore } from '../store/types';
import type { PromptManager } from './prompts';

export interface SecretBrokerDeps {
  store: AppStore;
  main: MainClient;
  prompts: PromptManager;
  logger: Logger;
  drivers: DriverRegistry;
}

/** The broker, with an optional signal on `get` so an aborted connect cancels its prompt. */
export interface RuntimeSecretBroker extends SecretBroker {
  get(connectionId: string, key: SecretKey, origin: OriginPort, signal?: AbortSignal): Promise<string | null>;
}

type StorageStatus = { available: boolean; backend: string; weak: boolean };
const UNAVAILABLE: StorageStatus = { available: false, backend: 'none', weak: true };

/** The text a secret prompt shows (spec 02 §2.12). Hop numbers count from 1 for people. */
export function secretLabel(
  config: Pick<ConnectionConfig, 'user' | 'host' | 'file'>,
  key: SecretKey,
): string {
  if (key === 'dbPassword')
    return `Password for ${config.user ?? 'user'}@${config.host ?? config.file ?? 'localhost'}`;
  const [kind, hop] = key.split(':');
  const n = Number(hop) + 1;
  return kind === 'sshPassphrase' ? `SSH passphrase for hop ${n}` : `SSH password for hop ${n}`;
}

/**
 * The secret broker (spec 01 §4.7, 02 §6.2). Decrypts stored secrets through main, and prompts the origin window
 * when the policy is `ask`, nothing is stored, or decryption fails. Plaintext lives only in the returned promise's
 * value: it is never logged, never kept here, and never put in an error.
 */
export function createSecretBroker(deps: SecretBrokerDeps): RuntimeSecretBroker {
  const { store, main, prompts, logger, drivers } = deps;

  const status = async (): Promise<StorageStatus> => {
    try {
      return await main.main.secrets.status();
    } catch (error) {
      logger.warn('Secret storage status unavailable', { code: errorCode(error) });
      return UNAVAILABLE;
    }
  };

  /** A database password is needed when there is a user and the driver has a password field. */
  const needsSecret = (config: ConnectionConfig, key: SecretKey): boolean => {
    if (key !== 'dbPassword') return true;
    if (config.user === null) return false;
    try {
      return drivers.get(config.engine).info.fields.some((field) => field.key === 'password');
    } catch {
      return true;
    }
  };

  return {
    async get(connectionId, key, origin, signal) {
      const config = store.connections.get(connectionId);
      if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
      if (!needsSecret(config, key)) return null;
      const storage = await status();
      const policy = config.secretPolicy[key] ?? (storage.weak ? 'ask' : 'store');
      if (policy === 'store') {
        const stored = store.secrets.get(connectionId, key);
        if (stored) {
          try {
            return (await main.main.secrets.decrypt({ ciphertext: stored.ciphertext })).plaintext;
          } catch (error) {
            logger.warn('Could not decrypt a stored secret; asking instead', {
              connectionId,
              secret: key,
              code: errorCode(error),
            });
          }
        }
      }
      const canRemember = storage.available && !storage.weak;
      const answer = await prompts.ask<'secret'>(
        origin,
        {
          kind: 'secret',
          connectionId,
          serverId: null,
          secret: key,
          label: secretLabel(config, key),
          canRemember,
        },
        signal,
      );
      if (answer.value === null) throw suiteError('PROMPT_CANCELLED', 'No secret was entered');
      if (answer.remember && canRemember) {
        try {
          const { ciphertext } = await main.main.secrets.encrypt({ plaintext: answer.value });
          store.secrets.set(connectionId, key, { ciphertext, backend: storage.backend });
          if (config.secretPolicy[key] === 'ask') {
            const updated: Partial<ConnectionConfig> = {
              ...config,
              secretPolicy: { ...config.secretPolicy, [key]: 'store' },
            };
            delete updated.storedSecrets;
            store.connections.save(updated as Omit<ConnectionConfig, 'storedSecrets'>);
          }
        } catch (error) {
          logger.warn('Could not remember a secret', { connectionId, secret: key, code: errorCode(error) });
        }
      }
      return answer.value;
    },

    async encrypt(plaintext) {
      const [{ ciphertext }, { backend }] = await Promise.all([
        main.main.secrets.encrypt({ plaintext }),
        main.main.secrets.status(),
      ]);
      return { ciphertext, backend };
    },

    status: () => main.main.secrets.status(),
  };
}

/** An error's code only: messages from main or a driver could echo what they were given. */
function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : 'unknown';
}
