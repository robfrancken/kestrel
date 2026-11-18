import { suiteError, toSuiteError, type DeployCiPlan } from '@suite/contracts';
import { getActivePinia } from 'pinia';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderBefore } from '#app/shell/__tests__/harness';
import CiResult from '../components/CiResult.vue';
import CiTab from '../components/CiTab.vue';
import { ciOutcome, ciProviderKey, ciRefusal } from '../composables/ci';
import { useTargetsStore } from '../stores/targets';
import {
  byTestId,
  click,
  mountDeploy,
  otherWindow,
  PROJECT_IDS,
  SAVED_SERVER_IDS,
  showDeploy,
  showTab,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  watchResults,
  watchToasts,
  type TestApp,
} from './helpers';

// Deploy Phase 4 plan PR 11 (§3.6, DEPLOY-43; Q11, Q12): the target's CI tab against the mock's `deploy` scenario,
// where staging's Server is reached directly and production's only through a jump host. Set up plans the install; the
// plan names what goes on the Server, and its Install key and copy it shows the fingerprint and the secret's name,
// never the key, which main puts on the clipboard. Write workflow file says the path, writes nothing before the press,
// and sends the hash the user saw. `stale` offers Update. The gate note says CI deploys skip {brand}'s gate and its
// migration preview, and `copied: false` tells the user to rotate. From #411's review: the plan says the committed
// workflow names the host, port and login, that a public repository's Actions log shows the deploy's output, and that
// clipboard history or sync (macOS) may keep the key. From #418's review: a
// Project or environment switch discards the open plan and reads the status again; a plan the core refuses as changed
// or expired offers Plan again; a workflow that changed since it was read is read again; a status that fails to load
// offers Retry; and a ciNeedsDirectSsh refusal shows the tab's own line as its notice. A rotate asks first at every level, naming the
// Server and the CI secret (UI clarity audit 32). From #533's review: Update installs over the Server's key, so it
// replaces that key and asks the same way, and a double click on the apply button asks once.
//
// 2.69.0 (brief 2026-11-14, B3), on the mock's fleet environment (web-1, the migrate one, and web-2): the plan and the
// tab list every Server and jump host with its key line and state; GitLab CI beside GitHub Actions, remembered per
// environment, with the include line to Copy.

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
  expect(plans).toEqual([{ ...STAGING, provider: 'github', action: 'install' }]);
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

  it('says a jump host saved by its ssh config name alone can’t be taken, and offers no Set up', async () => {
    app = await ciTab('production');
    expect(textOf('deploy.ci.problem')).toContain('ssh config name alone');
    expect(byTestId('deploy.ci.install')).toBeNull();
  });
});

describe('Install key and copy it', () => {
  it('shows the fingerprint and the secret’s name, never the key, and sends the hash the plan showed', async () => {
    app = await ciTab();
    const variable = (await otherWindow(app).deploy.ci.status(STAGING)).ciVariable;
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan');
    expect(textOf('deploy.ci.plan.fingerprint')).toMatch(/^SHA256:/);
    expect(textOf('deploy.ci.plan.variable')).toBe(variable);
    expect(textOf('deploy.ci.plan.apply')).toBe('Install key on shop-staging and copy it');
    expect(textOf('deploy.ci.plan.applyHint')).toBe('Changes the server now.');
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

describe('Rotate', () => {
  it('names the Server, says CI fails until its secret is updated, and asks first at every level', async () => {
    app = await ciTab();
    await install(app);
    await until(() => byTestId('deploy.ci.rotate') !== null);
    await click('deploy.ci.rotate');
    await waitFor('deploy.ci.plan');
    expect(textOf('deploy.ci.plan.apply')).toBe('Replace key on shop-staging and copy it');
    expect(textOf('deploy.ci.plan.applyHint')).toContain('CI fails until you update its secret');

    const applied = watchParams(app, 'deploy.ci.apply');
    const confirm = vi.spyOn(app.shell.featureContext.dialogs, 'confirm').mockResolvedValueOnce(false);
    await click('deploy.ci.plan.apply');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Replace the deploy key on shop-staging?',
        confirmLabel: 'Replace key on shop-staging',
        destructive: true,
      }),
    );
    const variable = textOf('deploy.ci.plan.variable');
    expect(confirm.mock.calls[0]?.[0].message).toContain(variable);
    // Cancel leaves the plan open and the Server as it was.
    expect(applied).toEqual([]);
    expect(byTestId('deploy.ci.plan')).not.toBeNull();

    confirm.mockResolvedValueOnce(true);
    const statuses = watchResults(app, 'deploy.ci.status');
    await click('deploy.ci.plan.apply');
    if (byTestId('projects.confirm.run')) await click('projects.confirm.run');
    await waitFor('deploy.ci.result');
    expect(applied).toHaveLength(1);
    // The tab reads the status again after the apply.
    await until(() => statuses.length > 0);
    expect(textOf('deploy.ci.state')).toBe('Set up');
  });
});

describe('copied: false', () => {
  it('is its own outcome, apart from a copy and a revoke', () => {
    expect(ciOutcome('install', { copied: true })).toBe('copied');
    expect(ciOutcome('rotate', { copied: false })).toBe('notCopied');
    expect(ciOutcome('revoke', { copied: false })).toBe('revoked');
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
    expect(writes).toEqual([{ ...STAGING, provider: 'github', hash: status.workflow.hash }]);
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
    expect(plans).toEqual([{ ...STAGING, provider: 'github', action: 'install' }]);

    // The install replaces the key the Server has, so it reads and asks as a rotate does.
    expect(textOf('deploy.ci.plan.apply')).toBe('Replace key on shop-staging and copy it');
    expect(textOf('deploy.ci.plan.applyHint')).toContain('CI fails until you update its secret');
    const applied = watchParams(app, 'deploy.ci.apply');
    const confirm = vi.spyOn(app.shell.featureContext.dialogs, 'confirm').mockResolvedValueOnce(false);
    await click('deploy.ci.plan.apply');
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Replace key on shop-staging', destructive: true }),
    );
    expect(applied).toEqual([]);
    expect(byTestId('deploy.ci.plan')).not.toBeNull();
  });
});

