import { getActivePinia } from 'pinia';
import { afterEach, describe, expect, it } from 'vitest';

import { renderBefore } from '#app/shell/__tests__/harness';
import CiResult from '../components/CiResult.vue';
import { ciOutcome } from '../composables/ci';
import {
  byTestId,
  click,
  mountDeploy,
  otherWindow,
  PROJECT_IDS,
  showDeploy,
  showTab,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// Deploy Phase 4 plan PR 11 (§3.6, DEPLOY-43; Q11, Q12): the target's CI tab against the mock's `deploy` scenario, where
// staging's Server is reached directly and production's only through a jump host. Set up plans the install; the plan
// names what goes on the Server, and its Copy deploy key shows the fingerprint and the secret's name, never the key,
// which main puts on the clipboard. Write workflow file says the path, writes nothing before the press, and sends the
// hash the user saw. `stale` offers Update. The gate note says CI deploys skip {brand}'s gate and its migration
// preview, and `copied: false` tells the user to rotate. From #411's review: the plan says the committed workflow
// names the host, port and login, that a public repository's Actions log shows the deploy's output, and that clipboard
// history or sync (macOS) may keep the key. Push-to-deploy reaches one Server for now.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STAGING = { projectId: PROJECT_IDS.shop, environmentKey: 'staging' };
/** Everything the window shows and its stores hold, as text. */
const everything = (): string =>
  `${document.body.textContent ?? ''}${JSON.stringify(getActivePinia()?.state.value ?? {})}`;

async function ciTab(environment = 'staging'): Promise<TestApp> {
  const mounted = await mountDeploy({ environment });
  await showDeploy(mounted, `deploy.target.${environment}`);
  await showTab('ci');
  await waitFor('deploy.ci.state');
  return mounted;
}

/** Sets up push-to-deploy on staging through the tab, as the user does; resolves the plan the window showed. */
async function install(mounted: TestApp): Promise<{ fingerprint: string }> {
  const plans = watchParams(mounted, 'deploy.ci.plan');
  await click('deploy.ci.install');
  await waitFor('deploy.ci.plan');
  expect(plans).toEqual([{ ...STAGING, action: 'install' }]);
  const fingerprint = textOf('deploy.ci.plan.fingerprint');
  await click('deploy.ci.plan.apply');
  if (byTestId('projects.confirm.run')) await click('projects.confirm.run');
  await waitFor('deploy.ci.result');
  return { fingerprint };
}

describe('the CI tab', () => {
  it('offers Set up on an environment without push-to-deploy, beside the gate note', async () => {
    app = await ciTab();
    expect(textOf('deploy.ci.state')).toBe('Not set up');
    expect(byTestId('deploy.ci.install')).not.toBeNull();
    expect(textOf('deploy.ci.gate')).toContain('release gate');
    expect(textOf('deploy.ci.gate')).toContain('migration preview');
    expect(textOf('deploy.ci.gate')).toContain('required checks');
    expect(byTestId('deploy.ci.workflow.write')).toBeNull();
  });

  it('says push-to-deploy reaches one Server for now, on an environment with several', async () => {
    app = await ciTab('fleet');
    expect(textOf('deploy.ci.several')).toContain('one Server');
    expect(byTestId('deploy.ci.install')).toBeNull();
  });

  it('says a Server behind a jump host can’t take CI deploys, and offers no Set up', async () => {
    app = await ciTab('production');
    expect(textOf('deploy.ci.problem')).toContain('jump host');
    expect(byTestId('deploy.ci.install')).toBeNull();
  });
});

describe('Copy deploy key', () => {
  it('shows the fingerprint and the secret’s name, never the key, and sends the hash the plan showed', async () => {
    app = await ciTab();
    const variable = (await otherWindow(app).deploy.ci.status(STAGING)).ciVariable;
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan');
    expect(textOf('deploy.ci.plan.fingerprint')).toMatch(/^SHA256:/);
    expect(textOf('deploy.ci.plan.variable')).toBe(variable);
    expect(textOf('deploy.ci.plan.apply')).toBe('Copy deploy key');
    expect(textOf('deploy.ci.plan.gate')).toContain('migration preview');
    expect(textOf('deploy.ci.plan.exposure')).toContain('host, port and login');
    expect(textOf('deploy.ci.plan.exposure')).toContain('Actions log');
    expect(textOf('deploy.ci.plan.clipboard')).toContain('macOS');
    const shown = textOf('deploy.ci.plan.fingerprint');

    const applied = watchParams(app, 'deploy.ci.apply');
    await click('deploy.ci.plan.apply');
    if (byTestId('projects.confirm.run')) await click('projects.confirm.run');
    await waitFor('deploy.ci.result');
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ hash: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown });
    expect(textOf('deploy.ci.result')).toContain(variable);
    expect(textOf('deploy.ci.result')).toContain(shown);
    expect(textOf('deploy.ci.result')).toContain('60 seconds');
    expect(everything()).not.toContain('PRIVATE KEY');

    await until(() => textOf('deploy.ci.state') === 'Set up');
    expect(textOf('deploy.ci.fingerprint')).toBe(shown);
    expect(textOf('deploy.ci.variable')).toBe(variable);
  });

  it('Cancel discards the plan and changes nothing', async () => {
    app = await ciTab();
    const discarded = watchParams(app, 'deploy.ci.discard');
    const applied = watchParams(app, 'deploy.ci.apply');
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan');
    await click('deploy.ci.plan.cancel');
    expect(discarded).toHaveLength(1);
    expect(applied).toEqual([]);
    expect(byTestId('deploy.ci.plan')).toBeNull();
    expect((await otherWindow(app).deploy.ci.status(STAGING)).state).toBe('none');
  });

  it('Revoke takes the key away and copies nothing', async () => {
    app = await ciTab();
    await install(app);
    await until(() => byTestId('deploy.ci.revoke') !== null);
    await click('deploy.ci.revoke');
    await waitFor('deploy.ci.plan');
    expect(byTestId('deploy.ci.plan.fingerprint')).toBeNull();
    expect(textOf('deploy.ci.plan.apply')).toBe('Revoke key');
    await click('deploy.ci.plan.apply');
    if (byTestId('projects.confirm.run')) await click('projects.confirm.run');
    await until(() => textOf('deploy.ci.state') === 'Not set up');
    expect(textOf('deploy.ci.result')).not.toContain('clipboard');
  });
});

