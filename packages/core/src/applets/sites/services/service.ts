import { chmod, mkdir } from 'node:fs/promises';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import {
  ComposeServiceSchema,
  isSecretKeyName,
  isSuiteError,
  MAX_EXPOSED_UIS,
  MAX_SITE_SERVICES,
  SERVICE_KINDS,
  suiteError,
  type ContainerTool,
  type RiskClass,
  type ServiceEnvLine,
  type ServiceKind,
  type Settings,
  type SiteServiceExposedUi,
  type SiteServiceNative,
  type SiteServices,
  type SitesProjectSection,
} from '@suite/contracts';
import type { LocalUiRoute } from '@suite/egress';
import type { OriginPort } from '@suite/rpc';

import {
  composeBase,
  MAX_COMPOSE_BYTES,
  parseConfig,
  parsePs,
  resolvesInside,
  type ComposeContainer,
  type ComposeService,
} from '#core/containers/compose';
import {
  containerBinary,
  containerEnv,
  containerTool,
  runCommand,
  type ContainerRuntime,
  type RunCommand,
} from '#core/containers/runtime';
import { readTextNoFollow } from '#core/files/read';
import { parseEnv } from '#core/projects/detect';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import { redact } from '#core/server/logger';
import type { CoreServices, Logger } from '#core/services';
import type { SiteRecord } from '#core/store/types';
import { writeAtomically } from '#core/util/atomic-write';
import { spawn } from '#core/util/host';
import { redactTexts } from '#core/util/redact';
import { cutUtf8 } from '#core/util/utf8';
import { localUisOf } from '../local-uis';
import { localS3KeysOf, type LocalS3KeyStore } from '../native/s3-keys';
import { nativeServiceOf } from '../native/service';
import { LOOPBACK_PURPOSE, loopbackProbe, type PortProbe } from '../ports';
import { projectSitesSection } from '../recipe/section';
import { approvalContext } from '../records';
import { sitesError } from '../view';
import { composeFileOf, GENERATED_COMPOSE, sailApps, type ComposeSource } from './detect';
import {
  behindRouter,
  databaseName,
  describeGenerated,
  generatedEnvLines,
  everyGenerated,
  generatedCompose,
  generatedPorts,
  generatedUiRoutes,
  keysOf,
  newServices,
  readGenerated,
  uiTargetOf,
  untouchedGenerated,
  type GeneratedService,
  type PortOptions,
} from './generate';
import { LOOPBACK_OVERRIDE, loopbackPlan } from './override';
import { logLines, servicesView, type ServicesLook } from './view';

// Local sites design §8 and plan §3.4 (WP 13.10a, SITES-12): a site's services through the user's own Compose. They
// belong to the main site (a branch site uses its main site's, plan §2 choice 7). Every command is argv; a service is
// checked against the compose file's own list before anything runs; `up` takes {brand}'s loopback override as a second
// `-f`. What `config` prints holds values interpolated from .env, so it is parsed in memory and never returned or
// logged, and the few values that reach the panel are port numbers, addresses and redacted image names; a failure
// shows the window its last 20 lines, redacted, and nothing else keeps them. Logs are one-shot reads. `config` reads
// no env file before its path is checked, and `up` runs only the bytes the check and the box saw (review of #265).
// Quitting stops only what {brand} started this session, and only with sites.stopOnQuit. A folder without a compose
// file can add services to {brand}'s own (WP 13.10b, generate.ts), after a box that names the database.

export interface ServicesDeps {
  dataDir: string;
  /** The site asked about and its main site, whose services they are; NOT_FOUND for an unknown id. */
  sites(siteId: string): { site: SiteRecord; main: SiteRecord };
  /** The main site's recipe: its Project file's `sites` section, or null. */
  section(main: SiteRecord): Promise<SitesProjectSection | null>;
  settings(): Pick<
    Settings,
    'sites.containerRuntime' | 'sites.stopOnQuit' | 'sites.basePort' | 'sites.routerPort'
  >;
  locate(tool: ContainerTool): string | null;
  run: RunCommand;
  /** Starts a command that outlives the core, without waiting for it. */
  detached(file: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }): void;
  /** The ladder's rung of `riskClass` for the site. */
  approve(
    site: SiteRecord,
    riskClass: RiskClass,
    summary: string,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<void>;
  /** True when a loopback port is free. */
  probe: PortProbe;
  /** Phase 3 (§3.3): the native instances the site's `.env` points at, for its Services tab. */
  native?(site: SiteRecord): Promise<SiteServiceNative[]>;
  /** B8 (WP 13.25): this computer's S3 key pair, made the first time S3 storage is set up. */
  s3Keys: Pick<LocalS3KeyStore, 'ensure'>;
  /** #886's follow-up: the router's routes to the generated web UIs whose containers run, each time they change. */
  uis?(routes: LocalUiRoute[]): void;
  logger: Pick<Logger, 'warn'>;
  now(): number;
  platform: NodeJS.Platform;
}

