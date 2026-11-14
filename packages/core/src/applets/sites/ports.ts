import type { EgressPurpose } from '@suite/contracts';
import { listenLoopback, type EgressGate } from '@suite/egress';

// Local sites design §5.1 and §5.5: each port-taking process has a preferred port, handed out once from
// sites.basePort upward and unique across sites. At start the core probes it: a TCP connect through the egress gate
// (anything answering means busy), then a bind on 127.0.0.1 that closes at once. A busy port moves to the next free
// one up to basePort + 799; the preferred port doesn't change.

/** How many ports a busy one may move through: basePort … basePort + 799. */
export const PORT_RANGE = 800;
/** Loopback only (§4.8): IPv4 and IPv6, since a dev server bound to `localhost` may listen on either. */
export const LOOPBACK_HOSTS = ['127.0.0.1', '::1'] as const;

// Phase 1 has no `site` egress source (13.6 adds it); loopback is always allowed and never listed, so this only names
// the applet's own probes in a test build's listed ledger.
export const LOOPBACK_PURPOSE: EgressPurpose = {
  applet: 'sites',
  reason: 'loopback',
  source: { kind: 'provider', id: 'sites' },
};
const CONNECT_TIMEOUT_MS = 500;

/** True when the port is free. */
export type PortProbe = (port: number) => Promise<boolean>;

/** `count` preferred ports: the lowest from basePort up that `held` (every site's preferred ports) hasn't. */
export function preferredPorts(count: number, basePort: number, held: ReadonlySet<number>): number[] {
  const ports: number[] = [];
  for (let port = basePort; ports.length < count && port <= 65_535; port += 1)
    if (!held.has(port)) ports.push(port);
  return ports;
}

/** The ports a start tries, in order: the preferred one, then up to basePort + 799, then from basePort. */
export function portCandidates(preferred: number, basePort: number): number[] {
  const last = Math.min(basePort + PORT_RANGE - 1, 65_535);
  const range = Array.from({ length: last - basePort + 1 }, (_, i) => basePort + i);
  if (preferred < basePort || preferred > last) return [preferred, ...range];
  const at = preferred - basePort;
  return [...range.slice(at), ...range.slice(0, at)];
}

/** The first candidate that isn't `taken` (ports this core already gave a process) and probes free; null for none. */
export async function freePort(
  preferred: number,
  basePort: number,
  taken: ReadonlySet<number>,
  probe: PortProbe,
): Promise<number | null> {
  for (const port of portCandidates(preferred, basePort))
    if (!taken.has(port) && (await probe(port))) return port;
  return null;
}

/** Whether something accepts a TCP connection on `host:port`, through the gate. */
export async function answers(
  gate: EgressGate,
  purpose: EgressPurpose,
  host: string,
  port: number,
): Promise<boolean> {
  try {
    const socket = await gate.connectTcp({ host, port }, purpose, AbortSignal.timeout(CONNECT_TIMEOUT_MS));
    socket.destroy();
    return true;
  } catch {
    return false;
  }
}

/** Whether something accepts connections on the loopback port, over IPv4 or IPv6. */
export async function answersOnLoopback(
  gate: EgressGate,
  purpose: EgressPurpose,
  port: number,
): Promise<boolean> {
  for (const host of LOOPBACK_HOSTS) if (await answers(gate, purpose, host, port)) return true;
  return false;
}

/** The probe of §5.1: nothing answers on loopback, and 127.0.0.1 can be bound. */
export function loopbackProbe(gate: EgressGate, purpose: EgressPurpose): PortProbe {
  return async (port) => {
    if (await answersOnLoopback(gate, purpose, port)) return false;
    try {
      const listener = await listenLoopback((socket) => socket.destroy(), port);
      await listener.close();
      return true;
    } catch {
      return false;
    }
  };
}

/** How many busy ports a service's port moves past before giving up. */
const PORT_TRIES = 100;

/** Where a web UI's hidden port is chosen from: IANA's dynamic range. */
const HIDDEN_FROM = 49_152;

/**
 * #886's follow-up: a free loopback port for a web UI to listen on behind the router (Mailpit's, RustFS's console),
 * which only the core knows. It starts at a random point of the dynamic range, so it differs between starts and
 * computers; null when none near it is free.
 */
export function hiddenPort(
  avoid: (port: number) => boolean,
  probe: PortProbe,
  random: () => number = Math.random,
): Promise<number | null> {
  const span = 65_535 - HIDDEN_FROM - PORT_TRIES;
  return freePortFrom(HIDDEN_FROM + Math.floor(random() * span), avoid, probe);
}

/**
 * The first port from `from` up that `avoid` leaves and `probe` finds free; null after 100 busy ones. A service's port
 * (Phase 2's Compose services, Phase 3's native instances) starts at its kind's standard one.
 */
export async function freePortFrom(
  from: number,
  avoid: (port: number) => boolean,
  probe: PortProbe,
): Promise<number | null> {
  let tries = 0;
  for (let port = from; port <= 65_535 && tries < PORT_TRIES; port += 1) {
    if (avoid(port)) continue;
    tries += 1;
    if (await probe(port)) return port;
  }
  return null;
}