describe('a double click on apply', () => {
  it('asks once and applies once', async () => {
    app = await ciTab();
    await install(app);
    await until(() => byTestId('deploy.ci.rotate') !== null);
    await click('deploy.ci.rotate');
    await waitFor('deploy.ci.plan');
    const applied = watchParams(app, 'deploy.ci.apply');
    const statuses = watchResults(app, 'deploy.ci.status');
    let answer: (yes: boolean) => void = () => undefined;
    const confirm = vi
      .spyOn(app.shell.featureContext.dialogs, 'confirm')
      .mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)));
    byTestId('deploy.ci.plan.apply')?.click();
    byTestId('deploy.ci.plan.apply')?.click();
    expect(confirm).toHaveBeenCalledTimes(1);
    answer(true);
    await until(() => byTestId('projects.confirm.run') !== null || byTestId('deploy.ci.result') !== null);
    if (byTestId('projects.confirm.run')) await click('projects.confirm.run');
    await waitFor('deploy.ci.result');
    expect(applied).toHaveLength(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    // The tab reads the status again after the apply.
    await until(() => statuses.length > 0);
  });
});

describe('a Project or environment switch', () => {
  /** The CI tab on shop's staging, drawn on its own so it stays mounted while the Project changes under it. */
  async function standalone(mounted: TestApp): Promise<() => void> {
    await showDeploy(mounted, 'deploy.target.staging');
    const store = useTargetsStore();
    await until(() => store.target('staging') !== null);
    const unmount = renderBefore(mounted, CiTab, { target: store.target('staging') });
    await waitFor('deploy.ci.state');
    return unmount;
  }

  it('discards the open plan, clears the status and reads it again for the new Project', async () => {
    app = await mountDeploy();
    const unmount = await standalone(app);
    const discarded = watchParams(app, 'deploy.ci.discard');
    const planned = watchResults(app, 'deploy.ci.plan') as DeployCiPlan[];
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan');
    const statuses = watchParams(app, 'deploy.ci.status');

    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.oldShop, environmentKey: 'staging' });
    await until(() => discarded.length === 1);
    expect(discarded).toEqual([{ planId: planned[0]?.planId }]);
    expect(byTestId('deploy.ci.plan')).toBeNull();
    expect(byTestId('deploy.ci.plan.apply')).toBeNull();
    expect(byTestId('deploy.ci.state')).toBeNull();
    await until(() => statuses.length === 1);
    expect(statuses).toEqual([
      { projectId: PROJECT_IDS.oldShop, environmentKey: 'staging', provider: 'github' },
    ]);

    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
    await until(() => textOf('deploy.ci.state') === 'Not set up');
    expect(discarded).toHaveLength(1);
    expect((await otherWindow(app).deploy.ci.status(STAGING)).state).toBe('none');
    unmount();
  });

  it('offers Retry when the status fails to load, which reads it again', async () => {
    app = await mountDeploy();
    const unmount = await standalone(app);
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.oldShop, environmentKey: 'staging' });
    const retry = await waitFor('deploy.ci.retry');
    expect(textOf('deploy.ci.loadFailed')).toContain('Couldn’t read push-to-deploy');
    const statuses = watchParams(app, 'deploy.ci.status');
    retry.click();
    await until(() => statuses.length === 1);
    expect(statuses).toEqual([
      { projectId: PROJECT_IDS.oldShop, environmentKey: 'staging', provider: 'github' },
    ]);
    unmount();
  });
});

