import net from 'node:net';
import type { Duplex } from 'node:stream';
import tls, { type ConnectionOptions, type TLSSocket } from 'node:tls';

import {
  suiteError,
  type EgressDeniedData,
  type EgressPurpose,
  type EgressSource,
  type LedgerEntry,
} from '@suite/contracts';

import { egressDenied } from './errors';
import { gatedFetch } from './fetch';
import type { LedgerSink } from './ledger';
import { isLoopback } from './loopback';
import { RuleSet, normalizeHost, type AllowRule, type Target } from './rules';

// The egress gate (suite principles §3.2): the only code that opens outbound connections. Configuration owners
// register allow rules just before they connect; anything else is refused with EGRESS_DENIED. Every connection and
// every refusal goes into the ledger; loopback is always allowed and listed only in the test-only 'listed' mode.

export interface EgressGate {
  allow(rule: AllowRule): { revoke(): void };
  /** Replaces every rule `owner` registered with `rules` (all share the owner as purpose.source). */
  allowFor(
    owner: EgressSource,
    rules: Omit<AllowRule, 'purpose'>[],
    purpose: Omit<EgressPurpose, 'source'>,
  ): void;
  revokeOwner(owner: EgressSource): void;
  /** Throws EGRESS_DENIED (and records it) unless a live rule or loopback covers host:port for this protocol. */
  check(target: Target, purpose: EgressPurpose): void;
  /** A connected TCP socket. `protocol` is what the ledger lists it as: `tcp` (the default) or `ssh`. */
  connectTcp(
    target: { host: string; port: number; protocol?: 'tcp' | 'ssh' },
    purpose: EgressPurpose,
    signal?: AbortSignal,
  ): Promise<Duplex>;
  connectTls(
    target: { host: string; port: number; servername?: string },
    options: ConnectionOptions,
    purpose: EgressPurpose,
  ): Promise<TLSSocket>;
  /**
   * An unconnected socket whose connect(port, host) runs check() first; a refusal is emitted as an 'error' and
   * nothing connects. For drivers (`ConnectParams.socketFactory`): pg and mysql2 connect it themselves.
   */
  socket(purpose: EgressPurpose): net.Socket;
  /** fetch with redirect: 'manual'; every hop (at most 5 redirects) is checked and recorded; https only (http for loopback). */
  fetch(url: string, init: RequestInit, purpose: EgressPurpose): Promise<Response>;
  /** Records a connection a child process makes (pg_dump, mysqldump); refuses like check() when nothing allows it. */
  noteUse(target: Target, purpose: EgressPurpose): void;
  isAllowed(target: Target): boolean;
  /** The sink's rows; `allowed` when one of the row's own owner's rules still covers it; `sourceName` is the owner's to fill. */
  ledger(): LedgerEntry[];
}

export interface EgressGateOptions {
  sink: LedgerSink;
  /** 'listed' (test builds only) records loopback connections too; they're still allowed. */
  loopback?: 'exempt' | 'listed';
  now?: () => Date;
  /** Told about every refusal: the core and main log it. */
  onDenied?(info: EgressDeniedData & { purpose: EgressPurpose }): void;
}

const cancelled = () => suiteError('CANCELLED', 'The connection was cancelled');

type Args = unknown[];

/**
 * host and port from net.Socket#connect's arguments, read the way Node reads them; 'path' for a Unix socket or
 * named pipe; 'invalid' for a port Node itself rejects.
 */
function connectTarget(args: Args): { host: string; port: number } | 'path' | 'invalid' {
  const [first, second] = args;
  let port: unknown;
  let host: unknown;
  if (typeof first === 'object' && first !== null) {
    const options = first as { port?: unknown; host?: unknown; path?: unknown };
    if (options.path !== undefined) return 'path';
    ({ port, host } = options);
  } else {
    // Node treats a string that isn't a non-negative number as a path.
    if (typeof first === 'string' && !(Number(first) >= 0)) return 'path';
    port = first;
    host = second;
  }
  const number = Number(port);
  if (!Number.isInteger(number) || number < 1 || number > 65_535) return 'invalid';
  return { host: typeof host === 'string' && host !== '' ? host : 'localhost', port: number };
}

