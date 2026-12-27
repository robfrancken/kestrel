import { afterEach, describe, expect, it, vi } from 'vitest';

import { useImageRunStore } from '../stores/image-run';
import { useManagerUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  inert,
  mountSites,
  otherWindow,
  PROJECT_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// 2.73.0 (review Phase 3 plan §3.5): the Run image dialog against the mock's `sites` scenario. A sites.runImage hand-off
// opens it with the plan, which names the image by digest, where it is pulled from, the runtime, the port and every env
// value that goes in, and runs nothing; Run image applies the plan by its id after the approval, and the dialog follows
// pull, start and health. A `fail-<step>` image fails at that step.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const digest = (pair: string) => `sha256:${pair.repeat(32)}`;
const args = (reference = 'ghcr.io/acme/shop', sha = digest('ab')) => ({
  projectId: PROJECT_IDS.shop,
  payload: { reference, digest: sha, pullRequest: { number: 128, author: 'ana-dev', fork: false } },
});

describe('the sites.runImage hand-off', () => {
  it('opens the Run image dialog with its plan, and runs nothing', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.images.apply');
    const plans = watchParams(app, 'sites.images.plan');
    await app.shell.commands.execute('sites.runImage', args());
    await waitFor('sites.image.plan');
    expect(app.shell.workspace.activeApplet).toBe('sites');
    expect(plans).toEqual([{ projectId: PROJECT_IDS.shop, ...args().payload }]);
    expect(textOf('sites.image.image')).toBe('ghcr.io/acme/shop@sha256:abababababab…');
    expect(textOf('sites.image.registry')).toBe('ghcr.io');
    expect(textOf('sites.image.runtime')).toBe('Docker');
    expect(textOf('sites.image.port')).toBe('8080, on this computer only');
    expect(textOf('sites.image.env')).toBe('APP_ENV=preview');
    expect(textOf('sites.image.url')).toMatch(/^http:\/\/pr-128-image\.shop\.localhost/);
    expect(textOf('sites.image.warning.secretsWithheld')).toContain('No secret goes into the container');
    expect(applied).toEqual([]);
    expect((await otherWindow(app).sites.list({})).some((site) => site.image !== null)).toBe(false);
  });

  it('runs the plan the user read, after the approval, and follows pull, start and health', async () => {
    app = await mountSites();
    const applied = watchParams(app, 'sites.images.apply');
    await app.shell.commands.execute('sites.runImage', args());
    await waitFor('sites.image.plan');
    await until(() => !inert('sites.image.run'));
    const planId = useImageRunStore().plan?.planId;
    await click('sites.image.run');
    await click('projects.confirm.run');
    await until(() => byTestId('sites.image.outcome') !== null);
    expect(applied).toEqual([{ planId }]);
    expect(textOf('sites.image.outcome')).toMatch(
      /^The image runs at http:\/\/pr-128-image\.shop\.localhost/,
    );
    expect(textOf('sites.image.step.health')).toContain('Done');
    expect(byTestId('sites.image.showSite')).not.toBeNull();
    const site = (await otherWindow(app).sites.list({})).find((s) => s.image !== null);
    expect(site?.image).toMatchObject({
      reference: 'ghcr.io/acme/shop',
      digest: digest('ab'),
      pullRequest: 128,
    });
  });

  it('says which step failed, as the core words it', async () => {
    app = await mountSites();
    await app.shell.commands.execute('sites.runImage', args('ghcr.io/acme/fail-start'));
    await waitFor('sites.image.plan');
    await until(() => !inert('sites.image.run'));
    await click('sites.image.run');
    await click('projects.confirm.run');
    await until(() => byTestId('sites.image.outcome') !== null);
    expect(textOf('sites.image.step.start')).toContain('Failed');
    expect(textOf('sites.image.detail')).toBe('The start step failed in the mock');
    expect(byTestId('sites.image.showSite')).toBeNull();
  });
});

// After the run (the review of #880): a site whose container doesn't run reads as stopped, with Run again, which plans
// the same image anew and runs nothing before Run image; the run's log is listed beside the site's other logs.
describe('an image site after its run', () => {
  /** Runs an image through the dialog, as the user does, and answers its site id. */
  async function run(reference: string): Promise<string> {
    await app!.shell.commands.execute('sites.runImage', args(reference));
    await waitFor('sites.image.plan');
    await until(() => !inert('sites.image.run'));
    await click('sites.image.run');
    await click('projects.confirm.run');
    await until(() => byTestId('sites.image.outcome') !== null);
    const siteId = useImageRunStore().run?.siteId ?? '';
    await click('sites.image.close');
    return siteId;
  }

  it('reads as stopped, and Run again plans the same image anew', async () => {
    app = await mountSites();
    const siteId = await run('ghcr.io/acme/fail-health');
    useManagerUiStore().select(siteId);
    await waitFor('sites.header.runImage');
    expect(byTestId('sites.header.start')).toBeNull();
    expect(byTestId('sites.header.stop')).toBeNull();
    const plans = watchParams(app, 'sites.images.plan');
    const applied = watchParams(app, 'sites.images.apply');
    await click('sites.header.runImage');
    await waitFor('sites.image.plan');
    expect(plans).toEqual([
      { projectId: PROJECT_IDS.shop, reference: 'ghcr.io/acme/fail-health', digest: digest('ab') },
    ]);
    expect(textOf('sites.image.url')).toMatch(/^http:\/\/pr-128-image\./);
    expect(applied).toEqual([]);
  });

  it('lists the run’s log beside the site’s other logs', async () => {
    app = await mountSites();
    const siteId = await run('ghcr.io/acme/shop');
    useManagerUiStore().showLog(siteId, 'image-run');
    await until(() => byTestId('sites.logs.process.image-run')?.getAttribute('data-state') === 'checked');
    expect(textOf('sites.logs.process.image-run')).toBe('Image run');
  });
});
