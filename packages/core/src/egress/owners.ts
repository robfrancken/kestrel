import type { Duplex } from 'node:stream';

import type { ConnectionConfig, EgressPurpose, EgressSource, SshHop } from '@suite/contracts';
import type { AllowRule, EgressGate } from '@suite/egress';

// Configuration owners and the rules they register (suite principles §3.2): a saved connection or Server registers
// its endpoint (or its resolved first SSH hop) just before it connects and keeps it until the configuration changes
// or is deleted; a one-off, such as testing an unsaved draft, gets rules that end with it.

/** Why the core connects: the ledger's reason column, which Settings → Network words. */
export const EGRESS_REASONS = {
  /** A database connection, direct or to an SSH tunnel's local end. */
  database: 'database',
  /** A connection's first SSH hop. */
  ssh: 'ssh',
  /** A Server's first SSH hop. */
  server: 'server',
  /** pg_dump, mysqldump and the like, run against the connection's host. */
  tool: 'tool',
  /** An AI provider's API (WP 5.16), under the provider's own `ai:<id>` rule. */
  ai: 'ai',
  /**
   * A cloud tunnel's expected hosts (WP 5.19), noted at each start: the tool reaches them on its own. `sites`' share
   * tunnels use the same reason.
   */
  tunnel: 'tunnel',
  /** Cloud sign-in's own call (WP 5.19): Entra's token endpoint, with a client secret. */
  signIn: 'signIn',
  /** Sync's git target (WP 5.20): the remote's host, noted for each fetch and push; git's own sockets bypass the gate. */
  sync: 'sync',
} as const;

export type HostRule = Omit<AllowRule, 'purpose'>;

export const connectionOwner = (id: string): EgressSource => ({ kind: 'connection', id });
export const serverOwner = (id: string): EgressSource => ({ kind: 'server', id });

/** What one connect needs from the gate: the rules to register first, and the purposes its sockets carry. */
export interface EgressGrant {
  purpose(reason: string): EgressPurpose;
  allow(rules: HostRule[], reason: string): void;
  /** The rules end: a one-off's after its action, a standing grant's when nothing uses them any more. */
  end(): void;
}

/**
 * A saved configuration's rules: each connect replaces them; they end with end() (an open connection closing) or
 * when the owner is revoked. One-off rules of the same owner aren't touched.
 */
export function standingGrant(gate: EgressGate, owner: EgressSource, applet: string): EgressGrant {
  return {
    purpose: (reason) => ({ applet, reason, source: owner }),
    allow: (rules, reason) => gate.allowFor(owner, rules, { applet, reason }),
    end: () => gate.allowFor(owner, [], { applet, reason: EGRESS_REASONS.database }),
  };
}

/** A one-off's rules (testing a draft): they last until end(). */
export function oneOffGrant(gate: EgressGate, owner: EgressSource, applet: string): EgressGrant {
  const handles: { revoke(): void }[] = [];
  const purpose = (reason: string): EgressPurpose => ({ applet, reason, source: owner });
  return {
    purpose,
    allow(rules, reason) {
      for (const rule of rules) handles.push(gate.allow({ ...rule, purpose: purpose(reason) }));
    },
    end() {
      for (const handle of handles.splice(0)) handle.revoke();
    },
  };
}

/**
 * The rules a direct connection needs: its host and port, or none for a Unix socket or a database file. A driver
 * reaches them over TCP (`socketFactory`) or HTTPS (`fetch`, WP 5.7); both rules name that one host and port, so
 * neither lets a driver reach anything the connection doesn't name. Plain HTTP needs no rule: the gate's fetch sends
 * it only to loopback.
 */
export function endpointRules(
  config: Pick<ConnectionConfig, 'host' | 'port' | 'socketPath' | 'file'>,
  defaultPort: number | null,
): HostRule[] {
  // A host that is a path names a Unix socket's folder (Postgres reads it so, as libpq does).
  if (config.socketPath !== null || config.file !== null || config.host?.startsWith('/')) return [];
  const port = config.port ?? defaultPort;
  const endpoint = { host: config.host ?? 'localhost', ...(port === null ? {} : { port }) };
  return [
    { ...endpoint, protocol: 'tcp' },
    { ...endpoint, protocol: 'https' },
  ];
}

/** SSH's openSocket for hop 1: a gate-made TCP socket, listed as ssh. */
export const sshSockets =
  (gate: EgressGate, purpose: EgressPurpose) =>
  (target: { host: string; port: number }, signal: AbortSignal): Promise<Duplex> =>
    gate.connectTcp({ ...target, protocol: 'ssh' }, purpose, signal);

/** The rule a chain's first hop needs once ~/.ssh/config has resolved it (unresolved when resolving fails). */
export async function firstHopRule(
  hops: SshHop[],
  resolveHops: (hops: SshHop[]) => Promise<{ host: string; port: number }[]>,
): Promise<HostRule[]> {
  const first = hops[0];
  if (!first) return [];
  try {
    // Resolved as a connect resolves them: a ProxyJump in ~/.ssh/config can put another host first.
    const resolved = (await resolveHops(hops))[0];
    if (resolved) return [{ host: resolved.host, port: resolved.port, protocol: 'ssh' }];
  } catch {
    // An unreadable ~/.ssh/config: fall back to the hop as written.
  }
  const host = first.host ?? first.alias;
  return host === null ? [] : [{ host, port: first.port ?? 22, protocol: 'ssh' }];
}
