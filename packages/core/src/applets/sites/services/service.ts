import { spawn } from 'node:child_process';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import {
  ComposeServiceSchema,
  isSecretKeyName,
  isSuiteError,
  MAX_SITE_SERVICES,
  SitesProjectSectionSchema,
  suiteError,
  type ContainerTool,
  type Settings,
  type SiteServices,
  type SitesProjectSection,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { composeBase, parseConfig, parsePs, type ComposeContainer } from '#core/containers/compose';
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
import { readProjectFile } from '#core/projects/file';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import { redact } from '#core/server/logger';
import type { CoreServices, Logger } from '#core/services';
import type { SiteRecord } from '#core/store/types';
import { redactTexts } from '#core/util/redact';
import { cutUtf8 } from '#core/util/utf8';
import { approvalContext } from '../records';
import { sitesError } from '../view';
import { composeFileOf, sailApps } from './detect';
import { LOOPBACK_OVERRIDE, loopbackPlan } from './override';
import { logLines, servicesView, type ServicesLook } from './view';

// Local sites design §8 and plan §3.4 (WP 13.10a, SITES-12): a site's services through the user's own Compose. They
// belong to the main site (a branch site uses its main site's, plan §2 choice 7). Every command is argv; a service is
// checked against the compose file's own list before anything runs; `up` takes {brand}'s loopback override as a second
// `-f`. What `config` prints holds values interpolated from .env, so it is parsed in memory and never returned or
// logged; a failure shows the window its last 20 lines, redacted, and nothing else keeps them. Logs are one-shot reads.
// Quitting stops only what {brand} started this session, and only with sites.stopOnQuit.

export interface ServicesDeps {
  dataDir: string;
  /** The site asked about and its main site, whose services they are; NOT_FOUND for an unknown id. */
  sites(siteId: string): { site: SiteRecord; main: SiteRecord };
  /** The main site's recipe: its Project file's `sites` section, or null. */
  section(main: SiteRecord): Promise<SitesProjectSection | null>;
  settings(): Pick<Settings, 'sites.containerRuntime' | 'sites.stopOnQuit'>;
  locate(tool: ContainerTool): string | null;
  run: RunCommand;
  /** Starts a command that outlives the core, without waiting for it. */
  detached(file: string, args: readonly string[], options: { cwd: string; env: NodeJS.ProcessEnv }): void;
  /** The ladder's `execute` rung for the site. */
  approve(site: SiteRecord, summary: string, origin: OriginPort, signal: AbortSignal): Promise<void>;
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
  /** The core is closing: with sites.stopOnQuit, stops what was started here. */
  close(): void;
}

/** A ready runtime is asked again after this long; one that isn't ready is asked every time, so a start shows. */
const RUNTIME_TTL_MS = 30_000;
const TIMEOUT_MS = { inspect: 15_000, up: 10 * 60_000, stop: 60_000, logs: 15_000 };
/** `--tail` lines of up to 8 KB each, with their timestamps. */
const LOGS_BUFFER = 20 * 1024 * 1024;
const FAILURE_LINES = 20;
const FAILURE_BYTES = 4096;

const ENV_KEY = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/gm;

/** The values of the site's `.env` secret-named keys: Compose interpolates them, so its errors can quote them. */
async function envSecrets(root: string): Promise<string[]> {
  const text = await readTextNoFollow(path.join(root, '.env'), 1024 * 1024);
  if (text === null) return [];
  const keys = [...text.matchAll(ENV_KEY)].map((match) => match[1]!).filter(isSecretKeyName);
  return Object.values(parseEnv(text, keys)).filter((value) => value !== undefined);
}

/**
 * A failed command's last lines, for the window that asked and never for a log: capped, with URL credentials and the
 * site's `.env` secrets redacted.
 */
async function failure(verb: string, output: { code: number | null; stderr: string }, root: string) {
  const lines = output.stderr
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '')
    .slice(-FAILURE_LINES);
  const text = redactTexts(String(redact(lines.join('\n'))), await envSecrets(root));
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
}