describe('a plan or workflow that changed', () => {
  it('offers Plan again when the core no longer holds the plan, and plans the same action', async () => {
    app = await ciTab();
    const planned = watchResults(app, 'deploy.ci.plan') as DeployCiPlan[];
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan');
    await otherWindow(app).deploy.ci.discard({ planId: planned[0]?.planId ?? '' });
    const toasts = watchToasts(app);

    await click('deploy.ci.plan.apply');
    await waitFor('deploy.ci.planChanged');
    expect(byTestId('deploy.ci.plan')).toBeNull();
    expect(toasts).toEqual([]);
    expect(textOf('deploy.ci.planChanged')).toContain('Plan again');

    const plans = watchParams(app, 'deploy.ci.plan');
    await click('deploy.ci.planAgain');
    await waitFor('deploy.ci.plan');
    expect(plans).toEqual([{ ...STAGING, provider: 'github', action: 'install' }]);
    expect(byTestId('deploy.ci.planChanged')).toBeNull();
  });

  it('reads the workflow again when it changed since the tab read it, and writes nothing', async () => {
    app = await ciTab();
    const planned = watchResults(app, 'deploy.ci.plan') as DeployCiPlan[];
    await install(app);
    await waitFor('deploy.ci.workflow.write');
    // The text the applied plan held, while its hash is the one the status names (review of #418), behind Show the file.
    expect(byTestId('deploy.ci.workflow.text')).toBeNull();
    await click('deploy.ci.workflow.show');
    const shown = await waitFor('deploy.ci.workflow.text');
    expect(shown.tagName).toBe('PRE');
    expect(shown.textContent).toBe(planned[0]?.workflow?.text);
    const client = otherWindow(app);
    const { section } = await client.deploy.recipe.get({ projectId: PROJECT_IDS.shop });
    const staging = section?.environments['staging'];
    if (section === null || staging === undefined) throw new Error('shop has a recipe with staging');
    await client.deploy.recipe.save({
      projectId: PROJECT_IDS.shop,
      section: {
        ...section,
        environments: { ...section.environments, staging: { ...staging, branch: 'release' } },
      },
    });
    const toasts = watchToasts(app);
    const statuses = watchParams(app, 'deploy.ci.status');

    await click('deploy.ci.workflow.write');
    // A decision to make: the tab's notice, not a toast (UI-14).
    await until(() => byTestId('deploy.ci.notice') !== null);
    expect(byTestId('deploy.ci.notice')?.dataset['tone']).toBe('needsYou');
    expect(byTestId('deploy.ci.notice')?.textContent).toContain('nothing was written');
    expect(toasts).toEqual([]);
    await until(() => statuses.length === 1);
    expect((await client.deploy.ci.status(STAGING)).workflow.state).toBe('absent');
    // Another hash: the text the tab kept isn't the workflow's any more.
    await until(() => byTestId('deploy.ci.workflow.text') === null);
    expect(byTestId('deploy.ci.workflow.show')).toBeNull();
  });
});

describe('ciNeedsDirectSsh', () => {
  it('words the refusal with the tab’s own line, which names the environment', async () => {
    app = await mountDeploy();
    const refused = toSuiteError(
      suiteError('INVALID_INPUT', 'A jump host can’t be taken', { data: { reason: 'ciNeedsDirectSsh' } }),
    );
    expect(ciRefusal(refused, 'Fleet')).toContain('Fleet’s Servers');
    expect(ciRefusal(toSuiteError(suiteError('IO_ERROR', 'disk')), 'Fleet')).toBeNull();
  });
});

