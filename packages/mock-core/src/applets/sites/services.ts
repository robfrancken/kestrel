import { withBrand } from '@suite/brand';
import {
  suiteError,
  type ContainerRuntimeState,
  type ServiceKind,
  type SiteService,
  type SiteServiceExposedUi,
  type SiteServices,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { FAKE_COMPOSE, GENERATED_SERVICES, SERVICE_LOG_LINES, type FakeComposeService } from './fixtures';
import { nativeOf, s3EnvLines } from './native';
import {
  approvalContextOf,
  mainOf,
  recipeOf,
  siteRecord,
  sitesError,
  sitesOf,
  siteView,
  type SiteRecord,
} from './store';

// A site's services in the mock (local sites design §8): the fake folders' compose files, or {brand}'s generated one,
// run by a container runtime the scenario says is there (`sites-nodocker`: none). Services belong to the main site;
// published ports come out on 127.0.0.1, as the core's override file makes them.

/** The user's container runtime, as the scenario has it. */
function runtimeState(mock: MockState): ContainerRuntimeState {
  const state = mock.scenario.sitesDocker ?? 'ready';
  return state === 'notInstalled'
    ? { tool: null, state, version: null }
    : { tool: 'docker', state, version: '2.29.7' };
}

interface Compose {
  kind: SiteServices['source']['kind'];
  file: string | null;
  sail: boolean;
  services: FakeComposeService[];
}

/** The compose file that describes the main site's services: the recipe's, the folder's, {brand}'s, or none. */
function composeOf(mock: MockState, main: SiteRecord): Compose {
  const recipe = recipeOf(mock, main).section?.services?.compose;
  const own = FAKE_COMPOSE[main.rootPath];
  if (own)
    return {
      kind: recipe ? 'recipe' : 'project',
      file: recipe ?? own.file,
      sail: own.sail,
      services: [...own.services],
    };
  const generated = sitesOf(mock).generated.get(main.id);
  if (generated?.length)
    return {
      kind: 'generated',
      file: 'compose.yaml',
      sail: false,
      services: generated.map(({ kind, image, ports }) => ({ name: kind, image, ports })),
    };
  return { kind: 'none', file: null, sail: false, services: [] };
}

function statesOf(
  mock: MockState,
  mainId: string,
): Map<string, { state: 'running' | 'stopped'; startedHere: boolean }> {
  const all = sitesOf(mock).services;
  let states = all.get(mainId);
  if (!states) {
    states = new Map();
    all.set(mainId, states);
  }
  return states;
}

/**
 * 2.80.0: the web UIs of a generated file the user edited, which the core leaves published straight from Docker rather
 * than rewriting the file. Any other generated UI is behind the router.
 */
function exposedUis(mock: MockState, main: SiteRecord, compose: Compose): SiteServiceExposedUi[] {
  if (compose.kind !== 'generated' || !sitesOf(mock).editedGenerated.has(main.id)) return [];
  return compose.services.flatMap((service) => {
    const ui = GENERATED_SERVICES[service.name as ServiceKind]?.ui;
    const port = service.ports.find((candidate) => candidate.target === ui);
    return port === undefined ? [] : [{ service: service.name, port: port.published }];
  });
}

/** sites.services.list: a missing runtime is a state in the answer, never a rejection. */
export function listServices(mock: MockState, siteId: string): SiteServices {
  const main = mainOf(mock, siteRecord(mock, siteId));
  const runtime = runtimeState(mock);
  const compose = composeOf(mock, main);
  const wanted = recipeOf(mock, main).section?.services?.start;
  const states = statesOf(mock, main.id);
  const services: SiteService[] =
    runtime.state !== 'ready'
      ? []
      : compose.services.map((service) => ({
          name: service.name,
          image: service.image,
          state: states.get(service.name)?.state ?? 'stopped',
          health: null,
          ports: service.ports.map((port) => ({ hostIp: '127.0.0.1', ...port, loopback: true })),
          wanted: wanted === undefined || wanted.includes(service.name),
          startedHere: states.get(service.name)?.startedHere ?? false,
        }));
  return {
    runtime,
    source: { kind: compose.kind, file: compose.file, sail: compose.sail },
    services,
    // A project's compose file publishes on every interface; {brand}'s override moves it to 127.0.0.1.
    loopbackOnly: compose.kind === 'recipe' || compose.kind === 'project' ? 'enforced' : 'notNeeded',
    native: nativeOf(mock, main.id),
    exposedUis: exposedUis(mock, main, compose),
  };
}

/** TOOL_NOT_FOUND or IO_ERROR unless a container runtime with Compose answers. */
function requireRuntime(mock: MockState): void {
  const runtime = runtimeState(mock);
  if (runtime.state === 'notInstalled' || runtime.state === 'noCompose')
    throw sitesError(
      'TOOL_NOT_FOUND',
      'No Docker or Podman with Compose was found',
      'containerRuntimeNotFound',
      withBrand('Install Docker, OrbStack, Colima or Podman: {brand} uses your own and never installs one.'),
    );
  if (runtime.state === 'daemonDown')
    throw sitesError('IO_ERROR', 'Docker is installed, but its engine isn’t running', 'containerRuntimeDown');
}

/** What a start or stop acts on: the names given (each one the compose file's), else every one wanted. */
function namesFor(
  mock: MockState,
  siteId: string,
  names: readonly string[] | undefined,
  verb: 'start' | 'stop',
) {
  requireRuntime(mock);
  const listed = listServices(mock, siteId);
  if (listed.source.kind === 'none')
    throw sitesError('INVALID_INPUT', 'This site has no compose file', 'noComposeFile');
  for (const name of names ?? [])
    if (!listed.services.some((service) => service.name === name))
      throw sitesError('INVALID_INPUT', `The compose file has no service ${name}`, 'unknownService');
  return (
    names ??
    listed.services.filter((service) => verb === 'stop' || service.wanted).map((service) => service.name)
  );
}

/** sites.services.start: asks the `execute` rung (allow on local), then the services run. */
export async function startServices(
  mock: MockState,
  siteId: string,
  names: readonly string[] | undefined,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<SiteServices> {
  const record = siteRecord(mock, siteId);
  const chosen = namesFor(mock, siteId, names, 'start');
  await requireApproval(
    mock,
    {
      applet: 'sites',
      riskClass: 'execute',
      target: record.name,
      context: approvalContextOf(record),
      summary: `Start ${chosen.join(', ')} for ${record.name}`,
    },
    origin,
    signal,
  );
  const states = statesOf(mock, mainOf(mock, record).id);
  for (const name of chosen) states.set(name, { state: 'running', startedHere: true });
  return listServices(mock, siteId);
}

export function stopServices(
  mock: MockState,
  siteId: string,
  names: readonly string[] | undefined,
): SiteServices {
  const states = statesOf(mock, mainOf(mock, siteRecord(mock, siteId)).id);
  for (const name of namesFor(mock, siteId, names, 'stop'))
    states.set(name, { state: 'stopped', startedHere: false });
  return listServices(mock, siteId);
}

/** The `.env` lines a generated service needs: never a password (it has none). */
function envLines(kind: ServiceKind, port: number, database: string): { key: string; value: string }[] {
  switch (kind) {
    case 'mysql':
      return [
        { key: 'DB_CONNECTION', value: 'mysql' },
        { key: 'DB_HOST', value: '127.0.0.1' },
        { key: 'DB_PORT', value: String(port) },
        { key: 'DB_DATABASE', value: database },
        { key: 'DB_USERNAME', value: 'root' },
        { key: 'DB_PASSWORD', value: '' },
      ];
    case 'postgres':
      return [
        { key: 'DB_CONNECTION', value: 'pgsql' },
        { key: 'DB_HOST', value: '127.0.0.1' },
        { key: 'DB_PORT', value: String(port) },
        { key: 'DB_DATABASE', value: database },
        { key: 'DB_USERNAME', value: 'postgres' },
        { key: 'DB_PASSWORD', value: '' },
      ];
    case 'redis':
      return [
        { key: 'REDIS_HOST', value: '127.0.0.1' },
        { key: 'REDIS_PORT', value: String(port) },
      ];
    case 'mailpit':
      return [
        { key: 'MAIL_MAILER', value: 'smtp' },
        { key: 'MAIL_HOST', value: '127.0.0.1' },
        { key: 'MAIL_PORT', value: String(port) },
      ];
    case 's3':
      return s3EnvLines(port);
  }
}

/** sites.services.add: {brand}'s own compose file for a site whose project has none; host ports move past busy ones. */
export function addServices(
  mock: MockState,
  siteId: string,
  kinds: readonly ServiceKind[],
): { services: SiteServices; env: { key: string; value: string }[] } {
  const record = siteRecord(mock, siteId);
  const main = mainOf(mock, record);
  requireRuntime(mock);
  if (FAKE_COMPOSE[main.rootPath])
    throw suiteError('INVALID_INPUT', `${main.name}’s project has its own compose file: add services there`);
  const generated = sitesOf(mock).generated.get(main.id) ?? [];
  const taken = new Set<number>(generated.flatMap((service) => service.ports.map((port) => port.published)));
  const router = mock.settings['sites.routerPort'];
  const base = mock.settings['sites.basePort'];
  const free = (from: number): number => {
    let port = from;
    while (taken.has(port) || port === router || (port >= base && port < base + 800)) port += 1;
    taken.add(port);
    return port;
  };
  const database = siteView(mock, main).slug.replace(/-/g, '_');
  const env: { key: string; value: string }[] = [];
  for (const kind of kinds) {
    if (generated.some((service) => service.kind === kind)) continue;
    const { image, targets } = GENERATED_SERVICES[kind];
    const ports = targets.map((target) => ({ published: free(target), target }));
    generated.push({ kind, image, ports });
    env.push(...envLines(kind, ports[0]?.published ?? 0, database));
  }
  sitesOf(mock).generated.set(main.id, generated);
  return { services: listServices(mock, siteId), env };
}

/** sites.services.logs: one read of the last lines; container output is never kept. */
export function serviceLogs(
  mock: MockState,
  siteId: string,
  service: string,
  tail: number | undefined,
): { lines: string[]; truncated: boolean } {
  const listed = listServices(mock, siteId);
  if (!listed.services.some((candidate) => candidate.name === service))
    throw sitesError('INVALID_INPUT', `There is no service ${service}`, 'unknownService');
  const lines = [...(SERVICE_LOG_LINES[service] ?? [`${service} is running`])];
  const limit = tail ?? lines.length;
  return { lines: lines.slice(-limit), truncated: lines.length > limit };
}
