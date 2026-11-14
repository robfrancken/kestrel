import { afterEach, describe, expect, it } from 'vitest';

import { useToTestStore } from '../stores/to-test';
import { byTestId, click, mountIntegration, settle, until, waitFor, type TestApp } from './helpers';

// Review Phase 2 plan §3.8 (REVIEW-16), UI design pass §3: Home's row for the review applet says how many pull requests
// wait for you to test, or that an account is needed first, and opens the applet.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STATE = 'home.tool.review.state';
const state = (): string => byTestId(STATE)?.textContent?.trim() ?? '';

describe("Home's review row", () => {
  it('says how many pull requests wait for you to test', async () => {
    app = await mountIntegration();
    await waitFor(STATE);
    await until(() => useToTestStore().items.length > 0);
    const count = useToTestStore().items.length;
    await until(() => state() === `${count} pull requests are waiting for you to test`);
    expect(app.shell.home.tools.get('review')?.stat?.()).toEqual({
      value: count,
      label: 'Pull requests',
      badge: { text: 'Waiting for you', tone: 'warning' },
    });
  });

  it('says so when nothing waits', async () => {
    app = await mountIntegration();
    await until(() => useToTestStore().items.length > 0);
    useToTestStore().items = [];
    await settle();
    expect(state()).toBe('Nothing waiting for you to test');
    expect(app.shell.home.tools.get('review')?.stat?.()).toEqual({ value: 0, label: 'Pull requests' });
  });

  it('asks for an account when there is none', async () => {
    app = await mountIntegration({ scenario: 'review-empty' });
    await settle(300);
    expect(app.shell.home.tools.get('review')?.state()?.text).toBe(
      'Add a GitHub account in Settings to see what waits for you',
    );
    expect(app.shell.home.tools.get('review')?.stat?.()).toBeNull();
  });

  it('opens the applet', async () => {
    app = await mountIntegration();
    await click('home.tool.review');
    await waitFor('review.view');
    expect(app.shell.workspace.activeApplet).toBe('review');
  });
});
