import type { SiteServices } from '@suite/contracts';
import { isLoopback } from '@suite/egress';

import type { ComposePort, ComposeService } from '#core/containers/compose';
import { supportsOverride } from '#core/containers/runtime';

// Plan §3.4 "Loopback only" (Q1, review focus 1): Compose publishes a port on every interface unless its host_ip says
// otherwise, so a Sail project's `${FORWARD_DB_PORT:-3306}:3306` puts MySQL on the LAN. Before `up`, {brand} writes an
// override that replaces each such service's ports with the same ports on 127.0.0.1 (`!override`, Compose 2.24.4).
// Every value is JSON-quoted (JSON is YAML's flow style), so the file needs no YAML library and no name or value from
// the compose file can change its shape.

/** The override's name in `<dataDir>/sites/<siteId>/compose/`. */
export const LOOPBACK_OVERRIDE = 'loopback.override.yaml';

const LOOPBACK_IP = '127.0.0.1';

/** A port Compose would publish beyond loopback. */
export interface ExposedPort {
  service: string;
  hostIp: string;
  published: string;
  target: number;
}

export interface LoopbackPlan {
  loopbackOnly: SiteServices['loopbackOnly'];
  /** What the compose file publishes beyond loopback, as written. */
  exposed: ExposedPort[];
  /**
   * The services on the host's own network (`network_mode: host`): whatever they listen on, other computers can reach,
   * and no override moves it (review of #265). Any of them makes loopbackOnly `unsupported`.
   */
  hostNetwork: string[];
  /** The override file's text when there are ports to move and this Compose can; else null. */
  text: string | null;
}

const onLoopback = (port: ComposePort) => port.hostIp !== null && isLoopback(port.hostIp);

/** A port as the override publishes it: on its own loopback address, else on 127.0.0.1. */
function moved(port: ComposePort): Record<string, unknown> {
  return {
    target: port.target,
    ...(port.published === '' ? {} : { published: port.published }),
    ...(port.protocol === null ? {} : { protocol: port.protocol }),
    ...(port.mode === null ? {} : { mode: port.mode }),
    host_ip: onLoopback(port) ? port.hostIp : LOOPBACK_IP,
  };
}

/** Whether the services' ports need moving, whether this Compose can, and the override that does it. */
export function loopbackPlan(services: readonly ComposeService[], version: string | null): LoopbackPlan {
  const hostNetwork = services.filter((service) => service.networkMode === 'host').map((s) => s.name);
  const withPorts = services.filter((service) => service.networkMode !== 'host');
  const exposed = withPorts.flatMap((service) =>
    service.ports
      .filter((port) => !onLoopback(port))
      .map((port) => ({
        service: service.name,
        hostIp: port.hostIp ?? '0.0.0.0',
        published: port.published,
        target: port.target,
      })),
  );
  const lan = hostNetwork.length > 0;
  if (exposed.length === 0)
    return { loopbackOnly: lan ? 'unsupported' : 'notNeeded', exposed, hostNetwork, text: null };
  if (!supportsOverride(version)) return { loopbackOnly: 'unsupported', exposed, hostNetwork, text: null };
  // `!override` replaces a service's whole list, so a service keeps its loopback ports in it too.
  const lines = withPorts
    .filter((service) => service.ports.some((port) => !onLoopback(port)))
    .flatMap((service) => [
      `  ${JSON.stringify(service.name)}:`,
      `    ports: !override ${JSON.stringify(service.ports.map(moved))}`,
    ]);
  const header =
    '# Moves every published port to 127.0.0.1: written before each start, never edited by hand.';
  return {
    loopbackOnly: lan ? 'unsupported' : 'enforced',
    exposed,
    hostNetwork,
    text: [header, 'services:', ...lines, ''].join('\n'),
  };
}
