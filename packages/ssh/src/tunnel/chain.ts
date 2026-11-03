import type { Duplex } from 'node:stream';

import {
  endpointData,
  suiteError,
  isSuiteError,
  type SuiteError,
  type SuiteErrorException,
} from '@suite/contracts';
import { Client, type ClientChannel } from 'ssh2';

import { createAuthHandler, hopLabel } from '../auth/methods';
import { fingerprintOf } from '../known-hosts/fingerprint';
import type { ResolvedSshHop, SshEvent, SshTunnelOptions } from '../types';

// The hop chain (spec 01 §4.8): hop 1 connects over a TCP socket the caller's openSocket makes (the core's egress
// gate, suite principles §3.2), hop n over a forwardOut stream from hop n−1. Tunnels and exec sessions share it.

/** What the chain needs: a tunnel's options without its target. */
export type ChainOptions = Omit<SshTunnelOptions, 'target'>;

export interface ChainContext {
  options: ChainOptions;
  emit: (event: SshEvent) => void;
  /** Takes raw text: the tunnel redacts it before it becomes a debug event. */
  debug: (message: string) => void;
  /** Redacts text that goes into an error message. */
  redact: (text: string) => string;
  /** Aborts a chain that is still connecting. */
  signal: AbortSignal;
}

export interface Chain {
  clients: Client[];
  /** The hop that forwards to the target. */
  last: Client;
  /** Closes every hop, last first; `force` destroys the sockets instead of waiting on a dead link. */
  end: (force?: boolean) => void;
  /** Called once when any hop of the connected chain goes away (not after `end`). */
  onDrop: (handler: (error: SuiteError) => void) => void;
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

const cancelled = () => suiteError('CANCELLED', 'The SSH connection was cancelled');

/** SSH_CONNECT_FAILED's data: the hop, with its host and port (02 §5.az). */
const hopData = (index: number, hop: ResolvedSshHop) => ({ hop: index, ...endpointData(hop.host, hop.port) });

function connectHop(
  client: Client,
  index: number,
  hop: ResolvedSshHop,
  sock: Duplex,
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
    let hostKeyFailure: SuiteErrorException | null = null;
    let lastError: Error | null = null;
    // ssh2's own debug output is useful for a failing handshake, and far too chatty (every packet) after it.
    let handshaking = true;

    const settle = (error: SuiteErrorException | null) => {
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

    const failure = (): SuiteErrorException => {
      if (hostKeyFailure !== null) return hostKeyFailure;
      if (lastError !== null && errorLevel(lastError) === 'client-authentication') return auth.failure();
      if (lastError !== null && errorLevel(lastError) === 'client-timeout') {
        return suiteError('SSH_CONNECT_FAILED', `Timed out connecting to ${label}`, {
          retryable: true,
          data: hopData(index, hop),
        });
      }
      const reason =
        lastError === null ? 'the connection closed during the handshake' : context.redact(lastError.message);
      return suiteError('SSH_CONNECT_FAILED', `Could not connect to ${label}: ${reason}`, {
        retryable: true,
        data: hopData(index, hop),
      });
    };

    client.on('error', (error: Error) => {
      // ssh2 reports agent problems and per-key signing failures, then moves on to the next method.
      debug(`${label}: ${errorLevel(error) ?? 'error'}: ${error.message}`);
      if (errorLevel(error) !== 'agent') lastError = error;
    });
    client.once('ready', () => {
      handshaking = false;
      settle(null);
    });
    client.once('close', () => settle(failure()));

    client.connect({
      sock,
      username: hop.user,
      authHandler: auth.handler,
      agentForward: false,
      debug: (message: string) => {
        if (handshaking) debug(`${label}: ${message}`);
      },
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
              hostKeyFailure = suiteError(
                'SSH_HOST_KEY_UNKNOWN',
                `The host key of ${label} was not accepted (${presented.keyType} ${presented.fingerprintSha256})`,
                { data: { hop: index, fingerprintSha256: presented.fingerprintSha256 } },
              );
            }
            verify(decision === 'accept');
          },
          (error: unknown) => {
            hostKeyFailure = isSuiteError(error)
              ? suiteError(error.code, error.message, error)
              : suiteError('SSH_HOST_KEY_UNKNOWN', `The host key of ${label} could not be verified`, {
                  data: { hop: index, fingerprintSha256: presented.fingerprintSha256 },
                });
            verify(false);
          },
        );
      },
    });
  });
}

