import type { DeployTarget } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { defineComponent, h, reactive, type Component } from 'vue';

import { renderBefore } from '#app/shell/__tests__/harness';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';
import DeployEmpty from '../components/DeployEmpty.vue';
import TargetToolbar from '../components/TargetToolbar.vue';
import { EMPTY_RUN_LOG } from '../composables/log';
import { useRunStore } from '../stores/run';
import { useTargetsStore } from '../stores/targets';
import {
  byTestId,
  click,
  hold,
  mountDeploy,
  showDeploy,
  showTab,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  watchResults,
  type TestApp,
} from './helpers';

// UI clarity, pass 2: a disabled button says why beside it, in the user's terms, and the reason changes, or goes, as
// its condition does. One test a component, on the mock's `deploy` scenario; a request held at the transport keeps a
// busy state on screen. Since the disabledReason rollout, the button also announces the same reason itself (`reasonOf`)
// and stays focusable while it's off (`inert`).

let app: TestApp | null = null;
let unmount: (() => void) | null = null;
afterEach(() => {
  unmount?.();
  unmount = null;
  app?.unmount();
  app = null;
});

/** Renders `component` before the app with props read on each render, so a test can change them. */
function renderLive(mounted: TestApp, component: Component, props: () => Record<string, unknown>): void {
  unmount = renderBefore(mounted, defineComponent({ setup: () => () => h(component, props()) }), {});
}

const reason = (testId: string): string | null => byTestId(testId)?.textContent?.trim() ?? null;
/** Off either way: disabled, or inert with its reason. */
const disabled = (testId: string): boolean =>
  inert(testId) || ((byTestId(testId) as HTMLButtonElement | null)?.disabled ?? false);

/** Opens staging's failed seeded run. */
async function failedRun(mounted: TestApp): Promise<void> {
  await showDeploy(mounted, 'deploy.target.staging');
  await click('deploy.activity.row.dep_seed_staging_2');
  await waitFor('deploy.run.investigate');
}

/** Starts a deploy of staging from the sheet and waits for its plan. */
async function plan(): Promise<void> {
  await click('deploy.toolbar.deploy');
  await waitFor('deploy.sheet.ref');
  await click('deploy.sheet.start');
  await until(() => byTestId('deploy.plan') !== null);
}

describe('the toolbar', () => {
  it('says why Deploy, Rollback and Checks are off, by the target’s problem, and nothing once it deploys', async () => {
    app = await mountDeploy();
    // The file's first workbench: it loads cold.
    await app.shell.commands.execute('app.switchApplet', { appletId: 'deploy' });
    await waitFor('deploy.target.staging', 30_000);
    const target = reactive<DeployTarget>({ ...useTargetsStore().target('staging')!, problem: 'noServer' });
    renderLive(app, TargetToolbar, () => ({ target, releases: null }));
    expect(disabled('deploy.toolbar.deploy')).toBe(true);
    expect(reason('deploy.toolbar.disabledReason')).toBe(
      'Staging can’t deploy until a server is linked to it.',
    );
    expect(reasonOf('deploy.toolbar.deploy')).toBe('Staging can’t deploy until a server is linked to it.');
    // Roll back… and Run checks are in the header's ··· menu, off with the same reason as their tooltip.
    await click('deploy.toolbar.more');
    for (const id of ['deploy.toolbar.rollback', 'deploy.toolbar.checks']) {
      expect(byTestId(id)?.hasAttribute('data-disabled')).toBe(true);
      expect(byTestId(id)?.getAttribute('title')).toBe(
        'Staging can’t deploy until a server is linked to it.',
      );
    }
    target.problem = 'severalServers';
    await until(() => reason('deploy.toolbar.disabledReason')?.includes('more than one server') === true);
    target.problem = 'recipeNotApproved';
    await until(() => !disabled('deploy.toolbar.deploy'));
    // The workbench's own toolbar says nothing either: staging deploys.
    expect(byTestId('deploy.toolbar.disabledReason')).toBeNull();
  });

  // The hunt of 2026-11-18: while the page says the problem with its fix, the toolbar doesn't say it again.
  it('leaves its line out while the page says why, and Deploy still says why', async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'deploy' });
    await waitFor('deploy.target.staging', 30_000);
    const target = reactive<DeployTarget>({ ...useTargetsStore().target('staging')!, problem: 'noSettings' });
    renderLive(app, TargetToolbar, () => ({ target, explained: true }));
    await until(() => disabled('deploy.toolbar.deploy'));
    expect(byTestId('deploy.toolbar.disabledReason')).toBeNull();
    expect(reasonOf('deploy.toolbar.deploy')).toBe(
      'Staging can’t deploy until the recipe says where it deploys to.',
    );
  });
});

