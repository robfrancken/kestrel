import { SuiteErrorException, toSuiteError, type ConnectionConfig, type SuiteError } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import type { SshEvent, SshTunnel } from '@suite/ssh';

import type { OriginPort } from '../services';
import type { AppStore } from '../store/types';
import { createHostKeyVerifier } from './host-keys';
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
    const settings = store.settings.get();
    const hops = await ssh.resolveHops(request.config.ssh?.hops ?? []);
    try {
      const tunnel = await ssh.openTunnel({
        hops,
        target: {
          host: request.config.host ?? 'localhost',
          port: request.config.port ?? request.descriptor.info.defaultPort ?? 0,
        },
        keepaliveIntervalMs: settings['connections.sshKeepaliveSeconds'] * 1000,
        keepaliveCountMax: 3,
        readyTimeoutMs: settings['connections.connectTimeoutSeconds'] * 1000,
        verifyHostKey: verifier.verify,
        keyboardInteractive: async (hop, prompt) =>
          (
            await prompts.ask<'keyboardInteractive'>(
              origin,
              { kind: 'keyboardInteractive', connectionId: request.connectionId, hop, ...prompt },
              signal,
            )
          ).answers,
        getSecret: (hop, kind) => request.getSecret(hop, kind),
        onEvent: (event) => request.onEvent(event),
        ...(signal ? { signal } : {}),
      });
      return { tunnel, hostKeyFailure: () => verifier.failure() };
    } catch (error) {
      throw new SuiteErrorException(verifier.failure() ?? toSuiteError(error, 'The SSH tunnel failed'));
    }
  };
}