/**
 * Hop 1's socket from the caller, within the ready timeout. A refusal keeps its code as `data.cause` and its
 * retryability: a host the egress gate refused stays refused, so reconnecting gives up.
 */
async function openFirstSocket(hop: ResolvedSshHop, context: ChainContext): Promise<Duplex> {
  const label = hopLabel(0, hop);
  const timeout = AbortSignal.timeout(context.options.readyTimeoutMs);
  try {
    return await context.options.openSocket(
      { host: hop.host, port: hop.port },
      AbortSignal.any([context.signal, timeout]),
    );
  } catch (error) {
    if (context.signal.aborted) throw cancelled();
    if (timeout.aborted)
      throw suiteError('SSH_CONNECT_FAILED', `Timed out connecting to ${label}`, {
        retryable: true,
        data: hopData(0, hop),
      });
    if (isSuiteError(error))
      throw suiteError('SSH_CONNECT_FAILED', `Could not connect to ${label}: ${error.message}`, {
        retryable: error.retryable,
        data: { ...hopData(0, hop), cause: error.code },
      });
    const reason = error instanceof Error ? error.message : String(error);
    throw suiteError('SSH_CONNECT_FAILED', `Could not connect to ${label}: ${context.redact(reason)}`, {
      retryable: true,
      data: hopData(0, hop),
    });
  }
}

/** Connects every hop in order; on any failure the hops already connected are closed. */
export async function connectChain(context: ChainContext): Promise<Chain> {
  const { options, emit } = context;
  const clients: Client[] = [];
  let ending = false;
  const end = (force = false) => {
    ending = true;
    for (const client of [...clients].reverse()) {
      if (force) client.destroy();
      else client.end();
    }
  };
  try {
    for (const [index, hop] of options.hops.entries()) {
      emit({ type: 'hopConnecting', hop: index });
      const started = performance.now();
      let sock: Duplex;
      const previous = clients.at(-1);
      if (previous === undefined) {
        sock = await openFirstSocket(hop, context);
      } else {
        try {
          sock = await forwardOut(previous, hop.host, hop.port);
        } catch (error) {
          throw suiteError(
            'SSH_CONNECT_FAILED',
            `Could not connect to ${hopLabel(index, hop)} through hop ${index}: ${context.redact((error as Error).message)}`,
            { retryable: true, data: hopData(index, hop) },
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
    end(true);
    throw error;
  }
  const last = clients.at(-1);
  if (last === undefined) throw suiteError('SSH_CONFIG_ERROR', 'An SSH connection needs at least one hop');

  let dropped: SuiteError | null = null;
  let dropHandler: ((error: SuiteError) => void) | null = null;
  options.hops.forEach((hop, index) => {
    const client = clients[index];
    if (client === undefined) return;
    let reason = 'the connection closed';
    client.on('error', (error: Error) => {
      reason = error.message;
    });
    client.once('close', () => {
      if (ending || dropped !== null) return;
      const label = hopLabel(index, hop);
      dropped = {
        code: 'CONNECTION_LOST',
        message: `The SSH connection to ${label} dropped: ${context.redact(reason)}`,
        retryable: true,
        data: { hop: index },
      };
      context.debug(dropped.message);
      dropHandler?.(dropped);
    });
  });
  return {
    clients,
    last,
    end,
    onDrop: (handler) => {
      dropHandler = handler;
      if (dropped !== null) handler(dropped);
    },
  };
}