export interface SitesServices {
  list(siteId: string): Promise<SiteServices>;
  start(
    siteId: string,
    names: readonly string[] | undefined,
    allowLan: boolean,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<SiteServices>;
  stop(siteId: string, names: readonly string[] | undefined): Promise<SiteServices>;
  /** One-shot `compose logs --tail`: the lines stay in the window that asked. */
  logs(siteId: string, service: string, tail: number): Promise<{ lines: string[]; truncated: boolean }>;
  /** Adds `kinds` to {brand}'s own compose file: the services after, and the new services' .env lines to copy. */
  add(
    siteId: string,
    kinds: readonly ServiceKind[],
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<{ services: SiteServices; env: ServiceEnvLine[] }>;
  /** The core is closing: with sites.stopOnQuit, stops what was started here. */
  close(): void;
}

/**
 * How long a probe's answer stands: 30 s, doubled each time the probe answers the same, at most 2 min (hunt 7 S1: no
 * `docker info` every 5 s). A user's action, or a Compose command that fails, asks again at once.
 */
const RUNTIME_TTL_MS = 30_000;
const RUNTIME_TTL_MAX_MS = 120_000;
/** What a site without a compose file reports before anything was probed: it never asks Docker or Podman itself. */
const NOT_PROBED: ContainerRuntime = { tool: null, state: 'notInstalled', version: null, binary: null };

const sameRuntime = (a: ContainerRuntime, b: ContainerRuntime): boolean =>
  a.tool === b.tool && a.state === b.state && a.version === b.version && a.binary === b.binary;
const TIMEOUT_MS = { inspect: 15_000, up: 10 * 60_000, stop: 60_000, logs: 15_000 };
/** `--tail` lines of up to 8 KB each, with their timestamps. */
const LOGS_BUFFER = 20 * 1024 * 1024;
const FAILURE_LINES = 20;
const FAILURE_BYTES = 4096;

const ENV_KEY = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm;
/** `config`'s flag that leaves env files unread (Compose 2.2x): looked for in `config --help`, once per binary. */
const NO_ENV_RESOLUTION = '--no-env-resolution';

/**
 * The values Compose may interpolate that are secret by name: the site's `.env` keys and the environment it runs
 * with. Its errors, and the model `config` prints, can hold them.
 */
async function secretsOf(root: string, env: NodeJS.ProcessEnv): Promise<string[]> {
  const fromEnv = Object.entries(env).flatMap(([key, value]) =>
    value !== undefined && isSecretKeyName(key) ? [value] : [],
  );
  const text = await readTextNoFollow(path.join(root, '.env'), 1024 * 1024);
  if (text === null) return fromEnv;
  const keys = [...text.matchAll(ENV_KEY)].map((match) => match[1]!).filter(isSecretKeyName);
  return [...fromEnv, ...Object.values(parseEnv(text, keys)).filter((value) => value !== undefined)];
}

/**
 * A failed command's last lines, for the window that asked and never for a log: capped, with URL credentials and the
 * secrets Compose may have interpolated redacted.
 */
async function failure(
  verb: string,
  output: { code: number | null; stderr: string },
  root: string,
  env: NodeJS.ProcessEnv,
) {
  const lines = output.stderr
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(-FAILURE_LINES);
  const text = redactTexts(String(redact(lines.join('\n'))), await secretsOf(root, env));
  return suiteError('IO_ERROR', `Compose could not ${verb} (exit ${output.code ?? 'by signal'})`, {
    detail: cutUtf8(text, FAILURE_BYTES),
  });
}

/** TOOL_NOT_FOUND or IO_ERROR unless a container runtime with Compose answers. */
function requireReady(runtime: ContainerRuntime): string {
  if (runtime.state === 'ready' && runtime.binary !== null) return runtime.binary;
  if (runtime.state === 'daemonDown')
    throw sitesError(
      'IO_ERROR',
      `${runtime.tool === 'podman' ? 'Podman' : 'Docker'} is installed, but its engine isn’t running`,
      'containerRuntimeDown',
      'Start Docker Desktop, OrbStack, Colima or the Podman machine, then try again.',
    );
  throw sitesError(
    'TOOL_NOT_FOUND',
    'No Docker or Podman with Compose was found',
    'containerRuntimeNotFound',
    withBrand('Install Docker, OrbStack, Colima or Podman: {brand} uses your own and never installs one.'),
  );
}

/** Where a running service started here is stopped from on quit. */
interface Started {
  binary: string;
  base: string[];
  cwd: string;
  names: Set<string>;
}

/** One look at a main site's services, with what acting on them needs. */
interface Inspection extends ServicesLook {
  site: SiteRecord;
  main: SiteRecord;
  /** The command line before its subcommand, without the override. */
  base: string[];
  /** Every service of the file, a Sail app's too: what `depends_on` can name. */
  all: ComposeService[];
  /** The generated file's services, when it is the site's compose file. */
  generated?: GeneratedService[];
}

/** The site's own Compose project name: from its id, never the file's `name:` or the folder's (review of #265). */
const projectName = (main: SiteRecord): string =>
  `sites-${main.id.toLowerCase().replace(/[^a-z0-9_-]/g, '')}`;

/** `names` and every service they depend on, transitively: what `up -d <names>` starts. */
function withDependencies(all: readonly ComposeService[], names: readonly string[]): string[] {
  const found = new Set<string>();
  const visit = (name: string): void => {
    if (found.has(name)) return;
    found.add(name);
    for (const next of all.find((service) => service.name === name)?.dependsOn ?? []) visit(next);
  };
  for (const name of names) visit(name);
  return [...found];
}

export function sitesServices(deps: ServicesDeps): SitesServices {
  const started = new Map<string, Started>();
  let cached: { setting: string; runtime: ContainerRuntime; at: number; ttl: number } | null = null;
  const configFlags = new Map<string, Promise<string[]>>();

  /** The container runtime: the last probe's answer while it stands, else (or `fresh`, for a user's action) a probe. */
  async function runtimeNow(fresh = false): Promise<ContainerRuntime> {
    const setting = deps.settings()['sites.containerRuntime'];
    const last = cached?.setting === setting ? cached : null;
    if (!fresh && last !== null && deps.now() - last.at < last.ttl) return last.runtime;
    const runtime = await containerTool(setting, (tool) => deps.locate(tool), deps.run);
    const same = last !== null && sameRuntime(last.runtime, runtime);
    cached = {
      setting,
      runtime,
      at: deps.now(),
      ttl: same ? Math.min(last.ttl * 2, RUNTIME_TTL_MAX_MS) : RUNTIME_TTL_MS,
    };
    return runtime;
  }

  /** The last probe's answer, whatever its age, without probing: what a site without a compose file reports. */
  const runtimeKnown = (): ContainerRuntime =>
    cached?.setting === deps.settings()['sites.containerRuntime'] ? cached.runtime : NOT_PROBED;

  const composeDir = (main: SiteRecord) => path.join(deps.dataDir, 'sites', main.id, 'compose');
  const envOf = (binary: string) => containerEnv(binary, deps.platform);
  const options = (binary: string, cwd: string, timeoutMs: number) => ({
    cwd,
    timeoutMs,
    env: envOf(binary),
  });
  const failed = (
    verb: string,
    output: { code: number | null; stderr: string },
    root: string,
    binary: string,
  ) => {
    // The runtime may have changed under Compose (its engine stopped): the next answer probes again.
    cached = null;
    return failure(verb, output, root, envOf(binary));
  };

  /** `--no-env-resolution` where this Compose has it; [] where it doesn't (then a file naming env_file is refused). */
  function noEnvResolution(binary: string): Promise<string[]> {
    let flags = configFlags.get(binary);
    if (!flags) {
      flags = deps
        .run(binary, ['compose', 'config', '--help'], { timeoutMs: TIMEOUT_MS.inspect, env: envOf(binary) })
        .then((help) =>
          help.code === 0 && help.stdout.includes(NO_ENV_RESOLUTION) ? [NO_ENV_RESOLUTION] : [],
        );
      configFlags.set(binary, flags);
    }
    return flags;
  }

  const refusedFile = (source: ComposeSource, why: string) =>
    sitesError(
      'INVALID_INPUT',
      `The compose file ${source.shown} ${why}`,
      'noComposeFile',
      'Services use a regular compose file inside the site folder.',
    );

  async function ps(
    binary: string,
    inspection: Pick<Inspection, 'base' | 'main'>,
  ): Promise<ComposeContainer[]> {
    const output = await deps.run(
      binary,
      [...inspection.base, 'ps', '--all', '--format', 'json'],
      options(binary, inspection.main.rootPath, TIMEOUT_MS.inspect),
    );
    if (output.code !== 0)
      throw await failed('list the containers', output, inspection.main.rootPath, binary);
    const containers = parsePs(output.stdout);
    if (containers === null)
      throw suiteError('IO_ERROR', 'Compose listed its containers in a form this version can’t read');
    return containers;
  }

  /** The site's services as Compose sees them. `fresh` probes the runtime (a user's action) rather than reuse it. */
  async function inspect(siteId: string, fresh = false): Promise<Inspection> {
    const { site, main } = deps.sites(siteId);
    const section = await deps.section(main);
    const source = await composeFileOf(main.rootPath, section, composeDir(main));
    // A site without a compose file needs no container runtime, so it never asks one (hunt 7 S1).
    const runtime = source === null ? runtimeKnown() : await runtimeNow(fresh);
    const base = source === null ? [] : composeBase(projectName(main), main.rootPath, [source.file]);
    const empty = { services: [], all: [], containers: [], plan: loopbackPlan([], runtime.version) };
    if (source === null || runtime.state !== 'ready' || runtime.binary === null)
      return { site, main, runtime, source, section, base, ...empty };
    const binary = runtime.binary;
    const flags = await noEnvResolution(binary);
    if (source.envFiles && flags.length === 0)
      throw refusedFile(source, 'names env_file:, which this Compose reads before its path can be checked');
    const config = await deps.run(
      binary,
      [...base, 'config', '--format', 'json', ...flags],
      options(binary, main.rootPath, TIMEOUT_MS.inspect),
    );
    if (config.code !== 0) throw await failed('read the compose file', config, main.rootPath, binary);
    const parsed = parseConfig(config.stdout);
    if (parsed === null) throw suiteError('IO_ERROR', 'Compose printed a model this version can’t read');
    for (const service of parsed)
      for (const file of service.envFiles)
        if (!(await resolvesInside(main.rootPath, file)))
          throw refusedFile(source, `gives ${service.name.slice(0, 64)} an env_file outside the site folder`);
    // Compose filled in the user's environment: an image name can carry a token.
    const secrets = await secretsOf(main.rootPath, envOf(binary));
    const all = parsed.map((service) => ({
      ...service,
      image: service.image === null ? null : redactTexts(service.image, secrets),
    }));
    const apps = source.sail ? sailApps(all, main.rootPath) : [];
    const services = all
      .filter(
        (service) => !apps.includes(service.name) && ComposeServiceSchema.safeParse(service.name).success,
      )
      .slice(0, MAX_SITE_SERVICES);
    const containers = await ps(binary, { base, main });
    const plan = loopbackPlan(all, runtime.version);
    const native = (await deps.native?.(site)) ?? [];
    const generated = source.kind === 'generated' ? await generatedLook(source.file, services) : {};
    return {
      site,
      main,
      runtime,
      source,
      section,
      services,
      all,
      containers,
      plan,
      base,
      native,
      ...generated,
    };
  }

  /**
   * #886's follow-up, for the panel: the generated file's services, its hidden web UI ports to show as the router's,
   * and the UIs a file the user edited still publishes straight from Docker, as `config` read them.
   */
  async function generatedLook(
    file: string,
    services: readonly ComposeService[],
  ): Promise<Pick<Inspection, 'generated' | 'routed' | 'exposedUis'>> {
    const text = (await readTextNoFollow(file, MAX_COMPOSE_BYTES)) ?? '';
    const generated = readGenerated(text);
    const routed = new Map(
      generated.flatMap((service) =>
        service.ports.flatMap((port) =>
          port.router === undefined ? [] : [[port.published, port.router] as const],
        ),
      ),
    );
    if (untouchedGenerated(text)) return { generated, routed };
    const exposedUis: SiteServiceExposedUi[] = services.flatMap((service) =>
      service.ports.flatMap((port) => {
        const published = /^\d+$/.test(port.published) ? Number(port.published) : 0;
        const exposed =
          port.target === uiTargetOf(service.name) &&
          published >= 1 &&
          published <= 65_535 &&
          !routed.has(published);
        return exposed ? [{ service: service.name, port: published }] : [];
      }),
    );
    return { generated, routed, exposedUis: exposedUis.slice(0, MAX_EXPOSED_UIS) };
  }

  /** #886's follow-up: each site's routes to its generated web UIs whose containers run, as last seen. */
  const uiRoutes = new Map<string, LocalUiRoute[]>();

  function noteUis(inspection: Inspection): void {
    const running = new Set(
      inspection.containers.filter((container) => container.state === 'running').map((c) => c.service),
    );
    const services = (inspection.generated ?? []).filter((service) => running.has(service.kind));
    const routes = generatedUiRoutes(new Map([[inspection.main.id, services]]));
    if (JSON.stringify(routes) === JSON.stringify(uiRoutes.get(inspection.main.id) ?? [])) return;
    uiRoutes.set(inspection.main.id, routes);
    deps.uis?.([...uiRoutes.values()].flat());
  }

  /** The answer, after noting which generated web UIs run. */
  const view = (inspection: Inspection) => {
    noteUis(inspection);
    return servicesView(inspection, started.get(inspection.main.id)?.names ?? new Set());
  };

  const portOptions = (): PortOptions => {
    const settings = deps.settings();
    return {
      basePort: settings['sites.basePort'],
      routerPort: settings['sites.routerPort'],
      probe: deps.probe,
    };
  };

  /** A compose file there, the runtime ready, and every name one of its services (INVALID_INPUT otherwise). */
  function checked(inspection: Inspection, names: readonly string[] | undefined) {
    // Without a compose file the runtime was never asked: that is what to say, whatever it is.
    if (inspection.source === null)
      throw sitesError(
        'INVALID_INPUT',
        `${inspection.main.name} has no compose file`,
        'noComposeFile',
        'Add a compose file to the site folder, or add services.',
      );
    const binary = requireReady(inspection.runtime);
    for (const name of names ?? [])
      if (!inspection.services.some((service) => service.name === name))
        throw sitesError('INVALID_INPUT', `The compose file has no service ${name}`, 'unknownService');
    return binary;
  }

  /** Writes one of {brand}'s own files in the site's compose folder (0700), as 0600: the override or the generated file. */
  async function writeOwn(main: SiteRecord, name: string, text: string): Promise<string> {
    const folder = composeDir(main);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await chmod(folder, 0o700);
    const file = path.join(folder, name);
    await writeAtomically(file, text, { what: 'The services file', mode: 0o600 });
    await chmod(file, 0o600);
    return file;
  }

  /** One write of a generated file at a time, for every site: each reads the generated files the one before it wrote. */
  let adding: Promise<unknown> = Promise.resolve();
  function queued<T>(work: () => Promise<T>): Promise<T> {
    const run = adding.then(work);
    adding = run.catch(() => undefined);
    return run;
  }

  /**
   * #886's follow-up, at a start: the generated file with each web UI moved behind the router, written again only while
   * it is still exactly what {brand} wrote (a file the user edited is theirs). True when it was.
   */
  function moveUisBehindRouter(main: SiteRecord, file: string): Promise<boolean> {
    return queued(async () => {
      const text = await readTextNoFollow(file, MAX_COMPOSE_BYTES);
      if (text === null || !untouchedGenerated(text)) return false;
      const taken = new Set(
        [...(await everyGenerated(deps.dataDir)).values()].flat().flatMap(generatedPorts),
      );
      const moved = await behindRouter(readGenerated(text), taken, portOptions());
      if (moved === null) return false;
      await writeOwn(main, GENERATED_COMPOSE, generatedCompose(moved, keysOf(text)));
      return true;
    });
  }

  return {
    async list(siteId) {
      return view(await inspect(siteId));
    },

    async start(siteId, names, allowLan, origin, signal) {
      let inspection = await inspect(siteId, true);
      if (
        inspection.source?.kind === 'generated' &&
        (await moveUisBehindRouter(inspection.main, inspection.source.file))
      )
        inspection = await inspect(siteId);
      const binary = checked(inspection, names);
      const listed = view(inspection);
      const chosen =
        names ?? listed.services.filter((service) => service.wanted).map((service) => service.name);
      if (chosen.length === 0) return listed;
      const { plan, main, site } = inspection;
      const source = inspection.source!;
      const ours = new Set(inspection.services.map((service) => service.name));
      const reach = [
        ...(plan.text === null
          ? plan.exposed
              .filter((port) => ours.has(port.service))
              .map((port) => `${port.service} ${port.hostIp}:${port.published}`)
          : []),
        ...plan.hostNetwork.filter((name) => ours.has(name)).map((name) => `${name} (the host’s network)`),
      ];
      if (plan.loopbackOnly === 'unsupported' && reach.length > 0 && !allowLan)
        throw sitesError(
          'INVALID_INPUT',
          `Starting would let other computers reach ${reach.join(', ')}`.slice(0, 1000),
          'lanPorts',
          plan.hostNetwork.length > 0
            ? 'A service on the host’s network can’t be kept on this computer.'
            : 'Compose 2.24.4 or later keeps them on this computer.',
        );
      // The box names what `up` starts: the images, and the services the chosen ones depend on.
      const starting = withDependencies(inspection.all, chosen);
      const images = [
        ...new Set(
          starting.flatMap((name) => inspection.all.find((service) => service.name === name)?.image ?? []),
        ),
      ];
      const extra = starting.filter((name) => !chosen.includes(name));
      const what = [
        ...(images.length > 0 ? [`images ${images.join(', ')}`] : []),
        ...(extra.length > 0 ? [`also starts ${extra.join(', ')}`] : []),
      ];
      const summary = `Start ${chosen.join(', ')} for ${site.name}${what.length > 0 ? ` (${what.join('; ')})` : ''}`;
      await deps.approve(site, 'execute', summary.slice(0, 1000), origin, signal);
      // What runs is what was checked and shown: a file changed since (while the box was open) is refused.
      const now = await composeFileOf(main.rootPath, inspection.section, composeDir(main));
      if (now?.file !== source.file || now.hash !== source.hash)
        throw refusedFile(source, 'changed since its services were read: look at them again before starting');
      const files = [source.file];
      if (plan.text !== null) files.push(await writeOwn(main, LOOPBACK_OVERRIDE, plan.text));
      // Running before: whatever the user started (a Sail app from `sail up -d` too), which quitting leaves alone.
      const before = new Set(
        inspection.containers.filter((container) => container.state === 'running').map((c) => c.service),
      );
      const up = await deps.run(
        binary,
        [...composeBase(projectName(main), main.rootPath, files), 'up', '-d', ...chosen],
        options(binary, main.rootPath, TIMEOUT_MS.up),
      );
      if (up.code !== 0) throw await failed(`start ${chosen.join(', ')}`, up, main.rootPath, binary);
      const containers = await ps(binary, inspection);
      // Started here: what runs now and didn't before (a service it depends on too), never what the user ran.
      const here = started.get(main.id)?.names ?? new Set<string>();
      for (const container of containers)
        if (container.state === 'running' && !before.has(container.service)) here.add(container.service);
      started.set(main.id, { binary, base: inspection.base, cwd: main.rootPath, names: here });
      return view({ ...inspection, containers });
    },

    async stop(siteId, names) {
      const inspection = await inspect(siteId, true);
      const binary = checked(inspection, names);
      const chosen = names ?? inspection.services.map((service) => service.name);
      if (chosen.length === 0) return view(inspection);
      const { main } = inspection;
      const stopped = await deps.run(
        binary,
        [...inspection.base, 'stop', ...chosen],
        options(binary, main.rootPath, TIMEOUT_MS.stop),
      );
      if (stopped.code !== 0) throw await failed(`stop ${chosen.join(', ')}`, stopped, main.rootPath, binary);
      for (const name of chosen) started.get(main.id)?.names.delete(name);
      return view({ ...inspection, containers: await ps(binary, inspection) });
    },

    async logs(siteId, service, tail) {
      const inspection = await inspect(siteId);
      const binary = checked(inspection, [service]);
      const output = await deps.run(
        binary,
        [
          ...inspection.base,
          'logs',
          '--no-color',
          '--no-log-prefix',
          '--timestamps',
          '--tail',
          String(tail),
          service,
        ],
        { ...options(binary, inspection.main.rootPath, TIMEOUT_MS.logs), maxBuffer: LOGS_BUFFER },
      );
      if (output.code !== 0)
        throw await failed(`read ${service}'s log`, output, inspection.main.rootPath, binary);
      return logLines(output.stdout);
    },

    add(siteId, kinds, origin, signal) {
      return queued(async () => {
        // Adding needs the runtime, so it asks it now, when the user acts: a site without a compose file never had.
        requireReady(await runtimeNow(true));
        const inspection = await inspect(siteId);
        const { site, main, source } = inspection;
        if (source !== null && source.kind !== 'generated')
          throw suiteError('INVALID_INPUT', `${main.name} has its own compose file, ${source.shown}`, {
            hint: 'Add the services to that file.',
          });
        const generated = await everyGenerated(deps.dataDir);
        const ours = generated.get(main.id) ?? [];
        const fresh = SERVICE_KINDS.filter(
          (kind) => kinds.includes(kind) && !ours.some((service) => service.kind === kind),
        );
        if (fresh.length === 0) return { services: view(inspection), env: [] };
        // The one value from .env, and only a plain identifier: never a credential.
        const database = databaseName(
          await readTextNoFollow(path.join(main.rootPath, '.env'), MAX_COMPOSE_BYTES),
          main.slug,
        );
        const taken = new Set([...generated.values()].flat().flatMap(generatedPorts));
        const added = await newServices(fresh, database, taken, portOptions());
        const what = withBrand('in {brand}’s own compose file, outside the repository and with no passwords');
        const s3 = [...ours, ...added].some((service) => service.kind === 's3');
        const signs = added.some((service) => service.kind === 's3')
          ? '. S3 storage signs with a key pair made for this computer, kept in the file'
          : '';
        const summary = `Add services for ${site.name} ${what}: ${added.map(describeGenerated).join('; ')}${signs}`;
        await deps.approve(site, 'provision', summary.slice(0, 1000), origin, signal);
        // B8: the pair is made the first time S3 storage is set up, once the box allowed it.
        const keys = s3 ? await deps.s3Keys.ensure() : null;
        await writeOwn(main, GENERATED_COMPOSE, generatedCompose([...ours, ...added], keys));
        return {
          services: view(await inspect(siteId)),
          env: added.flatMap((service) => generatedEnvLines(service, keys?.accessKeyId ?? null)),
        };
      });
    },

    close() {
      if (!deps.settings()['sites.stopOnQuit']) return;
      for (const record of started.values()) {
        if (record.names.size === 0) continue;
        try {
          deps.detached(record.binary, [...record.base, 'stop', ...record.names], {
            cwd: record.cwd,
            env: containerEnv(record.binary, deps.platform),
          });
        } catch (error) {
          deps.logger.warn('Stopping a site’s services on quit failed', {
            code: isSuiteError(error) ? error.code : undefined,
          });
        }
      }
      started.clear();
    },
  };
}

const services = new WeakMap<CoreServices, SitesServices>();

/** The core's services service, created on first use; the core's close stops what it started (sites.stopOnQuit). */
export function siteServicesOf(core: CoreServices): SitesServices {
  const existing = services.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const { store, logger } = core;
  const service = sitesServices({
    dataDir: core.paths.dataDir,
    sites(siteId) {
      const site = store.sites.get(siteId);
      if (!site) throw suiteError('NOT_FOUND', `Site ${siteId} not found`);
      return { site, main: (site.branch && store.sites.get(site.branch.mainSiteId)) ?? site };
    },
    // An invalid section is not used: the folder's own compose file still is.
    section: (main) => projectSitesSection(store, main.projectId),
    settings: () => store.settings.get(),
    locate: (tool) => containerBinary(tool),
    run: runCommand,
    detached(file, args, options) {
      const child = spawn(file, args, { ...options, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => logger.warn('Stopping a site’s services on quit failed', {}));
      child.unref();
    },
    async approve(site, riskClass, summary, origin, signal) {
      await internals.protection.requireApproval(
        { applet: 'sites', riskClass, target: site.name, context: approvalContext(site), summary },
        origin,
        signal,
      );
    },
    probe: loopbackProbe(internals.egress, LOOPBACK_PURPOSE),
    native: (site) => nativeServiceOf(core).usedBy(site),
    s3Keys: localS3KeysOf(core),
    uis: (routes) => localUisOf(core).set('generated', routes),
    logger,
    now: () => Date.now(),
    platform: process.platform,
  });
  onLifecycle(core, { close: () => service.close() });
  services.set(core, service);
  return service;
}
