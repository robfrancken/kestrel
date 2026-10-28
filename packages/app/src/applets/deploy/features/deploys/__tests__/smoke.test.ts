import { suiteError } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { failureText } from '../composables/context';
import { smokeExpectText, smokeResultText } from '../composables/smoke-view';
import { useDeployUiStore } from '../stores/ui';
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

// Deploy Phase 4 plan §3.1.2 and PR 3 (DEPLOY-38, workflow 10): the smoke checks in a deploy's run view and the
// environment's Smoke checks tab, against the mock's `deploy` scenario (staging's live release is dep_seed_staging_1;
// its three checks: users passes, queue returns a string, orders-today fails). The hand-off opens the checks and runs
// nothing; Run runs them on the press; results show as text, never the server's; a failed run offers Roll back…, which
// opens the environment's Releases, the rollback flow that already exists.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const LIVE = 'dep_seed_staging_1';

/** Opens the live deploy through the hand-off, as a notification or a link does. */
async function openAtSmoke(a: TestApp): Promise<void> {
  await a.shell.commands.execute('deploy.runSmokeChecks', { payload: { deployId: LIVE } });
  await waitFor('deploy.smoke');
}

describe('the hand-off', () => {
  it('deploy.runSmokeChecks opens the deploy at its smoke checks and runs nothing', async () => {
    app = await mountDeploy();
    const ran = watchParams(app, 'deploy.smoke.run');
    await openAtSmoke(app);
    expect(app.shell.workspace.activeApplet).toBe('deploy');
    expect(useDeployUiStore().runId).toBe(LIVE);
    // The recipe's checks, not run yet, and the button that runs them.
    expect(textOf('deploy.smoke.check.users')).toContain('Users table answers');
    expect(textOf('deploy.smoke.check.users')).toContain('Not run');
    expect(byTestId('deploy.smoke.run')).not.toBeNull();
    expect(document.activeElement?.getAttribute('data-testid')).toBe('deploy.smoke.title');
    expect(ran).toEqual([]);
  });
});

describe('running the checks', () => {
  it('runs them on the press, once, and shows each result as text', async () => {
    app = await mountDeploy();
    const ran = watchParams(app, 'deploy.smoke.run');
    await openAtSmoke(app);
    await click('deploy.smoke.run');
    await until(() => textOf('deploy.smoke.state') === 'Failed');
    expect(ran).toEqual([{ deployId: LIVE }]);
    expect(textOf('deploy.smoke.counts')).toBe('2 passed · 1 failed');
    expect(textOf('deploy.smoke.check.users')).toContain('Passed');
    expect(textOf('deploy.smoke.check.users')).toContain('1 row · first value 1');
    expect(textOf('deploy.smoke.check.orders-today')).toContain('Failed');
    expect(textOf('deploy.smoke.check.orders-today')).toContain('1 row · first value 0');
    // The code check returned a string: its type, never its text.
    expect(textOf('deploy.smoke.check.queue')).toContain('Returned a string');
    expect(textOf('deploy.smoke')).not.toContain('redis');
  });

  it('offers Roll back… after a failure, which opens the environment’s Releases and rolls nothing back', async () => {
    app = await mountDeploy();
    const rolledBack = watchParams(app, 'deploy.rollback');
    await openAtSmoke(app);
    await click('deploy.smoke.run');
    await waitFor('deploy.smoke.rollback');
    await click('deploy.smoke.rollback');
    const ui = useDeployUiStore();
    await until(() => ui.runId === null);
    expect(ui.tab).toBe('releases');
    expect(ui.shownKey).toBe('staging');
    expect(rolledBack).toEqual([]);
  });

  it('shows a check’s name as the text it is, never as markup', async () => {
    app = await mountDeploy();
    const { section } = await app.shell.core.client.deploy.recipe.get({ projectId: PROJECT_IDS.shop });
    const checks = section!.recipe.smoke!.checks.map((check) =>
      check.id === 'users' ? { ...check, name: '<b id="injected">Users</b>' } : check,
    );
    await app.shell.core.client.deploy.recipe.save({
      projectId: PROJECT_IDS.shop,
      section: { ...section!, recipe: { ...section!.recipe, smoke: { checks } } },
    });
    await app.shell.core.client.deploy.recipe.approve({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
    });
    await openAtSmoke(app);
    await until(() => textOf('deploy.smoke.check.users').includes('<b id="injected">Users</b>'));
    expect(document.getElementById('injected')).toBeNull();
  });
});

