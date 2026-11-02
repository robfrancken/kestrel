import {
  ServerDraftSchema,
  suiteError,
  type ConnectionConfig,
  type SecretKey,
  type SecretPolicy,
  type Server,
  type ServerSecretKey,
} from '@suite/contracts';

import type { DriverRegistry, Logger, MainClient, OriginPort, SecretBroker } from '../services';
import type { AppStore, StoredSecret } from '../store/types';
import type { PromptManager, PromptRequestOf } from './prompts';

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
  /** A Server's secret (suite integration design §3.5): the same policy, prompting with the serverId. */
  getForServer(
    serverId: string,
    key: ServerSecretKey,
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<string>;
  /**
   * A connection's stored secret, only under policy `store`, and never a prompt (WP 5.20 PR 5: what sync seals). Null
   * under `ask` (the default on a weak keyring), with nothing stored, or when main can't decrypt it.
   */
  peekStored(connectionId: string, key: SecretKey): Promise<string | null>;
}

type StorageStatus = { available: boolean; backend: string; weak: boolean };
const UNAVAILABLE: StorageStatus = { available: false, backend: 'none', weak: true };

/**
 * The text a secret prompt shows (spec 02 §2.12). Hop numbers count from 1 for people. The cloud secret is an Entra
 * client secret when the connection signs in with Entra, else an AWS secret access key (WP 5.19 plan §3.6).
 */
export function secretLabel(
  config: Pick<ConnectionConfig, 'user' | 'host' | 'file' | 'auth'>,
  key: SecretKey,
): string {
  if (key === 'dbPassword')
    return `Password for ${config.user ?? 'user'}@${config.host ?? config.file ?? 'localhost'}`;
  if (key === 'cloudSecret')
    return config.auth?.kind === 'azureEntra' ? 'Entra client secret' : 'AWS secret access key';
  const [kind, hop] = key.split(':');
  const n = Number(hop) + 1;
  return kind === 'sshPassphrase' ? `SSH passphrase for hop ${n}` : `SSH password for hop ${n}`;
}

/** The text a Server's secret prompt shows. Jump hosts count from 1 for people. */
export function serverSecretLabel(server: Pick<Server, 'user' | 'host'>, key: ServerSecretKey): string {
  if (key === 'password') return `SSH password for ${server.user}@${server.host}`;
  if (key === 'passphrase') return `SSH key passphrase for ${server.user}@${server.host}`;
  const [kind, hop] = key.split(':');
  const n = Number(hop) + 1;
  return kind === 'hopPassphrase'
    ? `SSH key passphrase for jump host ${n}`
    : `SSH password for jump host ${n}`;
}

/** One secret to find: where it is stored, how to ask for it, and how to remember an answer. */
interface SecretSource {
  /** The policy, given the storage's status. */
  policy(storage: StorageStatus): SecretPolicy;
  stored: StoredSecret | null;
  request: Omit<PromptRequestOf<'secret'>, 'canRemember'>;
  remember(value: StoredSecret): void;
  /** Ids for log lines; never the secret. */
  logFields: Record<string, unknown>;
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

  /** The stored secret under policy `store`, else (or when it can't be decrypted) a prompt to the origin window. */
  const obtain = async (source: SecretSource, origin: OriginPort, signal?: AbortSignal): Promise<string> => {
    const storage = await status();
    if (source.policy(storage) === 'store' && source.stored) {
      try {
        return (await main.main.secrets.decrypt({ ciphertext: source.stored.ciphertext })).plaintext;
      } catch (error) {
        logger.warn('Could not decrypt a stored secret; asking instead', {
          ...source.logFields,
          code: errorCode(error),
        });
      }
    }
    const canRemember = storage.available && !storage.weak;
    const answer = await prompts.ask<'secret'>(origin, { ...source.request, canRemember }, signal);
    if (answer.value === null) throw suiteError('PROMPT_CANCELLED', 'No secret was entered');
    if (answer.remember && canRemember) {
      try {
        const { ciphertext } = await main.main.secrets.encrypt({ plaintext: answer.value });
        source.remember({ ciphertext, backend: storage.backend });
      } catch (error) {
        logger.warn('Could not remember a secret', { ...source.logFields, code: errorCode(error) });
      }
    }
    return answer.value;
  };

  return {
    async get(connectionId, key, origin, signal) {
      const config = store.connections.get(connectionId);
      if (!config) throw suiteError('NOT_FOUND', `Connection ${connectionId} not found`);
      if (!needsSecret(config, key)) return null;
      return obtain(
        {
          policy: (storage) => config.secretPolicy[key] ?? (storage.weak ? 'ask' : 'store'),
          stored: store.secrets.get(connectionId, key),
          request: {
            kind: 'secret',
            connectionId,
            serverId: null,
            secret: key,
            label: secretLabel(config, key),
          },
          remember(value) {
            store.secrets.set(connectionId, key, value);
            if (config.secretPolicy[key] === 'ask') {
              const updated: Partial<ConnectionConfig> = {
                ...config,
                secretPolicy: { ...config.secretPolicy, [key]: 'store' },
              };
              delete updated.storedSecrets;
              store.connections.save(updated as Omit<ConnectionConfig, 'storedSecrets'>);
            }
          },
          logFields: { connectionId, secret: key },
        },
        origin,
        signal,
      );
    },

    async peekStored(connectionId, key) {
      const config = store.connections.get(connectionId);
      const stored = store.secrets.get(connectionId, key);
      if (!config || !stored) return null;
      const storage = await status();
      if ((config.secretPolicy[key] ?? (storage.weak ? 'ask' : 'store')) !== 'store') return null;
      try {
        return (await main.main.secrets.decrypt({ ciphertext: stored.ciphertext })).plaintext;
      } catch (error) {
        logger.warn('Could not decrypt a stored secret for sync', {
          connectionId,
          secret: key,
          code: errorCode(error),
        });
        return null;
      }
    },

    async getForServer(serverId, key, origin, signal) {
      const server = store.servers.get(serverId);
      if (!server) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
      return obtain(
        {
          policy: () => server.secretPolicy,
          stored: store.serverSecrets.get(serverId, key),
          request: {
            kind: 'secret',
            connectionId: null,
            serverId,
            secret: key,
            label: serverSecretLabel(server, key),
          },
          remember(value) {
            store.serverSecrets.set(serverId, key, value);
            if (server.secretPolicy === 'ask') {
              // The schema drops the id, leaving the draft.
              store.servers.update(serverId, { ...ServerDraftSchema.parse(server), secretPolicy: 'store' });
            }
          },
          logFields: { serverId, secret: key },
        },
        origin,
        signal,
      );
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
