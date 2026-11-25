import type { SiteService, SiteServicePort, SiteServices } from '@suite/contracts';

import type { Tone } from './view';

// The Services tab's rules (local sites design §8, plan §3.4) as plain functions: what Start all starts, the ports
// other computers could reach when this Compose can't keep them on loopback, and when Add services applies. The .env
// lines' text is the contract's serviceEnvText (copy-env.ts copies them).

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

/**
 * {brand} writes its own compose file only for a site whose project has none (or has {brand}'s already). A site with
 * none never asks the container runtime (hunt 7 S1), so Add services is offered and checks it when the user adds.
 */
export const canAddServices = (services: SiteServices): boolean =>
  services.source.kind === 'none' ||
  (services.source.kind === 'generated' && services.runtime.state === 'ready');

/** The services' runtime was asked: only for a site with a compose file (hunt 7 S1). */
export const runtimeAsked = (services: SiteServices): boolean => services.source.kind !== 'none';