describe('the Smoke checks tab', () => {
  it('lists the environment’s runs, newest first, and Run checks its live release', async () => {
    app = await mountDeploy();
    await showDeploy(app, 'deploy.target.staging');
    await showTab('smoke');
    await waitFor('deploy.smoke.none');
    const ran = watchParams(app, 'deploy.smoke.run');
    await click('deploy.smoke.run');
    await until(() => textOf('deploy.smoke.state') === 'Failed');
    expect(ran).toEqual([{ deployId: LIVE }]);
    // Another window's run lands in the list too.
    await otherWindow(app).deploy.smoke.run({ deployId: LIVE });
    await until(() => document.querySelectorAll('[data-testid^="deploy.smoke.history."]').length === 2);
    const rows = [...document.querySelectorAll('[data-testid^="deploy.smoke.history."]')];
    expect(rows[0]?.textContent).toContain('Failed');
    expect(rows[0]?.textContent).toContain('2 passed · 1 failed');
  });
});

describe('the words', () => {
  const t = (key: string, values?: Record<string, unknown>) =>
    `${key}${values ? JSON.stringify(values) : ''}`;

  it('says what a result kept, and why a check didn’t run, from the locale', () => {
    const base = { id: 'a', name: 'A', ms: 3 };
    expect(
      smokeResultText(
        {
          ...base,
          kind: 'sql',
          status: 'error',
          reason: 'refusedWrite',
          rows: null,
          value: null,
          matched: null,
          errorCode: null,
        },
        t,
      ),
    ).toBe('deploy.smoke.reason.refusedWrite');
    expect(
      smokeResultText(
        {
          ...base,
          kind: 'sql',
          status: 'error',
          reason: 'failed',
          rows: null,
          value: null,
          matched: null,
          errorCode: '42P01',
        },
        t,
      ),
    ).toBe('deploy.smoke.result.errorCode{"code":"42P01"}');
    expect(
      smokeResultText(
        {
          ...base,
          kind: 'code',
          status: 'failed',
          reason: 'failed',
          valueType: null,
          value: null,
          exception: 'App\\Boom',
        },
        t,
      ),
    ).toBe('deploy.smoke.result.threw{"exception":"App\\\\Boom"}');
    expect(
      smokeResultText(
        {
          ...base,
          kind: 'code',
          status: 'passed',
          reason: null,
          valueType: 'int',
          value: 3,
          exception: null,
        },
        t,
      ),
    ).toBe('deploy.smoke.result.returnedValue{"type":"deploy.smoke.valueType.int","value":"3"}');
  });

  it('says what each check expects', () => {
    expect(smokeExpectText({ id: 'a', name: 'A', kind: 'sql', sql: 'select 1', expect: 'noRows' }, t)).toBe(
      'deploy.smoke.expect.noRows',
    );
    expect(
      smokeExpectText(
        { id: 'a', name: 'A', kind: 'sql', sql: 'select 1', expect: { op: 'gt', value: 0 } },
        t,
      ),
    ).toBe('deploy.smoke.expect.compare{"op":"deploy.smoke.op.gt","value":"0"}');
    expect(
      smokeExpectText({ id: 'a', name: 'A', kind: 'code', code: 'return 1;', expect: 'truthy' }, t),
    ).toBe('deploy.smoke.expect.truthy');
  });

  it('words the core’s refusals of a run', async () => {
    app = await mountDeploy();
    const { global } = app.shell.i18n;
    const i18n = { t: (key: string, values?: Record<string, unknown>) => global.t(key, values ?? {}) };
    const refused = (reason: string) =>
      failureText(suiteError('INVALID_INPUT', 'x', { data: { reason } }), i18n);
    // The core refuses notCurrent for three cases (review of #404, #409): each is named.
    expect(refused('notCurrent')).toBe(
      'Smoke checks run only against the release that’s live now: not while another deploy is in progress, and not for a deploy that went to another server or path.',
    );
    expect(refused('noSmokeChecks')).toBe('The deploy recipe lists no smoke checks.');
    // refusedWrite also stands for code checks where the environment's execute rung is block.
    expect(i18n.t('deploy.smoke.reason.refusedWrite')).toBe(
      'Refused: a smoke check may only read, or running code is blocked in this environment.',
    );
  });
});