export function sitesServices(deps: ServicesDeps): SitesServices {
  const started = new Map<string, Started>();
  let cached: { setting: string; runtime: ContainerRuntime; at: number } | null = null;

  async function runtimeNow(): Promise<ContainerRuntime> {
    const setting = deps.settings()['sites.containerRuntime'];
    if (cached?.setting === setting && deps.now() - cached.at < RUNTIME_TTL_MS) return cached.runtime;
    const runtime = await containerTool(setting, (tool) => deps.locate(tool), deps.run);
    cached = runtime.state === 'ready' ? { setting, runtime, at: deps.now() } : null;
    return runtime;
  }

  const composeDir = (main: SiteRecord) => path.join(deps.dataDir, 'sites', main.id, 'compose');
  const options = (binary: string, cwd: string, timeoutMs: number) => ({
    cwd,
    timeoutMs,
    env: containerEnv(binary, deps.platform),
  });

  async function ps(
    binary: string,
    inspection: Pick<Inspection, 'base' | 'main'>,
  ): Promise<ComposeContainer[]> {
    const output = await deps.run(
      binary,
      [...inspection.base, 'ps', '--all', '--format', 'json'],
      options(binary, inspection.main.rootPath, TIMEOUT_MS.inspect),
    );
    if (output.code !== 0) throw await failure('list the containers', output, inspection.main.rootPath);
    const containers = parsePs(output.stdout);
    if (containers === null)
      throw suiteError('IO_ERROR', 'Compose listed its containers in a form this version can’t read');
    return containers;
  }

  async function inspect(siteId: string): Promise<Inspection> {
    const { site, main } = deps.sites(siteId);
    const section = await deps.section(main);
    const [runtime, source] = await Promise.all([
      runtimeNow(),
      composeFileOf(main.rootPath, section, composeDir(main)),
    ]);
    const base = source === null ? [] : composeBase(main.rootPath, [source.file]);
    const empty = { services: [], containers: [], plan: loopbackPlan([], runtime.version) };
    if (source === null || runtime.state !== 'ready' || runtime.binary === null)
      return { site, main, runtime, source, section, base, ...empty };
    const binary = runtime.binary;
    const config = await deps.run(
      binary,
      [...base, 'config', '--format', 'json'],
      options(binary, main.rootPath, TIMEOUT_MS.inspect),
    );
    if (config.code !== 0) throw await failure('read the compose file', config, main.rootPath);
    const all = parseConfig(config.stdout);
    if (all === null) throw suiteError('IO_ERROR', 'Compose printed a model this version can’t read');
    const apps = source.sail ? sailApps(all, main.rootPath) : [];
    const services = all
      .filter(
        (service) => !apps.includes(service.name) && ComposeServiceSchema.safeParse(service.name).success,
      )
      .slice(0, MAX_SITE_SERVICES);
    const containers = await ps(binary, { base, main });
    const plan = loopbackPlan(all, runtime.version);
    return { site, main, runtime, source, section, services, containers, plan, base };
  }

  const view = (inspection: Inspection) =>
    servicesView(inspection, started.get(inspection.main.id)?.names ?? new Set());

  /** The runtime ready, a compose file there, and every name one of its services (INVALID_INPUT otherwise). */
  function checked(inspection: Inspection, names: readonly string[] | undefined) {
    const binary = requireReady(inspection.runtime);
    if (inspection.source === null)
      throw sitesError(
        'INVALID_INPUT',
        `${inspection.main.name} has no compose file`,
        'noComposeFile',
        'Add a compose file to the site folder, or add services.',
      );
    for (const name of names ?? [])
      if (!inspection.services.some((service) => service.name === name))
        throw sitesError('INVALID_INPUT', `The compose file has no service ${name}`, 'unknownService');
    return binary;
  }

  async function writeOverride(main: SiteRecord, text: string): Promise<string> {
    const folder = composeDir(main);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await chmod(folder, 0o700);
    const file = path.join(folder, LOOPBACK_OVERRIDE);
    await writeFile(file, text, { mode: 0o600 });
    await chmod(file, 0o600);
    return file;
  }

  return {
    async list(siteId) {
      return view(await inspect(siteId));
    },

    async start(siteId, names, allowLan, origin, signal) {
      const inspection = await inspect(siteId);
      const binary = checked(inspection, names);
      const listed = view(inspection);
      const chosen =
        names ?? listed.services.filter((service) => service.wanted).map((service) => service.name);
      if (chosen.length === 0) return listed;
      const { plan, main, site } = inspection;
      if (plan.loopbackOnly === 'unsupported' && !allowLan) {
        const ours = new Set(inspection.services.map((service) => service.name));
        const ports = plan.exposed
          .filter((port) => ours.has(port.service))
          .map((port) => `${port.service} ${port.hostIp}:${port.published}`);
        throw sitesError(
          'INVALID_INPUT',
          `Starting would let other computers reach ${ports.join(', ')}`.slice(0, 1000),
          'lanPorts',
          'Compose 2.24.4 or later keeps them on this computer.',
        );
      }
      await deps.approve(site, `Start ${chosen.join(', ')} for ${site.name}`.slice(0, 200), origin, signal);
      const files = [inspection.source!.file];
      if (plan.text !== null) files.push(await writeOverride(main, plan.text));
      const before = new Set(
        listed.services.filter((service) => service.state === 'running').map((s) => s.name),
      );
      const up = await deps.run(
        binary,
        [...composeBase(main.rootPath, files), 'up', '-d', ...chosen],
        options(binary, main.rootPath, TIMEOUT_MS.up),
      );
      if (up.code !== 0) throw await failure(`start ${chosen.join(', ')}`, up, main.rootPath);
      const containers = await ps(binary, inspection);
      // Started here: what runs now and didn't before (a service it depends on too), never what the user ran.
      const here = started.get(main.id)?.names ?? new Set<string>();
      for (const container of containers)
        if (container.state === 'running' && !before.has(container.service)) here.add(container.service);
      started.set(main.id, { binary, base: inspection.base, cwd: main.rootPath, names: here });
      return view({ ...inspection, containers });
    },

    async stop(siteId, names) {
      const inspection = await inspect(siteId);
      const binary = checked(inspection, names);
      const chosen = names ?? inspection.services.map((service) => service.name);
      if (chosen.length === 0) return view(inspection);
      const { main } = inspection;
      const stopped = await deps.run(
        binary,
        [...inspection.base, 'stop', ...chosen],
        options(binary, main.rootPath, TIMEOUT_MS.stop),
      );
      if (stopped.code !== 0) throw await failure(`stop ${chosen.join(', ')}`, stopped, main.rootPath);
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
      if (output.code !== 0) throw await failure(`read ${service}'s log`, output, inspection.main.rootPath);
      return logLines(output.stdout);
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
    async section(main) {
      const project = main.projectId === null ? null : store.projects.get(main.projectId);
      if (!project) return null;
      const read = await readProjectFile(project.rootPath);
      // An invalid section is not used: the folder's own compose file still is.
      const parsed = SitesProjectSectionSchema.safeParse(
        (read.state === 'ok' ? read.file : project.data.lastGoodFile)?.['sites'],
      );
      return parsed.success ? parsed.data : null;
    },
    settings: () => store.settings.get(),
    locate: (tool) => containerBinary(tool),
    run: runCommand,
    detached(file, args, options) {
      const child = spawn(file, args, { ...options, detached: true, stdio: 'ignore', windowsHide: true });
      child.on('error', () => logger.warn('Stopping a site’s services on quit failed', {}));
      child.unref();
    },
    async approve(site, summary, origin, signal) {
      await internals.protection.requireApproval(
        { applet: 'sites', riskClass: 'execute', target: site.name, context: approvalContext(site), summary },
        origin,
        signal,
      );
    },
    logger,
    now: () => Date.now(),
    platform: process.platform,
  });
  onLifecycle(core, { close: () => service.close() });
  services.set(core, service);
  return service;
}
