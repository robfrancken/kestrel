import { brand } from '@suite/brand';
import type { ImagePlanRequest } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { createImages, type ImageDeps, type ImageSection } from '#core/applets/sites/images/service';
import type { OriginPort } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import { fakeDocker, type FakeAnswer } from './fakes/docker';

// Image sites in the core (2.73.0; review Phase 3 plan §3.5, WP 13.24), against a fake container runtime: no image is
// ever pulled here. The plan reads only; apply asks at `execute`, at least `confirm`, records the site and runs pull
// (the registry noted in the Network ledger), start (the old container first) and health; remove takes the container
// and its volumes away.

const exe = brand.executableName;
const digest = (pair: string) => `sha256:${pair.repeat(32)}`;
const request: ImagePlanRequest = {
  projectId: 'p1',
  reference: 'ghcr.io/acme/shop',
  digest: digest('ab'),
  pullRequest: { number: 42, author: 'bob', fork: true },
};
const origin = (id = 'w1'): OriginPort => ({ id, windowId: id });

function setUp(
  options: { answers?: Record<string, FakeAnswer>; section?: ImageSection; healthy?: () => boolean } = {},
) {
  const store = createMemoryStore();
  const project = store.projects.insert({
    rootPath: '/projects/shop',
    data: {
      name: 'shop',
      color: null,
      environments: [{ key: 'local', name: 'Local', tag: 'local' }],
      detected: {
        laravel: true,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  const main = store.sites.insert({
    name: 'shop',
    slug: 'shop',
    rootPath: '/projects/shop',
    projectId: project.id,
    environmentKey: 'local',
    phpSetting: 'auto',
    processes: {},
    branch: null,
  });
  const docker = fakeDocker(options.answers ?? {});
  const events: { event: string; payload: Record<string, unknown> }[] = [];
  const ledger: string[] = [];
  let section: ImageSection | undefined = options.section ?? {
    port: 3000,
    env: { FEATURE: 'on' },
    healthPath: '/up',
  };
  let clock = Date.parse('2026-11-14T10:00:00.000Z');
  const requireApproval = vi.fn(() => Promise.resolve({ approvalId: 'a1' }));
  const deps: ImageDeps = {
    store,
    runtime: () => Promise.resolve({ tool: 'docker', binary: '/usr/bin/docker', env: {} }),
    run: docker.run,
    section: () => Promise.resolve(section),
    mainSite: (projectId) => (projectId === project.id ? (store.sites.get(main.id) ?? null) : null),
    url: (host) => `http://${host}:8180`,
    context: (site) =>
      ({ projectId: site.projectId, environmentKey: site.environmentKey ?? 'local' }) as never,
    rung: () => Promise.resolve('allow'),
    registerPreview: vi.fn(),
    requireApproval,
    toOrigin: (_origin, event, payload) =>
      events.push({ event, payload: payload as Record<string, unknown> }),
    changed: vi.fn(),
    egress: {
      allow: (rule) => {
        ledger.push(`allow ${rule.host}:${rule.port} ${rule.purpose.reason}`);
        return { revoke: () => ledger.push('revoke') };
      },
      noteUse: (target, purpose) => ledger.push(`use ${target.host}:${target.port} ${purpose.source.kind}`),
    },
    freePort: () => Promise.resolve(41_234),
    healthy: () => Promise.resolve(options.healthy?.() ?? true),
    note: () => undefined,
    sleep: () => {
      clock += 1_000;
      return Promise.resolve();
    },
    now: () => new Date(clock),
  };
  const images = createImages(deps);
  const finished = () => events.find((e) => e.event === 'sites.images.finished')?.payload;
  const settled = async () => {
    for (let i = 0; i < 200 && finished() === undefined; i++)
      await new Promise((resolve) => setTimeout(resolve, 1));
    return finished();
  };
  return {
    store,
    main,
    request: { ...request, projectId: project.id },
    docker,
    events,
    ledger,
    images,
    requireApproval,
    settled,
    setSection: (next: ImageSection | undefined) => (section = next),
  };
}

describe('an image site’s plan', () => {
  it('reads only, and names the runtime, the port, every env value that goes in and the URL', async () => {
    const t = setUp();
    const plan = await t.images.plan(t.request);
    expect(t.docker.calls).toEqual([]);
    expect(plan).toMatchObject({
      site: { name: 'pr-42-image', url: 'http://pr-42-image.shop.localhost:8180' },
      registry: 'ghcr.io',
      runtime: 'docker',
      containerPort: 3000,
      env: [
        { key: 'APP_ENV', value: 'preview' },
        { key: 'FEATURE', value: 'on' },
      ],
      healthPath: '/up',
      replaces: null,
      // The rung allows it here, and an untrusted run asks anyway.
      approval: { riskClass: 'execute', rung: 'confirm' },
      warnings: ['secretsWithheld'],
    });
    expect(plan.planId).toMatch(/^[0-9a-f]{64}$/);
    expect((await t.images.plan(t.request)).planId).toBe(plan.planId);
    expect((await t.images.plan({ ...t.request, digest: digest('cd') })).planId).not.toBe(plan.planId);
  });
});

describe('running it', () => {
  it('asks, records the site, pulls by digest with the registry in the ledger, starts it and checks health', async () => {
    const t = setUp();
    const plan = await t.images.plan(t.request);
    const { siteId } = await t.images.apply(plan.planId, origin(), AbortSignal.timeout(5_000));
    expect(t.requireApproval).toHaveBeenCalledWith(
      expect.objectContaining({ riskClass: 'execute', previewHash: plan.planId, atLeast: 'confirm' }),
      expect.anything(),
      expect.anything(),
    );
    expect(await t.settled()).toMatchObject({ siteId, outcome: 'ok' });
    const commands = t.docker.commands();
    expect(commands[0]).toBe(`pull ghcr.io/acme/shop@${digest('ab')}`);
    expect(commands[1]).toBe(`rm --force --volumes ${exe}-image-${siteId}`);
    expect(commands[2]).toMatch(new RegExp(`^run --detach --name ${exe}-image-${siteId} `));
    expect(commands[2]).toContain('--publish 127.0.0.1:41234:3000');
    expect(t.ledger).toEqual(['allow ghcr.io:443 imagePull', 'use ghcr.io:443 site', 'revoke']);
    const site = t.store.sites.get(siteId)!;
    expect(site).toMatchObject({ name: 'pr-42-image', projectId: t.main.projectId, branch: null });
    expect(site.image).toMatchObject({
      reference: 'ghcr.io/acme/shop',
      digest: digest('ab'),
      pullRequest: 42,
      slug: 'pr-42-image',
      mainSiteId: t.main.id,
      hostPort: 41_234,
    });
    expect(site.image?.pulledAt).not.toBeNull();
    const steps = t.events
      .filter((e) => e.event === 'sites.images.progress')
      .map((e) => `${String(e.payload['step'])}:${String(e.payload['state'])}`);
    expect(steps).toEqual([
      'pull:running',
      'pull:done',
      'start:running',
      'start:done',
      'health:running',
      'health:done',
    ]);
  });

  it('moves the same pull request’s site to a new digest, its old container first', async () => {
    const t = setUp();
    const first = await t.images.apply(
      (await t.images.plan(t.request)).planId,
      origin(),
      AbortSignal.timeout(5_000),
    );
    await t.settled();
    t.events.length = 0;
    const next = await t.images.plan({ ...t.request, digest: digest('cd') });
    expect(next.replaces).toEqual({ digest: digest('ab') });
    expect(next.warnings).toContain('replacesDigest');
    const second = await t.images.apply(next.planId, origin(), AbortSignal.timeout(5_000));
    await t.settled();
    expect(second.siteId).toBe(first.siteId);
    expect(t.store.sites.get(first.siteId)?.image?.digest).toBe(digest('cd'));
    expect(t.store.sites.list().filter((site) => site.image)).toHaveLength(1);
  });

  it('applies only the plan the user read, while it lasts', async () => {
    const t = setUp();
    const plan = await t.images.plan(t.request);
    t.setSection({ port: 3000, env: { FEATURE: 'off' }, healthPath: '/up' });
    await expect(t.images.apply(plan.planId, origin(), AbortSignal.timeout(5_000))).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'mismatch' },
    });
    await expect(t.images.apply('f'.repeat(64), origin(), AbortSignal.timeout(5_000))).rejects.toMatchObject({
      data: { reason: 'missing' },
    });
    expect(t.docker.calls).toEqual([]);
  });

  it('fails at the pull with the runtime’s last line, and at health when the container never answers', async () => {
    const pulling = setUp({ answers: { pull: { code: 1, stderr: 'Error: manifest unknown\n' } } });
    await pulling.images.apply(
      (await pulling.images.plan(pulling.request)).planId,
      origin(),
      AbortSignal.timeout(5_000),
    );
    expect(await pulling.settled()).toMatchObject({ outcome: 'failed', step: 'pull' });
    expect(pulling.events.find((e) => e.payload['state'] === 'failed')?.payload['detail']).toBe(
      'Error: manifest unknown',
    );
    const sick = setUp({ healthy: () => false });
    await sick.images.apply(
      (await sick.images.plan(sick.request)).planId,
      origin(),
      AbortSignal.timeout(5_000),
    );
    expect(await sick.settled()).toMatchObject({ outcome: 'failed', step: 'health' });
  });

  it('lets only the window that applied it cancel it', async () => {
    const t = setUp({ healthy: () => false });
    const { runId } = await t.images.apply(
      (await t.images.plan(t.request)).planId,
      origin(),
      AbortSignal.timeout(5_000),
    );
    expect(() => t.images.cancel(runId, origin('w2'))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    t.images.cancel(runId, origin());
    expect(await t.settled()).toMatchObject({ outcome: 'cancelled' });
  });

  it('removes the container and its volumes, and keeps no container that was never started from going', async () => {
    const t = setUp();
    const { siteId } = await t.images.apply(
      (await t.images.plan(t.request)).planId,
      origin(),
      AbortSignal.timeout(5_000),
    );
    await t.settled();
    await t.images.remove(t.store.sites.get(siteId)!);
    expect(t.docker.commands().at(-1)).toBe(`rm --force --volumes ${exe}-image-${siteId}`);
    const gone = setUp({ answers: { rm: { code: 1, stderr: 'Error: No such container: x' } } });
    const run = await gone.images.apply(
      (await gone.images.plan(gone.request)).planId,
      origin(),
      AbortSignal.timeout(5_000),
    );
    await gone.settled();
    await expect(gone.images.remove(gone.store.sites.get(run.siteId)!)).resolves.toBeUndefined();
  });
});
