import dns from 'node:dns';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

import { connectTarget, type Args } from '../connect-args';
import { isLoopback } from '../loopback';
import { normalizeHost } from '../rules';
import { addTap, setLoopbackListed } from '../tap';

// The network recorder (suite principles §3.3), for tests and test builds only: it patches Node's networking to
// record every TCP destination this process reaches, so a run can fail on any destination the ledger doesn't list.

/** A TCP destination; `port` is null for a DNS lookup, which a ledger row for the host on any port covers. */
export interface Destination {
  host: string;
  port: number | null;
}

export interface Recorder {
  /** Each destination once, in the order first reached. */
  destinations(): Destination[];
  /** Puts Node's own functions back. */
  uninstall(): void;
}

/**
 * Test builds only (SUITE_EGRESS_LOOPBACK=listed): gates created afterwards that don't choose list loopback
 * connections in their ledger too, so an e2e can compare the ledger with everything it used. Still allowed.
 */
export function listLoopbackConnections(listed = true): void {
  setLoopbackListed(listed);
}

const used = new Map<string, { host: string; port: number }>();

/** Every host and port any gate in this process connected to since the recorder was installed. */
export function recordedLedger(): { host: string; port: number }[] {
  return [...used.values()];
}

/** The destinations no ledger row covers. */
export function missingFromLedger(
  destinations: Destination[],
  ledger: { host: string; port: number }[],
): Destination[] {
  return destinations.filter(
    (destination) =>
      !ledger.some(
        (row) =>
          normalizeHost(row.host) === normalizeHost(destination.host) &&
          (destination.port === null || row.port === destination.port),
      ),
  );
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

/**
 * Patches net.Socket#connect, tls.connect and dns.lookup to record every TCP destination. Unix sockets and named
 * pipes are ignored, and loopback (lookups of `*.localhost` names included) too unless `loopback` is set (the
 * listed-loopback e2e). With `file`, each new destination is appended to it as a JSON line, so a test can read what a
 * separate process reached.
 */
export function installRecorder(options: { file?: string; loopback?: boolean } = {}): Recorder {
  const seen = new Map<string, Destination>();
  const record = (host: string, port: number | null): void => {
    const name = normalizeHost(host);
    // A `*.localhost` lookup is a loopback query (sites design §7.2): the name is reserved for loopback.
    if (!options.loopback && (isLoopback(name) || name.endsWith('.localhost'))) return;
    const key = JSON.stringify([name, port]);
    if (seen.has(key)) return;
    const destination = { host: name, port };
    seen.set(key, destination);
    if (options.file !== undefined) appendFileSync(options.file, `${JSON.stringify(destination)}\n`);
  };

  const socketPrototype = net.Socket.prototype as Writable<net.Socket>;
  const tlsModule = tls as Writable<typeof tls>;
  const dnsModule = dns as Writable<typeof dns>;
  const original = { connect: socketPrototype.connect, tls: tlsModule.connect, lookup: dnsModule.lookup };

  socketPrototype.connect = function (this: net.Socket, ...args: Args) {
    const target = connectTarget(args);
    if (typeof target === 'object') record(target.host, target.port);
    return (original.connect as (this: net.Socket, ...args: Args) => net.Socket).apply(this, args);
  };

  tlsModule.connect = function (...args: Args) {
    const options = args.find((arg) => typeof arg === 'object' && arg !== null) as
      { socket?: unknown; host?: unknown } | undefined;
    // An upgrade over a socket that's already connected reaches nothing new.
    if (options?.socket === undefined) {
      const target = connectTarget(
        typeof args[0] === 'object'
          ? [options]
          : [args[0], typeof args[1] === 'string' ? args[1] : options?.host],
      );
      if (typeof target === 'object') record(target.host, target.port);
    }
    return (original.tls as (...args: Args) => tls.TLSSocket)(...args);
  };

  dnsModule.lookup = function (hostname: unknown, ...rest: Args) {
    // An IP address needs no DNS server: only names are looked up over the network.
    if (typeof hostname === 'string' && hostname !== '' && net.isIP(hostname) === 0) record(hostname, null);
    return (original.lookup as (...args: Args) => void)(hostname, ...rest);
  } as typeof original.lookup;

  // ESM named imports of node:net, node:tls and node:dns follow the patched functions too.
  syncBuiltinESMExports();
  used.clear();
  const stopTap = addTap((use) => {
    if (use.outcome === 'connected')
      used.set(JSON.stringify([use.host, use.port]), { host: use.host, port: use.port });
  });

  return {
    destinations: () => [...seen.values()],
    uninstall() {
      socketPrototype.connect = original.connect;
      tlsModule.connect = original.tls;
      dnsModule.lookup = original.lookup;
      syncBuiltinESMExports();
      stopTap();
    },
  };
}
