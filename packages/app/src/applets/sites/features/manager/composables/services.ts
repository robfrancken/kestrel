import type { SiteService, SiteServicePort, SiteServices } from '@suite/contracts';

import type { Tone } from './view';

// The Services tab's rules (local sites design §8, plan §3.4) as plain functions: what Start all starts, the ports
// other computers could reach when this Compose can't keep them on loopback, the .env lines to copy, and when Add
// services applies.

/** The wanted services that aren't running: what Start all starts. */
export const startable = (services: SiteServices): string[] =>
  services.services.filter((service) => service.wanted && !isUp(service)).map((service) => service.name);

export const isUp = (service: SiteService): boolean =>
  service.state === 'running' || service.state === 'starting';

export function serviceTone(service: SiteService): Tone {
  if (service.health === 'unhealthy' || service.state === 'exited') return 'danger';
  if (service.state === 'starting' || service.health === 'starting') return 'warning';
  return service.state === 'running' ? 'success' : 'neutral';
}

/** Published ports not on loopback, of the services named (default: every one). */
export function exposedPorts(
  services: SiteServices,
  names?: readonly string[],
): { service: string; port: SiteServicePort }[] {
  return services.services
    .filter((service) => names === undefined || names.includes(service.name))
    .flatMap((service) =>
      service.ports.filter((port) => !port.loopback).map((port) => ({ service: service.name, port })),
    );
}

/** A start needs the user's yes first (allowLan): this Compose can't move the ports to 127.0.0.1 (Q1). */
export const needsLanConfirm = (services: SiteServices, names?: readonly string[]): boolean =>
  services.loopbackOnly === 'unsupported' && exposedPorts(services, names).length > 0;

/** `.env` lines as the user pastes them: KEY=value, a value with anything but plain characters in double quotes. */
export const envText = (lines: readonly { key: string; value: string }[]): string =>
  lines
    .map(({ key, value }) => `${key}=${/^[\w.:/@-]*$/.test(value) ? value : JSON.stringify(value)}`)
    .join('\n');

/** {brand} writes its own compose file only for a site whose project has none (or has {brand}'s already). */
export const canAddServices = (services: SiteServices): boolean =>
  services.runtime.state === 'ready' &&
  (services.source.kind === 'none' || services.source.kind === 'generated');

/** What a service is, by its name or image (UI design pass v2, board OutServices): its card's icon and colour. */
export type ServiceKind = 'database' | 'cache' | 'mail' | 'search' | 'other';
export function serviceKind(name: string): ServiceKind {
  const n = name.toLowerCase();
  if (/mysql|maria|postgres|pgsql|mongo|sqlserver|mssql/.test(n)) return 'database';
  if (/redis|valkey|memcache|keydb/.test(n)) return 'cache';
  if (/mail|smtp/.test(n)) return 'mail';
  if (/meili|elastic|typesense|opensearch|solr/.test(n)) return 'search';
  return 'other';
}
