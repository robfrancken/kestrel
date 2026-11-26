import { DEFAULT_SAFETY_LADDER } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { availableLevels, defaultLevel, effectiveLevel } from '../composables/levels';
import { useTargetsStore } from '../stores/targets';
import {
  byTestId,
  chooseLevel,
  chooseTarget,
  click,
  levelOffered,
  mountCode,
  openMenu,
  openScratchpad,
  otherWindow,
  plainPhpProject,
  settle,
  showCode,
  shownLevel,
  type TestApp,
  until,
  waitFor,
  watchParams,
} from './helpers';

// Code C8a task 4, Review Focus 2: the level control's defaults follow the environment's effective policy (production
// starts Read-only, local, staging and global runs start at Write), a choice holds only for the target it was made
// for, and plain PHP offers only Write and says why.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

describe('the default level', () => {
  const laravel = { readOnlyByDefault: true, inProject: true, laravel: true };

  it("starts Read-only where the environment's policy says so, in a Project, on Laravel", () => {
    expect(defaultLevel(laravel)).toBe('readOnly');
    expect(defaultLevel({ ...laravel, readOnlyByDefault: false })).toBe('write');
  });

  it('starts at Write outside a Project and for plain PHP', () => {
    expect(defaultLevel({ ...laravel, inProject: false })).toBe('write');
    expect(defaultLevel({ ...laravel, laravel: false })).toBe('write');
  });

  it('offers only Write for plain PHP, but never turns a chosen level into Write: the core refuses it', () => {
    expect(availableLevels(true)).toEqual(['readOnly', 'dryRun', 'write']);
    expect(availableLevels(false)).toEqual(['write']);
    expect(effectiveLevel('dryRun', laravel)).toBe('dryRun');
    expect(effectiveLevel('dryRun', { ...laravel, laravel: false })).toBe('dryRun');
    expect(effectiveLevel('readOnly', { ...laravel, laravel: false })).toBe('readOnly');
    expect(effectiveLevel(undefined, laravel)).toBe('readOnly');
    expect(effectiveLevel(undefined, { ...laravel, laravel: false })).toBe('write');
  });
});

