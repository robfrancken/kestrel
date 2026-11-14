import type { CoreEvents } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { confirmAll } from '../deploy/helpers';
import { setup, until } from '../helpers';

// Image sites in the mock (2.73.0; review Phase 3 plan §3.5): `review` builds Run image against this seam. A plan names
// the digest, the runtime, the port and the env that goes in, and runs nothing; apply asks at `execute`, at least
// `confirm`, records the site's image and plays pull, start and health. The same pull request at a new digest moves the
// site to it.

const SHOP_PROJECT = '0191f0a0-0000-7000-8000-00000000b001';
const digest = (n: string) => `sha256:${n.repeat(64)}`;

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function sites() {
  const env = setup({ scenario: 'sites' });
  teardown = env.close;
  const { seen } = confirmAll(env.core);
  return { ...env, seen };
}

async function runImage(core: ReturnType<typeof sites>['core'], reference: string, sha: string) {
  const finished: CoreEvents['sites.images.finished'][] = [];
  const steps: string[] = [];
  core.on('sites.images.finished', (event) => finished.push(event));
  core.on('sites.images.progress', (event) => steps.push(`${event.step}:${event.state}`));
  const plan = await core.sites.images.plan({
    projectId: SHOP_PROJECT,
    reference,
    digest: sha,
    pullRequest: { number: 42, author: 'bob', fork: false },
  });
  const run = await core.sites.images.apply({ planId: plan.planId });
  await until(() => finished.length > 0);
  return { plan, run, finished, steps };
}

describe('image sites in the mock', () => {
  it('plans the digest, the runtime, the port and the env, runs nothing, and says no secret goes in', async () => {
    const { core } = sites();
    const plan = await core.sites.images.plan({
      projectId: SHOP_PROJECT,
      reference: 'ghcr.io/acme/shop',
      digest: digest('a'),
    });
    expect(plan).toMatchObject({
      registry: 'ghcr.io',
      runtime: 'docker',
      containerPort: 8080,
      env: [{ key: 'APP_ENV', value: 'preview' }],
      approval: { riskClass: 'execute' },
      replaces: null,
    });
    expect(plan.approval.rung).not.toBe('allow');
    expect(plan.warnings).toContain('secretsWithheld');
    expect((await core.sites.list({})).some((site) => site.image !== null)).toBe(false);
  });

  it('asks, records the image and plays pull, start and health; a new digest moves the same site', async () => {
    const { core, seen } = sites();
    const first = await runImage(core, 'ghcr.io/acme/shop', digest('a'));
    // Untrusted: it asks even where the rung would allow it.
    expect(seen.filter((prompt) => prompt.kind === 'confirm')).toHaveLength(1);
    expect(first.finished).toEqual([{ runId: first.run.runId, siteId: first.run.siteId, outcome: 'ok' }]);
    expect(first.steps).toEqual([
      'pull:running',
      'pull:done',
      'start:running',
      'start:done',
      'health:running',
      'health:done',
    ]);
    const site = await core.sites.get({ siteId: first.run.siteId });
    expect(site.image).toMatchObject({
      reference: 'ghcr.io/acme/shop',
      digest: digest('a'),
      pullRequest: 42,
    });
    expect(site.image?.pulledAt).not.toBeNull();
    const second = await runImage(core, 'ghcr.io/acme/shop', digest('b'));
    expect(second.plan.replaces).toEqual({ digest: digest('a') });
    expect(second.plan.warnings).toContain('replacesDigest');
    expect(second.run.siteId).toBe(first.run.siteId);
    expect((await core.sites.get({ siteId: first.run.siteId })).image?.digest).toBe(digest('b'));
    // The image site is never taken for the main site, which a third run still goes beside.
    const third = await core.sites.images.plan({
      projectId: SHOP_PROJECT,
      reference: 'ghcr.io/acme/shop',
      digest: digest('c'),
    });
    expect(third.site.url).toMatch(/^http:\/\/image-c{12}\.shop\.localhost/);
  });

  it('fails at the step a fail-<step> image names, and refuses a plan it never made', async () => {
    const { core } = sites();
    const { finished } = await runImage(core, 'ghcr.io/acme/fail-health', digest('c'));
    expect(finished[0]).toMatchObject({ outcome: 'failed', step: 'health' });
    await expect(core.sites.images.apply({ planId: 'f'.repeat(64) })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
  });
});

// After the run (the review of #880): the site runs only while its container does, Run again keeps its site and pull
// request, and the run's log is listed beside the site's others.
describe('an image site after its run, in the mock', () => {
  it('runs with its URL once healthy, and reads as stopped when its run fails', async () => {
    const { core } = sites();
    const ok = await runImage(core, 'ghcr.io/acme/shop', digest('a'));
    const site = await core.sites.get({ siteId: ok.run.siteId });
    expect(site).toMatchObject({ runtime: { state: 'running' }, processes: [] });
    expect(site.url).toMatch(/^http:\/\/pr-42-image/);
    const failed = await runImage(core, 'ghcr.io/acme/fail-health', digest('b'));
    expect(await core.sites.get({ siteId: failed.run.siteId })).toMatchObject({
      runtime: { state: 'stopped' },
      url: null,
    });
  });

  it('runs again on the same site, keeping its pull request, and logs each step', async () => {
    const { core } = sites();
    const first = await runImage(core, 'ghcr.io/acme/shop', digest('a'));
    const again = await core.sites.images.plan({
      projectId: SHOP_PROJECT,
      reference: 'ghcr.io/acme/shop',
      digest: digest('a'),
    });
    expect(again.site.name).toBe('pr-42-image');
    const log = await core.sites.logs.read({ siteId: first.run.siteId, process: 'image-run' });
    expect(log.lines.map((line) => line.text)).toContain('pull done');
  });
});
