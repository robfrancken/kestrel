import {
  SERVICE_LOG_BYTES,
  type SiteService,
  type SiteServiceNative,
  type SiteServicePort,
  type SiteServices,
  type SitesProjectSection,
} from '@suite/contracts';
import { isLoopback } from '@suite/egress';

import type { ComposeContainer, ComposeService } from '#core/containers/compose';
import type { ContainerRuntime } from '#core/containers/runtime';
import type { ComposeSource } from './detect';
import { cutUtf8 } from '#core/util/utf8';
import type { LoopbackPlan } from './override';

// Plan §3.4: a site's services as sites.services.* answer them, from one look at the runtime, the compose file, what
// `config` listed (names, images, ports) and what `ps` says runs, and a log read's lines. Pure: the commands are
// service.ts's.

export interface ServicesLook {
  runtime: ContainerRuntime;
  source: ComposeSource | null;
  section: SitesProjectSection | null;
  /** The services {brand} lists and acts on: config's, less a Sail app. */
  services: ComposeService[];
  containers: ComposeContainer[];
  /** For every service of the file, a Sail app's too. */
  plan: LoopbackPlan;
  /** Phase 3 (§3.3): the native instances the site's `.env` points at. */
  native?: SiteServiceNative[];
}

function stateOf(container: ComposeContainer | undefined): SiteService['state'] {
  switch (container?.state) {
    case undefined:
      return 'stopped';
    case 'running':
      return 'running';
    case 'created':
    case 'restarting':
      return 'starting';
    case 'exited':
    case 'dead':
      return container.exitCode === 0 ? 'stopped' : 'exited';
    default:
      return 'unknown';
  }
}

const HEALTH = new Set(['healthy', 'unhealthy', 'starting']);

/** A running container's ports as published; else the compose file's, as they will be. */
function portsOf(service: ComposeService, container: ComposeContainer | undefined, plan: LoopbackPlan) {
  const ports: SiteServicePort[] = [];
  const add = (hostIp: string, published: number, target: number) => {
    if (!ports.some((port) => port.published === published && port.target === target))
      ports.push({ hostIp: hostIp.slice(0, 64), published, target, loopback: isLoopback(hostIp) });
  };
  if (container?.state === 'running' && container.publishers.length > 0)
    for (const publisher of container.publishers) add(publisher.url, publisher.published, publisher.target);
  else
    for (const port of service.ports) {
      const published = /^\d+$/.test(port.published) ? Number(port.published) : 0;
      if (published < 1 || published > 65_535) continue;
      const hostIp = port.hostIp ?? '0.0.0.0';
      // The override moves what isn't on loopback to 127.0.0.1.
      add(plan.text !== null && !isLoopback(hostIp) ? '127.0.0.1' : hostIp, published, port.target);
    }
  return ports.slice(0, 32);
}

/** The answer: `startedHere` names what {brand} started this session. */
export function servicesView(look: ServicesLook, startedHere: ReadonlySet<string>): SiteServices {
  const { runtime, source, section, plan } = look;
  const wanted = section?.services?.start;
  return {
    runtime: { tool: runtime.tool, state: runtime.state, version: runtime.version },
    source:
      source === null
        ? { kind: 'none', file: null, sail: false }
        : { kind: source.kind, file: source.shown, sail: source.sail },
    services: look.services.map((service) => {
      const containers = look.containers.filter((container) => container.service === service.name);
      const container = containers.find((candidate) => candidate.state === 'running') ?? containers[0];
      return {
        name: service.name,
        image: service.image?.slice(0, 512) ?? null,
        state: stateOf(container),
        health: HEALTH.has(container?.health ?? '') ? (container!.health as SiteService['health']) : null,
        ports: portsOf(service, container, plan),
        wanted: wanted === undefined || wanted.includes(service.name),
        startedHere: startedHere.has(service.name),
      };
    }),
    loopbackOnly: plan.loopbackOnly,
    native: look.native ?? [],
    // 2.80.0: a generated file's UIs left outside the router; empty until the core moves them behind it.
    exposedUis: [],
  };
}

const LOG_LINE_BYTES = 8 * 1024;

/** `compose logs` output as lines of at most 8 KB, at most SERVICE_LOG_BYTES in all: the newest kept. */
export function logLines(stdout: string): { lines: string[]; truncated: boolean } {
  const all = stdout.split(/\r?\n/);
  if (all.at(-1) === '') all.pop();
  let truncated = false;
  let bytes = 0;
  const lines: string[] = [];
  for (const line of all.reverse()) {
    const cut = cutUtf8(line, LOG_LINE_BYTES);
    const size = Buffer.byteLength(cut);
    if (bytes + size > SERVICE_LOG_BYTES) {
      truncated = true;
      break;
    }
    if (cut !== line) truncated = true;
    bytes += size;
    lines.push(cut);
  }
  return { lines: lines.reverse(), truncated };
}