describe('a button that is off (disabledReason rollout)', () => {
  it('takes focus, ignores click and Enter, and announces its reason', async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('app.switchApplet', { appletId: 'deploy' });
    await waitFor('deploy.target.staging', 30_000);
    const target = reactive<DeployTarget>({ ...useTargetsStore().target('staging')!, problem: 'noServer' });
    renderLive(app, TargetToolbar, () => ({ target, releases: null }));
    const deploy = byTestId('deploy.toolbar.deploy')!;
    deploy.focus();
    expect(document.activeElement).toBe(deploy);
    expect(deploy.hasAttribute('disabled')).toBe(false);
    deploy.click();
    deploy.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await flushPromises();
    // Pressed while on, it opens the Deploy sheet (`plan()` below).
    expect(byTestId('deploy.sheet.ref')).toBeNull();
    expect(reasonOf('deploy.toolbar.deploy')).toBe('Staging can’t deploy until a server is linked to it.');
  });
});

describe('an empty state', () => {
  it('says why its action is off, and nothing while it is on', async () => {
    app = await mountDeploy();
    const props = reactive<{ state: string; title: string; action: string; reason: string | null }>({
      state: 'demo',
      title: 'Nothing here.',
      action: 'Do it',
      reason: 'Why not.',
    });
    renderLive(app, DeployEmpty, () => ({ ...props }));
    expect(reason('deploy.empty.demo.disabledReason')).toBe('Why not.');
    expect(reasonOf('deploy.empty.demo.action')).toBe('Why not.');
    props.reason = null;
    await until(() => byTestId('deploy.empty.demo.disabledReason') === null);
    expect(disabled('deploy.empty.demo.action')).toBe(false);
  });
});

describe('Releases', () => {
  it('says the releases are being read while Refresh is off', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('releases');
    await waitFor('deploy.releases.refresh');
    await until(() => !disabled('deploy.releases.refresh'));
    const held = hold(app, 'deploy.releases.list');
    await click('deploy.releases.refresh');
    expect(reason('deploy.releases.disabledReason')).toBe('Reading the releases on the server…');
    expect(reasonOf('deploy.releases.refresh')).toBe('Reading the releases on the server…');
    held.release();
    await until(() => byTestId('deploy.releases.disabledReason') === null);
  });
});

describe('the Recipe tab', () => {
  it('says how many fields to fix while Save is off, and nothing once they are fixed', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('recipe');
    await click('deploy.recipe.edit');
    await waitFor('deploy.recipe.php');
    expect(byTestId('deploy.recipe.save.disabledReason')).toBeNull();
    await type('deploy.recipe.php', 'eight');
    expect(reason('deploy.recipe.save.disabledReason')).toBe('Fix the highlighted field first.');
    expect(reasonOf('deploy.recipe.save')).toBe('Fix the highlighted field first.');
    await type('deploy.recipe.php', '8.4');
    expect(byTestId('deploy.recipe.save.disabledReason')).toBeNull();
  });
});

describe('the Logs tab', () => {
  it('asks for a log to show once none is, and stops asking when one is', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('logs');
    await click('deploy.logs.segment.app');
    await until(() => byTestId('deploy.logs.source.app')?.getAttribute('aria-checked') === 'true');
    await click('deploy.logs.source.app');
    await until(() => disabled('deploy.logs.follow'));
    expect(reason('deploy.logs.disabledReason')).toContain('Pick a log below to follow it');
    expect(reasonOf('deploy.logs.follow')).toBe('Pick a log below to follow it or load its earlier lines.');
    await click('deploy.logs.source.app');
    await until(() => !disabled('deploy.logs.follow'));
    expect(reason('deploy.logs.disabledReason') ?? '').not.toContain('Pick a log');
  });
});

