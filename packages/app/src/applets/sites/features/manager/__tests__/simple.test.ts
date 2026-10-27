import type { Site, SiteCheck } from '@suite/contracts';
import { createPinia, setActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';

import type { FeatureContext } from '#app/shell/types';
import { planRequest, userWorktreeSite } from '../composables/branch';
import { openInBrowser } from '../composables/commands';
import { attachManager } from '../composables/context';
import { nextPrepareStep } from '../composables/prepare';
import { worktreeSlug } from '../stores/worktrees';
import { useSitesStore } from '../stores/sites';
import { byTestId, mountSites, showSites, SITE_IDS, waitFor, type TestApp } from './helpers';

// Simple mode, idle-suspend and adopting worktrees (local sites Phase 3 plan §3.6, PR 19, with the #347 review's notes):
// Start's steps come in the plan's order; a branch running in the user's own worktree is never updated (that would
// detach its HEAD); Open in browser starts a suspended site first.

const check = (patch: Partial<SiteCheck>): SiteCheck => ({
  id: 'php',
  process: null,
  state: 'problem',
  problem: null,
  values: {},
  action: null,
  ...patch,
});

describe('nextPrepareStep', () => {
  it('takes the install, then Composer, then the packages, then the .env, and nothing a rung doesn’t offer', () => {
    const checks = [
      check({ id: 'env', action: 'prepareEnv' }),
      check({ id: 'vendor', action: 'composerInstall' }),
      check({ id: 'php', action: 'installPhp' }),
      check({ id: 'nodeModules', action: 'packagesInstall', state: 'warning' }),
    ];
    const order: string[] = [];
    let left = checks;
    for (let step = nextPrepareStep(left); step !== null; step = nextPrepareStep(left)) {
      order.push(step.action);
      left = left.filter((each) => each !== step.check);
    }
    expect(order).toEqual(['installPhp', 'composerInstall', 'packagesInstall', 'prepareEnv']);
    expect(
      nextPrepareStep([check({ action: 'copyEnvExample' }), check({ state: 'ok', action: 'installPhp' })]),
    ).toBeNull();
  });
});

describe('a branch in the user’s own worktree', () => {
  it('is never updated: Run branch offers no plan for it, and says why', () => {
    const adopted = {
      id: 'b1',
      projectId: 'p1',
      branch: { name: 'feature/x', worktreeOwner: 'user' as const },
    };
    const form: Parameters<typeof planRequest>[0] = {
      projectId: 'p1',
      environmentKey: null,
      text: 'feature/x',
      handed: null,
      pullRequest: null,
      database: 'copy',
    };

    expect(planRequest(form, [adopted])).toBeNull();
    expect(userWorktreeSite(form, [adopted])?.id).toBe('b1');
    expect(
      userWorktreeSite(form, [
        { ...adopted, branch: { name: 'feature/x', worktreeOwner: 'sites' as const } },
      ]),
    ).toBeNull();
  });

  it('names a worktree for its test id by its branch, else its folder', () => {
    expect(worktreeSlug({ path: '/code/shop-x', branch: 'feature/Login', head: 'a', siteId: null })).toBe(
      'feature-login',
    );
    expect(worktreeSlug({ path: '/code/shop-hotfix', branch: null, head: 'a', siteId: null })).toBe(
      'shop-hotfix',
    );
  });
});

describe('Open in browser', () => {
  it('starts a suspended site first, and opens it once it runs', async () => {
    setActivePinia(createPinia());
    const calls: string[] = [];
    attachManager({
      core: {
        sites: {
          start: () => {
            calls.push('start');
            return Promise.resolve({ state: 'running', processes: {} });
          },
        },
      },
      platform: {
        openExternal: (url: string) => {
          calls.push(`open ${url}`);
          return Promise.resolve();
        },
      },
      toasts: { show: () => undefined },
      i18n: { t: (key: string) => key },
    } as unknown as FeatureContext);
    const site = {
      id: 's1',
      url: 'http://shop.localhost:8180',
      directUrl: null,
      runtime: { state: 'stopped', processes: {}, suspended: true },
    } as unknown as Site;
    useSitesStore().sites = [site];

    await openInBrowser(site);

    expect(calls).toEqual(['start', 'open http://shop.localhost:8180']);
  });
});

describe('a suspended site’s header', () => {
  let app: TestApp;
  afterEach(() => app.unmount());

  it('says the next visit starts it again', async () => {
    app = await mountSites();
    await showSites(app);
    byTestId(`sites.sidebar.site.${SITE_IDS.shop}`)!.click();
    await waitFor('sites.header');
    expect(byTestId('sites.header.suspended')).toBeNull();

    const store = useSitesStore();
    store.sites = store.sites.map((site) =>
      site.id === SITE_IDS.shop
        ? { ...site, runtime: { ...site.runtime, state: 'stopped', suspended: true } }
        : site,
    );

    expect((await waitFor('sites.header.suspended')).textContent).toContain('next visit');
  });
});
