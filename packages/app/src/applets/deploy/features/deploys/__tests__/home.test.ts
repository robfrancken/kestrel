import { afterEach, describe, expect, it } from 'vitest';

import { mountTestApp } from '#app/shell/__tests__/harness';
import { discoverApplets, discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { byTestId, click, mountDeploy, settle, until, waitFor, type TestApp } from './helpers';

// WP 15.15c (deploy Phase 2 plan §3.9, PR 16; DEPLOY-20): Home's Recent deploys. The five newest runs across Projects,
// each with its environment, branch@sha, state and age, opening its run; "Open {applet.deploy}" opens the applet; hidden while
// this machine has no run.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('Recent deploys on Home', () => {
  it('lists the newest runs, opens one, and links to the applet', async () => {
    app = await mountDeploy();
    await app.shell.commands.execute('shell.home');
    await waitFor('home.section.deploys');
    const cards = (): HTMLElement[] =>
      [...document.querySelectorAll<HTMLElement>('[data-testid^="home.card.deploy."]')].filter((el) =>
        /^home\.card\.deploy\.[^.]+$/.test(el.dataset['testid'] ?? ''),
      );
    await until(() => cards().length > 0);
    expect(cards().length).toBeLessThanOrEqual(5);
    const newest = cards()[0]!;
    expect(newest.textContent).toMatch(/shop · (Staging|Production|Fleet)/);
    const deployId = (newest.dataset['testid'] ?? '').replace('home.card.deploy.', '');

    newest.click();
    await waitFor('deploy.run');
    expect(app.shell.workspace.activeApplet).toBe('deploy');
    expect(byTestId('deploy.run')?.getAttribute('data-deploy-id')).toBe(deployId);

    await app.shell.commands.execute('shell.home');
    await click('home.link.deploys');
    await waitFor('deploy.workbench');
  });

  it('stays hidden while this machine has no run', async () => {
    app = await mountTestApp({
      applets: discoverApplets(),
      features: discoverFeatures(),
      catalogs: discoverFeatureLocales(),
      scenario: 'projects',
    });
    await app.shell.commands.execute('shell.home');
    await waitFor('home.section.projects');
    // Long enough for deploy.runs.recent to answer.
    await settle(500);
    expect(byTestId('home.section.deploys')).toBeNull();
  });
});
