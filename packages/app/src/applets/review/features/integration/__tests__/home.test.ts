import { afterEach, describe, expect, it } from 'vitest';

import { useToTestStore } from '../stores/to-test';
import { byTestId, click, mountIntegration, settle, until, waitFor, type TestApp } from './helpers';

// Review Phase 2 plan §3.8 (PR 12, REVIEW-16): Home's *Pull requests to test*, between Sites (35) and Deploys (40). A
// row per pull request, `owner/name #n Title` with its reason and age, tested ones with new commits or a new base first;
// a row opens the pull request's panel through review.testPullRequest and starts nothing. Hidden without an account,
// one sentence when nothing waits.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const SECTION = 'home.section.review-to-test';

const rows = (): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="review.home.item."]')].filter((el) =>
    /^review\.home\.item\.[^.]+\/[^.]+#\d+$/.test(el.dataset['testid'] ?? ''),
  );

describe('Pull requests to test on Home', () => {
  it('sits between Sites and Deploys', async () => {
    app = await mountIntegration();
    const ids = app.shell.home.list.map((section) => section.id);
    expect(ids.indexOf('review-to-test')).toBeGreaterThan(ids.indexOf('sites'));
    expect(ids.indexOf('review-to-test')).toBeLessThan(ids.indexOf('deploys'));
    expect(app.shell.home.list.find((section) => section.id === 'review-to-test')?.order).toBe(38);
  });

  it('lists new commits and base changes first, then requests, each with its reason', async () => {
    app = await mountIntegration();
    await waitFor(SECTION);
    await until(() => rows().length > 0);
    const ids = rows().map((row) => row.dataset['testid']);
    expect(ids.slice(0, 3)).toEqual([
      'review.home.item.acme/shop#131',
      'review.home.item.acme/docs#12',
      'review.home.item.acme/shop#128',
    ]);
    const first = byTestId('review.home.item.acme/shop#131')!;
    expect(first.textContent).toContain('acme/shop #131');
    expect(
      first.querySelector('[data-testid="review.home.item.acme/shop#131.reason"]')?.textContent,
    ).toContain('New commits');
    expect(byTestId('review.home.item.acme/docs#12.reason')?.textContent).toContain('New base');
    expect(byTestId('review.home.item.acme/shop#128.reason')?.textContent).toContain('Review requested');
    expect(byTestId(`${SECTION}.count`)?.textContent).toBe(String(rows().length));
  });

  it('opens a row’s pull request in its panel, and starts nothing', async () => {
    app = await mountIntegration();
    await until(() => byTestId('review.home.item.acme/shop#128') !== null);
    await click('review.home.item.acme/shop#128');
    await waitFor('review.session.header');
    expect(app.shell.workspace.home).toBe(false);
    expect(app.shell.workspace.activeApplet).toBe('review');
    expect(byTestId('review.session.header')?.textContent).toContain('Add bulk refunds');
    expect(await waitFor('review.session.startCard')).not.toBeNull();
    expect(byTestId('review.checklist')).toBeNull();
  });

  it('opens the applet from its link', async () => {
    app = await mountIntegration();
    await click('home.link.review-to-test');
    await waitFor('review.view');
    expect(app.shell.workspace.activeApplet).toBe('review');
  });

  it('says so when nothing waits, and names the hosts it couldn’t reach', async () => {
    app = await mountIntegration();
    await until(() => rows().length > 0);
    const store = useToTestStore();
    store.items = [];
    store.unreachable = ['ghe.acme.dev'];
    await settle();
    expect(rows()).toEqual([]);
    expect(byTestId('review.home.unreachable')?.textContent).toContain('ghe.acme.dev');
    store.unreachable = [];
    await settle();
    expect(byTestId(`${SECTION}.empty`)?.textContent).toContain('Nothing waiting for you to test.');
  });

  it('stays hidden without an account', async () => {
    app = await mountIntegration({ scenario: 'review-empty' });
    await waitFor('shell.home');
    await settle(300);
    expect(byTestId(SECTION)).toBeNull();
  });
});
