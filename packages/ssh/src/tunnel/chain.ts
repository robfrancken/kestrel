import { ftError, isFtError, type FtErrorException } from '@suite/contracts';
import { Client, type ClientChannel } from 'ssh2';

import { createAuthHandler, hopLabel } from '../auth/methods';
import { fingerprintOf } from '../known-hosts/fingerprint';
import type { ResolvedSshHop, SshEvent, SshTunnelOptions } from '../types';

// The hop chain (spec 01 §4.8): hop 1 connects over TCP, hop n over a forwardOut stream from hop n−1.

export interface ChainContext {
  options: SshTunnelOptions;
  emit: (event: SshEvent) => void;
  debug: (message: string) => void;
  /** Aborts a chain that is still connecting. */
  signal: AbortSignal;
}

export interface Chain {
  clients: Client[];
  /** The hop that forwards to the target. */
  last: Client;
  end(): void;
}

const errorLevel = (error: Error): string | undefined => {
  const level = (error as Error & { level?: unknown }).level;
  return typeof level === 'string' ? level : undefined;
};

/** A channel through `client` to host:port. */
export function forwardOut(client: Client, host: string, port: number): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    try {
      client.forwardOut('127.0.0.1', 0, host, port, (error, channel) =>
        error ? reject(error) : resolve(channel),
      );
    } catch (error) {
      // ssh2 throws synchronously when the client is no longer connected.
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/** The key type named inside an SSH public key blob (its first string). */
function keyTypeOf(blob: Buffer): string {
  if (blob.length < 4) return 'unknown';
  const length = blob.readUInt32BE(0);
  return blob.subarray(4, 4 + length).toString('latin1');
}

const cancelled = () => ftError('CANCELLED', 'The SSH connection was cancelled');

function connectHop(
  client: Client,
  index: number,
  hop: ResolvedSshHop,
  sock: ClientChannel | undefined,
  context: ChainContext,
): Promise<void> {
  const { options, debug } = context;
  const label = hopLabel(index, hop);
  const auth = createAuthHandler({
    hop: index,
    resolved: hop,
    getSecret: (hop, kind) => options.getSecret(hop, kind),
    keyboardInteractive: (hop, request) => options.keyboardInteractive(hop, request),
    debug,
  });

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let hostKeyFailure: FtErrorException | null = null;
    let lastError: Error | null = null;

    const settle = (error: FtErrorException | null) => {
      if (settled) return;
      settled = true;
      context.signal.removeEventListener('abort', onAbort);
      if (error === null) {
        resolve();
      } else {
        client.end();
        reject(error);
      }
    };
    const onAbort = () => settle(cancelled());
    if (context.signal.aborted) return onAbort();
    context.signal.addEventListener('abort', onAbort);

    const failure = (): FtErrorException => {
      if (hostKeyFailure !== null) return hostKeyFailure;
      if (lastError !== null && errorLevel(lastError) === 'client-authentication') return auth.failure();
      if (lastError !== null && errorLevel(lastError) === 'client-timeout') {
        return ftError('SSH_CONNECT_FAILED', `Timed out connecting to ${label}`, { retryable: true });
      }
      const reason = lastError === null ? 'the connection closed during the handshake' : lastError.message;
      return ftError('SSH_CONNECT_FAILED', `Could not connect to ${label}: ${reason}`, {
        retryable: true,
        data: { hop: index },
      });
    };

    client.on('error', (error: Error) => {
      // ssh2 reports agent problems and per-key signing failures, then moves on to the next method.
      debug(`${label}: ${errorLevel(error) ?? 'error'}: ${error.message}`);
      if (errorLevel(error) !== 'agent') lastError = error;
    });
    client.once('ready', () => settle(null));
    client.once('close', () => settle(failure()));

    client.connect({
      ...(sock === undefined ? { host: hop.host, port: hop.port } : { sock }),
      username: hop.user,
      authHandler: auth.handler,
      agentForward: false,
      readyTimeout: options.readyTimeoutMs,
      keepaliveInterval: options.keepaliveIntervalMs,
      keepaliveCountMax: options.keepaliveCountMax,
      hostVerifier: (key: Buffer, verify: (valid: boolean) => void) => {
        const keyBase64 = key.toString('base64');
        const presented = {
          host: hop.host,
          port: hop.port,
          keyType: keyTypeOf(key),
          fingerprintSha256: fingerprintOf(key),
          keyBase64,
        };
        debug(`${label}: host key ${presented.keyType} ${presented.fingerprintSha256}`);
        options.verifyHostKey(index, presented).then(
          (decision) => {
            if (decision !== 'accept') {
              hostKeyFailure = ftError(
                'SSH_HOST_KEY_UNKNOWN',
                `The host key of ${label} was not accepted (${presented.keyType} ${presented.fingerprintSha256})`,
                { data: { hop: index, fingerprintSha256: presented.fingerprintSha256 } },
              );
            }
            verify(decision === 'accept');
          },
          (error: unknown) => {
            hostKeyFailure = isFtError(error)
              ? ftError(error.code, error.message, error)
              : ftError('SSH_HOST_KEY_UNKNOWN', `The host key of ${label} could not be verified`, {
                  data: { hop: index, fingerprintSha256: presented.fingerprintSha256 },
                });
            verify(false);
          },
        );
      },
    });
  });
}

/** Connects every hop in order; on any failure the hops already connected are closed. */
export async function connectChain(context: ChainContext): Promise<Chain> {
  const { options, emit } = context;
  const clients: Client[] = [];
  const end = () => {
    for (const client of [...clients].reverse()) client.end();
  };
  try {
    for (const [index, hop] of options.hops.entries()) {
      emit({ type: 'hopConnecting', hop: index });
      const started = performance.now();
      let sock: ClientChannel | undefined;
      const previous = clients.at(-1);
      if (previous !== undefined) {
        try {
          sock = await forwardOut(previous, hop.host, hop.port);
        } catch (error) {
          throw ftError(
            'SSH_CONNECT_FAILED',
            `Could not connect to ${hopLabel(index, hop)} through hop ${index}: ${(error as Error).message}`,
            { retryable: true, data: { hop: index } },
          );
        }
      }
      if (context.signal.aborted) throw cancelled();
      const client = new Client();
      clients.push(client);
      await connectHop(client, index, hop, sock, context);
      emit({ type: 'hopConnected', hop: index, durationMs: Math.round(performance.now() - started) });
    }
  } catch (error) {
    end();
    throw error;
  }
  const last = clients.at(-1);
  if (last === undefined) throw ftError('SSH_CONFIG_ERROR', 'An SSH tunnel needs at least one hop');
  return { clients, last, end };
}