describe('the level control', () => {
  it('starts Read-only on production and at Write on local and staging, and resets when the target moves', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await waitFor('code.level.group');
    await until(() => shownLevel() === 'write');
    // UI clarity audit item 58: Run is named for the level.
    const runLabel = (): string => byTestId('code.toolbar.run')?.getAttribute('aria-label') ?? '';
    expect(runLabel()).toBe('Run and commit');
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly');
    expect(runLabel()).toBe('Run read-only');
    // Chosen by hand, it holds for production only.
    await chooseLevel('write');
    await until(() => shownLevel() === 'write');
    await chooseTarget('code.target.environment.staging');
    await until(() => shownLevel() === 'write');
    await chooseLevel('dryRun');
    await until(() => shownLevel() === 'dryRun');
    expect(runLabel()).toBe('Dry run');
    // Never carried to another environment: production starts Read-only again.
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly');
    await chooseTarget('code.target.environment.staging');
    await until(() => shownLevel() === 'write');
  });

  it('keeps the level when it is chosen again', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly');
    await chooseLevel('readOnly');
    await settle(20);
    expect(shownLevel()).toBe('readOnly');
  });

  it("reads Read-only by default from the environment's effective policy", async () => {
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER);
    ladder.production.readOnlyByDefault = false;
    ladder.staging.readOnlyByDefault = true;
    app = await mountCode({ settings: { 'safety.ladder': ladder } });
    await openScratchpad(app, 'orders');
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'write');
    await settle(50);
    expect(shownLevel()).toBe('write');
    await chooseTarget('code.target.environment.staging');
    await until(() => shownLevel() === 'readOnly');
  });

  it('follows a change to the safety policy, and Run sends the level the toolbar shows', async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'orders');
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly');
    const ladder = structuredClone(DEFAULT_SAFETY_LADDER);
    ladder.production.readOnlyByDefault = false;
    await app.shell.settings.set('safety.ladder', ladder);
    await until(() => shownLevel() === 'write');
    // Production's ladder then wants a dry run first; what matters is what Run sent.
    await click('code.toolbar.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ environmentKey: 'production', level: 'write' });
  });

  it("agrees with Run when the environment's policy can't be read: both start Read-only", async () => {
    app = await mountCode();
    vi.spyOn(useTargetsStore(), 'policy').mockRejectedValue(new Error('the core went away'));
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'orders');
    await chooseTarget('code.target.environment.staging');
    await until(() => shownLevel() === 'readOnly');
    await click('code.toolbar.run');
    await click('projects.confirm.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ environmentKey: 'staging', level: 'readOnly' });
  });

  it('sends a Dry run a hand-off asked for on plain PHP, and shows why the core refused it', async () => {
    // No Project on screen: a global scratchpad, plain PHP in no folder.
    app = await mountCode({ project: null });
    const sent = watchParams(app, 'code.run');
    await showCode(app);
    await app.shell.commands.execute('code.newScratchpad', {
      payload: { code: 'return 1;', level: 'dryRun' },
    });
    await waitFor('code.level.group');
    // Pressed before the folder's facts are in or after: the chosen level is what goes.
    await click('code.toolbar.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ level: 'dryRun' });
    expect((await waitFor('code.result.failure')).textContent).toContain('Nothing ran: a dry run needs');
    expect(shownLevel()).toBe('dryRun');
    expect(levelOffered('dryRun')).toBe(false);
  });

  it("starts a global run at Write, and shows plain PHP's only level as a line with its reason", async () => {
    // scratch is in no Project, so it shows under No project (UI-19).
    app = await mountCode({ project: null });
    await openScratchpad(app, 'scratch');
    await until(() => shownLevel() === 'write' && !levelOffered('readOnly'));
    expect(levelOffered('dryRun')).toBe(false);
    // UI bug hunt, design question 7: one level on offer is no choice, so no one-segment group; its reason shows.
    expect(byTestId('code.level')).toBeNull();
    expect(byTestId('code.level.only')?.textContent).toBe('Kept');
    const reason = byTestId('code.level.plainPhp');
    expect(reason?.textContent).toContain('plain PHP runs only at Write');
    expect(reason?.classList.contains('sr-only')).toBe(false);
  });

  // Hunt 7, call 2: without Laravel's database layer nothing is committed, so Run's name doesn't say so.
  it('names Run "Run and commit" only where a database layer commits: plain PHP is just "Run"', async () => {
    app = await mountCode();
    await openScratchpad(app, 'users');
    await until(() => shownLevel() === 'write');
    const runLabel = (): string => byTestId('code.toolbar.run')?.getAttribute('aria-label') ?? '';
    expect(runLabel()).toBe('Run and commit');
    await chooseTarget('code.target.none');
    await until(() => runLabel() === 'Run');
    expect(shownLevel()).toBe('write');
  });

  it("offers every level on a server environment even when the Project folder isn't the Laravel app", async () => {
    app = await mountCode();
    const other = otherWindow(app);
    // blog's folder isn't a Laravel app; its production runs on a Server, where the app is.
    const blog = { id: await plainPhpProject(app) };
    await other.projects.writeFile({ projectId: blog.id });
    await other.code.environments.save({
      projectId: blog.id,
      environmentKey: 'production',
      settings: { target: 'server', path: '/var/www/blog' },
    });
    const sent = watchParams(app, 'code.run');
    app.shell.workspace.setActiveProject({ projectId: blog.id, environmentKey: 'local' });
    await settle(50);
    await showCode(app);
    await app.shell.commands.execute('code.newScratchpad');
    await waitFor('code.level.group');
    // Locally, in a folder that isn't Laravel: plain PHP, only Write.
    await until(() => !levelOffered('readOnly'));
    await chooseTarget('code.target.environment.production');
    await until(() => shownLevel() === 'readOnly' && levelOffered('dryRun'));
    // No Server is linked, so the run fails before it asks; what matters is what it sent.
    await click('code.toolbar.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ environmentKey: 'production', level: 'readOnly' });
    expect(sent[0]).not.toHaveProperty('rollback');
  });

  it('sends the level it shows', async () => {
    app = await mountCode();
    const sent = watchParams(app, 'code.run');
    await openScratchpad(app, 'orders');
    await chooseTarget('code.target.environment.staging');
    await chooseLevel('dryRun');
    await until(() => shownLevel() === 'dryRun');
    await click('code.toolbar.run');
    await click('projects.confirm.run');
    await until(() => sent.length === 1);
    expect(sent[0]).toMatchObject({ environmentKey: 'staging', level: 'dryRun' });
  });

  it('explains each level, and that the checks guard against accidents rather than sandbox the code', async () => {
    app = await mountCode();
    await openScratchpad(app, 'orders');
    await openMenu('code.level.help');
    const panel = await waitFor('code.level.helpPanel');
    for (const level of ['readOnly', 'dryRun', 'write'])
      expect(byTestId(`code.level.helpPanel.${level}`)).not.toBeNull();
    expect(panel.textContent).toContain('refuses writes');
    expect(panel.textContent).toContain('aren’t a sandbox');
  });
});