describe('copied: false', () => {
  it('is its own outcome, apart from a copy and a revoke', () => {
    const result = { fingerprint: 'SHA256:abc', jobId: null };
    expect(ciOutcome('install', { ...result, copied: true })).toBe('copied');
    expect(ciOutcome('rotate', { ...result, copied: false })).toBe('notCopied');
    expect(ciOutcome('revoke', { fingerprint: null, copied: false, jobId: null })).toBe('revoked');
  });

  it('tells the user to rotate, and Rotate asks for a new key', async () => {
    app = await ciTab();
    const asked: string[] = [];
    const unmount = renderBefore(app, CiResult, {
      outcome: 'notCopied',
      fingerprint: 'SHA256:abc',
      variable: 'X_DEPLOY_KEY',
      onRotate: () => asked.push('rotate'),
    });
    const notice = await waitFor('deploy.ci.result');
    expect(notice.textContent).toContain('Rotate');
    expect(notice.textContent).not.toContain('60 seconds');
    (await waitFor('deploy.ci.result.rotate')).click();
    expect(asked).toEqual(['rotate']);
    unmount();
  });
});

describe('Write workflow file', () => {
  it('says the path, writes nothing before the press, and sends the hash the user saw', async () => {
    app = await ciTab();
    await install(app);
    const writes = watchParams(app, 'deploy.ci.writeWorkflow');
    const button = await waitFor('deploy.ci.workflow.write');
    const status = await otherWindow(app).deploy.ci.status(STAGING);
    expect(textOf('deploy.ci.workflow.path')).toBe(status.workflow.path);
    expect(textOf('deploy.ci.workflow.state')).toBe('Not written yet');
    expect(writes).toEqual([]);
    expect((await otherWindow(app).deploy.ci.status(STAGING)).workflow.state).toBe('absent');

    button.click();
    await until(() => writes.length === 1);
    expect(writes).toEqual([{ ...STAGING, hash: status.workflow.hash }]);
    await until(() => textOf('deploy.ci.workflow.state') === 'Up to date');
    expect(byTestId('deploy.ci.workflow.write')).toBeNull();
  });
});

describe('stale', () => {
  it('offers Update when the recipe changed since the script was installed, which plans the install again', async () => {
    app = await ciTab();
    await install(app);
    const client = otherWindow(app);
    const { section } = await client.deploy.recipe.get({ projectId: PROJECT_IDS.shop });
    if (section === null) throw new Error('shop has a recipe');
    await client.deploy.recipe.save({
      projectId: PROJECT_IDS.shop,
      section: { ...section, recipe: { ...section.recipe, keepReleases: section.recipe.keepReleases + 1 } },
    });
    await showTab('activity');
    await showTab('ci');
    await until(() => textOf('deploy.ci.state') === 'Out of date');
    expect(textOf('deploy.ci.stale')).toContain('recipe changed');
    const plans = watchParams(app, 'deploy.ci.plan');
    await click('deploy.ci.update');
    await waitFor('deploy.ci.plan');
    expect(plans).toEqual([{ ...STAGING, action: 'install' }]);
  });
});