describe('the .env editor', () => {
  it('says there is nothing to save until a key changes', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('environment');
    await waitFor('deploy.env.key.OLD_FLAG');
    // UI design pass v2 (board OrbEnvFile): the reason in words, and no action pill until a key changes.
    expect(reason('deploy.env.save.disabledReason')).toBe('Change, add or remove a key to save.');
    expect(byTestId('deploy.env.bar')).toBeNull();
    await click('deploy.env.key.OLD_FLAG.remove');
    expect(byTestId('deploy.env.save.disabledReason')).toBeNull();
    expect(disabled('deploy.env.bar.action')).toBe(false);
  });
});

describe('the deploy key', () => {
  it('says it waits for the server while Create deploy key is off', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('environment');
    await waitFor('deploy.repoKey.create');
    const held = hold(app, 'deploy.repoKey.create');
    await click('deploy.repoKey.create');
    expect(reason('deploy.repoKey.disabledReason')).toBe('Waiting for the server to answer…');
    expect(reasonOf('deploy.repoKey.create')).toBe('Waiting for the server to answer…');
    held.release();
    await click('projects.confirm.run');
    await until(() => byTestId('deploy.repoKey.disabledReason') === null);
  });
});

describe('the plan', () => {
  it('asks for the override’s reason, says a block blocks, and says nothing once the plan can be approved', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await plan();
    expect(byTestId('deploy.plan.disabledReason')).toBeNull();
    const store = useRunStore();
    const shown = store.run!.plan!;
    // A required gate the core couldn't check: the plan asks why to go ahead.
    store.run = {
      ...store.run!,
      plan: {
        ...shown,
        warnings: [...shown.warnings, 'gateNotMet'],
        gates: [{ gate: 'review', mode: 'required', state: 'unknown', summary: 'QA', link: null, data: {} }],
      },
    };
    await until(
      () => reason('deploy.plan.disabledReason') === 'Give a reason for going ahead without the gate first.',
    );
    await type('deploy.plan.overrideReason', 'Hotfix for the outage');
    expect(byTestId('deploy.plan.disabledReason')).toBeNull();
    store.run = { ...store.run, plan: { ...shown, rung: { rung: 'block', source: 'team', team: null } } };
    await until(() => reason('deploy.plan.disabledReason') === 'Deploys to Staging are blocked (team).');
    expect(reasonOf('deploy.plan.approve')).toBe('Deploys to Staging are blocked (team).');
  });
});

describe('Checks', () => {
  it('says the checks are running while Run checks is off', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    const held = hold(app, 'deploy.inspect');
    await click('deploy.toolbar.more');
    await click('deploy.toolbar.checks');
    await waitFor('deploy.checks.run.disabledReason');
    expect(reason('deploy.checks.run.disabledReason')).toBe('The checks are running.');
    expect(reasonOf('deploy.checks.run')).toBe('The checks are running.');
    held.release();
    await until(() => byTestId('deploy.checks.run.disabledReason') === null);
  });
});

describe('the Deploy sheet', () => {
  it('says the deploy is starting while Start is off', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await click('deploy.toolbar.deploy');
    await waitFor('deploy.sheet.ref');
    const held = hold(app, 'deploy.start');
    await click('deploy.sheet.start');
    expect(reason('deploy.sheet.start.disabledReason')).toBe('Starting the deploy…');
    expect(reasonOf('deploy.sheet.start')).toBe('Starting the deploy…');
    held.release();
    await until(() => byTestId('deploy.sheet.start.disabledReason') === null);
  });

  it('starts nothing more when Enter is pressed in the field while Start is off', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await click('deploy.toolbar.deploy');
    const field = (await waitFor('deploy.sheet.ref')) as HTMLInputElement;
    const held = hold(app, 'deploy.start');
    const starts = watchParams(app, 'deploy.start');
    await click('deploy.sheet.start');
    expect(inert('deploy.sheet.start')).toBe(true);
    // A browser submits a form on Enter in its field by clicking its default button, unless that button is disabled
    // (HTML "implicit submission"). happy-dom doesn't, so this does what the browser would.
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    field.dispatchEvent(enter);
    const start = field.form?.querySelector<HTMLButtonElement>('[type="submit"]');
    expect(start?.dataset['testid']).toBe('deploy.sheet.start');
    if (!enter.defaultPrevented && !start!.disabled) start!.click();
    await flushPromises();
    expect(starts).toHaveLength(1);
    held.release();
    await until(() => byTestId('deploy.sheet.ref') === null);
    expect(starts).toHaveLength(1);
  });
});