/** Node's own connect, looked up on each call so that a test spy or the network recorder sees it. */
const nodeConnect = (socket: net.Socket, args: Args): net.Socket =>
  (net.Socket.prototype.connect as (this: net.Socket, ...args: Args) => net.Socket).apply(socket, args);

export function createEgressGate(options: EgressGateOptions): EgressGate {
  const { sink } = options;
  const rules = new RuleSet();
  const now = options.now ?? (() => new Date());
  const listed = options.loopback === 'listed';

  const record = (target: Target, purpose: EgressPurpose, outcome: 'connected' | 'blocked'): void =>
    sink.use({
      host: normalizeHost(target.host),
      port: target.port,
      protocol: target.protocol,
      purpose,
      at: now().toISOString(),
      outcome,
    });

  const isAllowed = (target: Target): boolean =>
    isLoopback(target.host) || rules.find(target, now()) !== null;

  /** Records the refusal, tells onDenied and throws EGRESS_DENIED. */
  const refuse = (target: Target, purpose: EgressPurpose): never => {
    record(target, purpose, 'blocked');
    const host = normalizeHost(target.host);
    options.onDenied?.({ host, port: target.port, applet: purpose.applet, reason: purpose.reason, purpose });
    throw egressDenied({ host, port: target.port }, purpose);
  };

  const check = (target: Target, purpose: EgressPurpose): void => {
    if (!isAllowed(target)) refuse(target, purpose);
  };

  /** check(), then counts the connection (loopback only in listed mode). */
  const admit = (target: Target, purpose: EgressPurpose): void => {
    check(target, purpose);
    if (listed || !isLoopback(target.host)) record(target, purpose, 'connected');
  };

  return {
    allow(rule) {
      return { revoke: rules.add(rule) };
    },
    allowFor(owner, ownerRules, purpose) {
      rules.replaceOwner(
        owner,
        ownerRules.map((rule) => ({ ...rule, purpose: { ...purpose, source: owner } })),
      );
    },
    revokeOwner: (owner) => rules.revokeOwner(owner),
    check,
    isAllowed,
    noteUse: admit,

    connectTcp(target, purpose, signal) {
      const host = normalizeHost(target.host);
      return new Promise<Duplex>((resolve, reject) => {
        if (signal?.aborted) return reject(cancelled());
        admit({ host, port: target.port, protocol: target.protocol ?? 'tcp' }, purpose);
        const socket = new net.Socket();
        const onAbort = () => {
          socket.destroy();
          reject(cancelled());
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        // Stays attached: an error after the caller took the socket reaches the caller's listeners, not the process.
        socket.on('error', (error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        });
        socket.once('connect', () => {
          signal?.removeEventListener('abort', onAbort);
          resolve(socket);
        });
        socket.connect({ host, port: target.port });
      });
    },

    connectTls(target, tlsOptions, purpose) {
      const host = normalizeHost(target.host);
      return new Promise<TLSSocket>((resolve, reject) => {
        admit({ host, port: target.port, protocol: 'tls' }, purpose);
        const servername = target.servername ?? (net.isIP(host) === 0 ? host : undefined);
        const socket = tls.connect({
          ...tlsOptions,
          host,
          port: target.port,
          ...(servername === undefined ? {} : { servername }),
        });
        socket.on('error', reject);
        socket.once('secureConnect', () => resolve(socket));
      });
    },

    socket(purpose) {
      const socket = new net.Socket();
      const fail = (error: unknown): net.Socket => socket.destroy(error instanceof Error ? error : undefined);
      socket.connect = (...args: Args): net.Socket => {
        const target = connectTarget(args);
        if (target === 'path')
          return fail(
            suiteError('INTERNAL', 'A socket from the egress gate connects to a host and port only'),
          );
        if (target !== 'invalid') {
          try {
            admit({ ...target, protocol: 'tcp' }, purpose);
          } catch (error) {
            return fail(error);
          }
        }
        // An invalid port: Node throws its own error and connects nothing.
        return nodeConnect(socket, args);
      };
      return socket;
    },

    fetch: (url, init, purpose) => gatedFetch(url, init, purpose, { admit, refuse }),

    ledger: () =>
      sink.rows().map((row) => ({
        ...row,
        sourceName: null,
        allowed: isLoopback(row.host) || rules.coversFor(row, row.source, now()),
      })),
  };
}
