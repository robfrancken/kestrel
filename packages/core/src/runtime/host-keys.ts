import { suiteError, toSuiteError, type SuiteError } from '@suite/contracts';
import type { OpenSshKnownHost, SshTunnelOptions } from '@suite/ssh';

import type { OriginPort } from '../services';
import type { AppStore } from '../store/types';
import type { PromptManager } from './prompts';
import type { SshApi } from './ssh-api';

type PresentedKey = Parameters<SshTunnelOptions['verifyHostKey']>[1];

export interface HostKeyVerifier {
  /** The tunnel's `verifyHostKey` callback. */
  verify: SshTunnelOptions['verifyHostKey'];
  /** Why the last rejected key was rejected; the runtime reports this instead of the tunnel's own error. */
  failure(): SuiteError | null;
}

export interface HostKeyContext {
  connectionId: string | null;
  origin: OriginPort;
  signal?: AbortSignal;
}

/**
 * Host-key trust for SSH hops (spec 01 §4.8): {brand}'s known_hosts, then OpenSSH's, then a `hostKey` prompt to the
 * origin window. A changed or revoked key is always rejected, without a prompt. One verifier serves one runtime, so
 * a key accepted once is not asked about again when the tunnel reconnects.
 */
export function createHostKeyVerifier(deps: { store: AppStore; ssh: SshApi; prompts: PromptManager }) {
  const { store, ssh, prompts } = deps;

  return (context: HostKeyContext): HostKeyVerifier => {
    /** host:port:keyType → the fingerprint accepted once for this runtime. */
    const acceptedOnce = new Map<string, string>();
    let openssh: Promise<OpenSshKnownHost[]> | null = null;
    let failure: SuiteError | null = null;

    const reject = (error: SuiteError): 'reject' => {
      failure = error;
      return 'reject';
    };
    const mismatch = (hop: number, key: PresentedKey, expected: string): 'reject' =>
      reject(
        toSuiteError(
          suiteError(
            'SSH_HOST_KEY_MISMATCH',
            `The host key for ${key.host}:${key.port} has changed. Someone may be intercepting the connection.`,
            {
              hint: 'If the server’s key really changed, remove the old key from known hosts first.',
              data: { hop, expected, actual: key.fingerprintSha256 },
            },
          ),
        ),
      );

    /** OpenSSH's verdict, with the fingerprint it expected when the key differs. */
    const checkOpenSsh = async (
      key: PresentedKey,
    ): Promise<{ result: 'match' | 'mismatch' | 'revoked' | 'unknown'; expected: string | null }> => {
      openssh ??= ssh.readOpenSshKnownHosts().catch(() => []);
      const entries = await openssh;
      const result = ssh.matchKnownHost(entries, key.host, key.port, key.keyType, key.keyBase64);
      if (result !== 'mismatch') return { result, expected: null };
      const known = entries.find(
        (entry) =>
          entry.marker === null &&
          entry.keyType === key.keyType &&
          ssh.matchKnownHost([entry], key.host, key.port, key.keyType, key.keyBase64) === 'mismatch',
      );
      return { result, expected: known ? ssh.fingerprintSha256(known.keyBase64) : null };
    };

    return {
      failure: () => failure,
      async verify(hop, key) {
        failure = null;
        const id = `${key.host}:${key.port}:${key.keyType}`;
        const accepted = acceptedOnce.get(id);
        if (accepted === key.fingerprintSha256) return 'accept';
        if (accepted !== undefined) return mismatch(hop, key, accepted);

        const stored = store.knownHosts.find(key.host, key.port).filter((k) => k.keyType === key.keyType);
        if (stored.some((k) => k.fingerprintSha256 === key.fingerprintSha256)) return 'accept';
        const [changed] = stored;
        if (changed) return mismatch(hop, key, changed.fingerprintSha256);

        const { result, expected } = await checkOpenSsh(key);
        if (result === 'match') return 'accept';
        if (result === 'revoked')
          return reject(
            toSuiteError(
              suiteError('SSH_HOST_KEY_MISMATCH', `The host key for ${key.host}:${key.port} is revoked`, {
                data: { hop, revoked: true, actual: key.fingerprintSha256 },
              }),
            ),
          );
        if (result === 'mismatch') return mismatch(hop, key, expected ?? 'unknown');

        try {
          const answer = await prompts.ask<'hostKey'>(
            context.origin,
            {
              kind: 'hostKey',
              connectionId: context.connectionId,
              hop,
              host: key.host,
              port: key.port,
              keyType: key.keyType,
              fingerprintSha256: key.fingerprintSha256,
            },
            context.signal,
          );
          if (answer.decision === 'reject')
            return reject(
              toSuiteError(
                suiteError('SSH_HOST_KEY_UNKNOWN', `The host key for ${key.host}:${key.port} was rejected`, {
                  data: { hop },
                }),
              ),
            );
          if (answer.decision === 'acceptAndSave')
            store.knownHosts.add({
              host: key.host,
              port: key.port,
              keyType: key.keyType,
              fingerprintSha256: key.fingerprintSha256,
            });
          else acceptedOnce.set(id, key.fingerprintSha256);
          return 'accept';
        } catch (error) {
          return reject(toSuiteError(error));
        }
      },
    };
  };
}
