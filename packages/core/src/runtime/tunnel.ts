import { SuiteErrorException, toSuiteError, type ConnectionConfig, type SuiteError } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import type { SshEvent, SshSessionOptions, SshTunnel } from '@suite/ssh';

import type { OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { createHostKeyVerifier, type HostKeyVerifier } from './host-keys';
import type { PromptManager } from './prompts';
import type { SshApi } from './ssh-api';

/** What opening a tunnel needs; shared by open() and test(). */
export interface TunnelRequest {
  config: Pick<ConnectionConfig, 'ssh' | 'host' | 'port'>;
  connectionId: string | null;
  descriptor: DriverDescriptor;
  origin: OriginPort;
  signal?: AbortSignal;
  onEvent(event: SshEvent): void;
  getSecret(hop: number, kind: 'password' | 'passphrase'): Promise<string | null>;
}

/** An open tunnel, and why its host-key check last rejected a key (a reconnect can meet a changed key). */
export interface OpenedTunnel {
  tunnel: SshTunnel;
  hostKeyFailure(): SuiteError | null;
}

export type TunnelOpener = (request: TunnelRequest) => Promise<OpenedTunnel>;

/** What every SSH chain the core opens shares: timeouts from settings, host-key trust, keyboard-interactive prompts. */
export type SshChainBasics = Pick<
  SshSessionOptions,
  | 'keepaliveIntervalMs'
  | 'keepaliveCountMax'
  | 'readyTimeoutMs'
  | 'verifyHostKey'
  | 'keyboardInteractive'
  | 'signal'
>;

export function sshChainBasics(
  deps: { store: AppStore; prompts: PromptManager },
  context: {
    connectionId: string | null;
    origin: OriginPort;
    signal?: AbortSignal;
    verifier: HostKeyVerifier;
  },
): SshChainBasics {
  const { origin, signal } = context;
  const settings = deps.store.settings.get();
  return {
    keepaliveIntervalMs: settings['connections.sshKeepaliveSeconds'] * 1000,
    keepaliveCountMax: 3,
    readyTimeoutMs: settings['connections.connectTimeoutSeconds'] * 1000,
    verifyHostKey: context.verifier.verify,
    keyboardInteractive: async (hop, prompt) =>
      (
        await deps.prompts.ask<'keyboardInteractive'>(
          origin,
          { kind: 'keyboardInteractive', connectionId: context.connectionId, hop, ...prompt },
          signal,
        )
      ).answers,
    ...(signal ? { signal } : {}),
  };
}

/** A failed SSH connect, reported as the host-key verifier's error when it rejected a key. */
export function sshFailure(verifier: HostKeyVerifier, error: unknown, fallback: string): SuiteErrorException {
  return new SuiteErrorException(verifier.failure() ?? toSuiteError(error, fallback));
}

/**
 * Opens an SSH tunnel (spec 01 §4.8) with keepalive from settings, host-key trust, and keyboard-interactive and
 * secret prompts to the origin. A rejected host key is reported as the verifier's error (SSH_HOST_KEY_MISMATCH or
 * SSH_HOST_KEY_UNKNOWN) instead of the tunnel's generic one.
 */
export function createTunnelOpener(deps: {
  store: AppStore;
  ssh: SshApi;
  prompts: PromptManager;
}): TunnelOpener {
  const { store, ssh, prompts } = deps;
  const verifiers = createHostKeyVerifier({ store, ssh, prompts });
  return async (request) => {
    const { origin, signal } = request;
    const verifier = verifiers({
      connectionId: request.connectionId,
      origin,
      ...(signal ? { signal } : {}),
    });
    const hops = await ssh.resolveHops(request.config.ssh?.hops ?? []);
    try {
      const tunnel = await ssh.openTunnel({
        ...sshChainBasics(deps, {
          connectionId: request.connectionId,
          origin,
          verifier,
          ...(signal ? { signal } : {}),
        }),
        hops,
        target: {
          host: request.config.host ?? 'localhost',
          port: request.config.port ?? request.descriptor.info.defaultPort ?? 0,
        },
        getSecret: (hop, kind) => request.getSecret(hop, kind),
        onEvent: (event) => request.onEvent(event),
      });
      return { tunnel, hostKeyFailure: () => verifier.failure() };
    } catch (error) {
      throw sshFailure(verifier, error, 'The SSH tunnel failed');
    }
  };
}