describe('several Servers and jump hosts (2.69.0)', () => {
  /** Applies the plan shown: fleet's deploy rung asks to type its name. */
  async function approveFleet(): Promise<void> {
    await click('deploy.ci.plan.apply');
    await type('projects.confirm.typed', 'fleet');
    await click('projects.confirm.run');
  }

  it('plans every Server with its script and key line, the migrate one first, and lists their states', async () => {
    app = await ciTab('fleet');
    const planned = watchResults(app, 'deploy.ci.plan') as DeployCiPlan[];
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan');
    const [plan] = planned;
    const [web1, web2] = plan!.servers;
    expect(textOf(`deploy.ci.plan.server.${web1!.serverId}`)).toContain('web-1');
    expect(textOf(`deploy.ci.plan.server.${web1!.serverId}`)).toContain('runs the migrations');
    expect(textOf(`deploy.ci.plan.server.${web2!.serverId}`)).not.toContain('migrations');
    await click(`deploy.ci.plan.show.keyLine.${web2!.serverId}`);
    expect(textOf(`deploy.ci.plan.keyLine.${web2!.serverId}`)).toBe(web2!.keyLine);
    expect(textOf('deploy.ci.plan.apply')).toContain('web-1, web-2');
    await approveFleet();
    await waitFor('deploy.ci.result');
    await waitFor('deploy.ci.places');
    for (const server of [web1!, web2!])
      expect(textOf(`deploy.ci.place.server.${server.serverId}`)).toContain('Set up');
  });

  it('offers GitLab CI beside GitHub Actions, remembers it, and shows the include line with Copy', async () => {
    app = await ciTab('fleet');
    const statuses = watchParams(app, 'deploy.ci.status');
    expect(byTestId('deploy.ci.provider.github')?.getAttribute('data-state')).toBe('on');
    await click('deploy.ci.provider.gitlab');
    await until(() => statuses.some((params) => (params as { provider?: string }).provider === 'gitlab'));
    expect(await otherWindow(app).uiState.get({ key: ciProviderKey(PROJECT_IDS.shop, 'fleet') })).toEqual({
      value: 'gitlab',
    });
    const planned = watchResults(app, 'deploy.ci.plan') as DeployCiPlan[];
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan');
    expect(planned[0]?.provider).toBe('gitlab');
    expect(textOf('deploy.ci.plan.secret')).toContain('type File, Protected');
    expect(textOf('deploy.ci.plan.exposure')).toContain('job log');
    await approveFleet();
    await waitFor('deploy.ci.include');
    const path = planned[0]!.workflow!.path;
    expect(path).toMatch(/^\.gitlab\/ci\//);
    expect(textOf('deploy.ci.include.text')).toBe(`include:\n  - local: '${path}'`);
    expect(textOf('deploy.ci.step.secret')).toContain('File-type CI/CD variable');
    const write = vi.spyOn(app.shell.platform.clipboard, 'writeText').mockResolvedValue(undefined);
    await click('deploy.ci.include.copy');
    expect(write).toHaveBeenCalledWith(`include:\n  - local: '${path}'\n`);
    // Another environment's tab reads its own remembered choice.
    await otherWindow(app).uiState.set({ key: ciProviderKey(PROJECT_IDS.shop, 'staging'), value: 'gitlab' });
    app.shell.workspace.setActiveProject(STAGING);
    await until(() =>
      statuses.some((params) => (params as { environmentKey: string }).environmentKey === 'staging'),
    );
    expect(statuses.at(-1)).toEqual({ ...STAGING, provider: 'gitlab' });
  });

  it('gives a jump host a line that only opens a tunnel, and lists it with its state', async () => {
    app = await ciTab('fleet');
    const client = otherWindow(app);
    const web2 = (await client.servers.list()).find((server) => server.id === SAVED_SERVER_IDS.web2)!;
    const { id, ...draft } = web2;
    const hop = {
      alias: null,
      host: 'bastion.example.com',
      port: 2222,
      user: 'jump',
      auth: 'agent' as const,
    };
    await client.servers.update({ id, draft: { ...draft, jumpHosts: [{ ...hop, keyFile: null }] } });
    const planned = watchResults(app, 'deploy.ci.plan') as DeployCiPlan[];
    await click('deploy.ci.install');
    await waitFor('deploy.ci.plan.jump.0');
    expect(textOf('deploy.ci.plan.jump.0')).toContain('jump@bastion.example.com:2222');
    expect(textOf('deploy.ci.plan.jump.0')).toContain('never gives a shell');
    await click('deploy.ci.plan.show.jumpLine.0');
    const line = textOf('deploy.ci.plan.jumpLine.0');
    expect(line).toBe(planned[0]!.jumps[0]!.keyLine);
    for (const part of [
      'restrict',
      'port-forwarding',
      'permitopen="web-2.shop.example.com:22"',
      'command="/bin/false"',
    ])
      expect(line).toContain(part);
    await approveFleet();
    await waitFor('deploy.ci.place.jump.0');
    expect(textOf('deploy.ci.place.jump.0')).toContain('jump@bastion.example.com:2222');
    expect(textOf('deploy.ci.place.jump.0')).toContain('Set up');
  });
});