describe('the recipe approval', () => {
  it('says it waits for the approval while Review and allow is off', async () => {
    app = await mountDeploy({ environment: 'production' });
    await showDeploy(app, 'deploy.approval');
    const held = hold(app, 'deploy.recipe.approve');
    await click('deploy.approval.review');
    expect(reason('deploy.approval.review.disabledReason')).toBe('Waiting for the approval to finish…');
    expect(reasonOf('deploy.approval.review')).toBe('Waiting for the approval to finish…');
    held.release();
    await until(() => byTestId('deploy.approval.review.disabledReason') === null);
  });
});

describe('Investigate', () => {
  it('says the keys are being compared while the comparison is off', async () => {
    app = await mountDeploy();
    await failedRun(app);
    const held = hold(app, 'deploy.env.changedSince');
    await click('deploy.run.investigate.envKeys');
    expect(reason('deploy.run.investigate.envKeys.disabledReason')).toContain('Comparing the .env keys');
    expect(reasonOf('deploy.run.investigate.envKeys')).toContain('Comparing the .env keys');
    held.release();
    await until(() => byTestId('deploy.run.investigate.envKeys.disabledReason') === null);
  });
});

describe('the run log', () => {
  it('says there is nothing to copy while the log has no lines', async () => {
    app = await mountDeploy();
    await failedRun(app);
    // v2 (board OrbDeployFail): a failed run's log opens from Logs.
    await click('deploy.run.showLog');
    await until(() => !disabled('deploy.run.copy'));
    expect(byTestId('deploy.run.copy.disabledReason')).toBeNull();
    useRunStore().log = EMPTY_RUN_LOG;
    await until(
      () => reason('deploy.run.copy.disabledReason') === 'Nothing to copy yet: the log has no lines.',
    );
    expect(reasonOf('deploy.run.copy')).toBe('Nothing to copy yet: the log has no lines.');
  });
});

describe('smoke checks', () => {
  it('says the checks are running while Run is off, and nothing once they finish', async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('deploy.runSmokeChecks', {
      payload: { deployId: 'dep_seed_staging_1' },
    });
    await waitFor('deploy.smoke.run');
    expect(byTestId('deploy.smoke.run.disabledReason')).toBeNull();
    const held = hold(app, 'deploy.smoke.run');
    await click('deploy.smoke.run');
    expect(reason('deploy.smoke.run.disabledReason')).toBe('The smoke checks are running.');
    expect(reasonOf('deploy.smoke.run')).toBe('The smoke checks are running.');
    held.release();
    await until(() => textOf('deploy.smoke.state') === 'Failed');
    await until(() => byTestId('deploy.smoke.run.disabledReason') === null);
  });
});

describe('the CI tab', () => {
  it('says it waits for the server while its buttons and the plan’s apply are off', async () => {
    app = await mountDeploy();
    const statuses = watchResults(app, 'deploy.ci.status');
    await showDeploy(app, 'deploy.target.staging');
    await showTab('ci');
    await waitFor('deploy.ci.install');
    const planned = hold(app, 'deploy.ci.plan');
    await click('deploy.ci.install');
    expect(reason('deploy.ci.disabledReason')).toBe('Waiting for the server to answer…');
    expect(reasonOf('deploy.ci.install')).toBe('Waiting for the server to answer…');
    planned.release();
    await waitFor('deploy.ci.plan');
    expect(byTestId('deploy.ci.disabledReason')).toBeNull();
    expect(byTestId('deploy.ci.plan.apply.disabledReason')).toBeNull();
    const applied = hold(app, 'deploy.ci.apply');
    await click('deploy.ci.plan.apply');
    expect(reason('deploy.ci.plan.apply.disabledReason')).toBe('Waiting for the server to answer…');
    expect(reasonOf('deploy.ci.plan.apply')).toBe('Waiting for the server to answer…');
    applied.release();
    if (await waitFor('projects.confirm.run').catch(() => null)) await click('projects.confirm.run');
    const read = statuses.length;
    await waitFor('deploy.ci.result');
    expect(byTestId('deploy.ci.disabledReason')).toBeNull();
    // The tab reads the status again after the apply.
    await until(() => statuses.length > read);
  });
});
