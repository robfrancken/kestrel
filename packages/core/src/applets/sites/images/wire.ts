import { setTimeout as sleep } from 'node:timers/promises';

import { withBrand } from '@suite/brand';
import type { ContainerTool } from '@suite/contracts';

import { containerBinary, containerEnv, engineAnswers, runCommand } from '#core/containers/runtime';
import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices } from '#core/services';
import { routerUrl } from '../branches/names';
import { answersOnLoopback, freePortFrom, LOOPBACK_PURPOSE, loopbackProbe } from '../ports';
import { approvalContext } from '../records';
import { projectSitesSection } from '../recipe/section';
import { sitesService } from '../service';
import { sitesError } from '../view';
import { createImages, IMAGE_RUN_LOG, type ImagesService } from './service';

// The core's image sites (WP 13.24), wired to the real container runtime, store, protection, egress gate and router.

/** Where a container's port on 127.0.0.1 is looked for first: above the sites' own processes and services. */
const IMAGE_PORT_FROM = 47_100;
const HEALTH_TIMEOUT_MS = 3_000;

const images = new WeakMap<CoreServices, ImagesService>();

/** The tool the setting names (`auto`: docker, then podman), its engine answering; refuses as Compose services do. */
async function imageRuntime(core: CoreServices) {
  const setting = core.store.settings.get()['sites.containerRuntime'];
  let down: ContainerTool | null = null;
  for (const tool of setting === 'auto' ? (['docker', 'podman'] as const) : [setting]) {
    const binary = containerBinary(tool);
    if (binary === null) continue;
    if (await engineAnswers(tool, binary, runCommand)) return { tool, binary, env: containerEnv(binary) };
    down ??= tool;
  }
  if (down !== null)
    throw sitesError(
      'IO_ERROR',
      `${down === 'podman' ? 'Podman' : 'Docker'} is installed, but its engine isn’t running`,
      'containerRuntimeDown',
      'Start Docker Desktop, OrbStack, Colima or the Podman machine, then try again.',
    );
  throw sitesError(
    'TOOL_NOT_FOUND',
    'No Docker or Podman was found',
    'containerRuntimeNotFound',
    withBrand('Install Docker, OrbStack, Colima or Podman: {brand} uses your own and never installs one.'),
  );
}

/** The core's image sites, created on first use; the core's close aborts their runs. */
export function imagesOf(core: CoreServices): ImagesService {
  const existing = images.get(core);
  if (existing) return existing;
  const internals = runtimeInternals(core);
  const { store, events } = core;
  const probe = loopbackProbe(internals.egress, LOOPBACK_PURPOSE);
  const service = createImages({
    store,
    runtime: () => imageRuntime(core),
    run: runCommand,
    section: async (projectId) => (await projectSitesSection(store, projectId))?.image,
    mainSite: (projectId) =>
      store.sites
        .list()
        .find((site) => site.projectId === projectId && site.branch === null && !site.image) ?? null,
    url: (host) => routerUrl(host, store.settings.get()['sites.routerPort']),
    context: approvalContext,
    rung: async (context) => (await internals.protection.effective(context)).rungs.execute,
    registerPreview: (preview) => internals.protection.registerPreview(preview),
    requireApproval: (request, origin, signal) =>
      internals.protection.requireApproval(request, origin, signal),
    toOrigin: (origin, event, payload) => events.toOrigin(origin, event, payload as never),
    changed: (siteId, reason) => sitesService(core).changed(siteId, reason),
    egress: internals.egress,
    freePort: () => {
      const used = new Set(store.sites.list().flatMap((site) => (site.image ? [site.image.hostPort] : [])));
      return freePortFrom(IMAGE_PORT_FROM, (port) => used.has(port), probe);
    },
    async healthy(port, healthPath) {
      if (healthPath === null) return answersOnLoopback(internals.egress, LOOPBACK_PURPOSE, port);
      try {
        const response = await internals.egress.fetch(
          `http://127.0.0.1:${port}${healthPath}`,
          { redirect: 'manual', signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) },
          LOOPBACK_PURPOSE,
        );
        return response.status >= 200 && response.status < 400;
      } catch {
        return false;
      }
    },
    note: (siteId, text) => void sitesService(core).logs.note(siteId, IMAGE_RUN_LOG, text),
    sleep: (ms, signal) => sleep(ms, undefined, { signal }),
    now: () => new Date(),
  });
  onLifecycle(core, {
    releaseOrigin: (origin) => service.abortAll(origin.id),
    close: () => service.abortAll(),
  });
  images.set(core, service);
  return service;
}
