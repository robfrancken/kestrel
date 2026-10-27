import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '../stores/session';
import { useReviewWindowStore } from '../stores/window';
import {
  byTestId,
  click,
  mountReview,
  press,
  settle,
  startSession,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review Phase 3 plan §3.1.1 (PR 10, REVIEW-18) on the mock's `review` scenario: Open in review window from the target
// bar; the strip with the address, Go, Back, Forward, Reload, Capture, the blocked hosts (allowed for the window or
// always for the repository, a service port warned about, an https popup offered to the browser) and Close; a crash;
// Capture on the focused step, else the first unanswered one, its badge refreshed from capture's answer; the capture
// viewer's tabs as text only, Copy and Delete; Settings → review's remembered hosts. Nothing here posts anything.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const TARGET = 'https://staging.acme.test/orders?page=2';

function type(element: HTMLElement, value: string): void {
  (element as HTMLInputElement).value = value;
  element.dispatchEvent(new Event('input'));
}

/** #128 with a URL target, and its review window open. */
async function openWindow(): Promise<void> {
  app = await mountReview();
  await startSession(128);
  await click('review.target.url');
  type(await waitFor('review.target.urlInput'), TARGET);
  await settle();
  await click('review.target.save');
  await click('review.target.openWindow');
  await waitFor('review.window.strip');
}

/** What the core tells this window happened in its review window. */
function changed(change: { reason: string; url?: string; host?: string; port?: number }): void {
  const browserId = byTestId('review.window.strip')?.dataset['browserId'] ?? '';
  app!.mock.state.events.toOrigin(app!.origin(), 'review.browser.changed', { browserId, ...change } as never);
}

/** A step's screenshot thumbnails: its evidence buttons, not Add screenshot's. */
const thumbs = (stepId: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>(`[data-testid^="review.step.${stepId}.evidence."]`)].filter(
    (el) => !/\.(add|file)$/.test(el.dataset['testid'] ?? ''),
  );

const stepIds = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('li[data-testid^="review.step."][data-result]')].map((row) =>
    row.dataset['testid']!.slice('review.step.'.length),
  );

describe('the review window strip', () => {
  it('opens from the target bar and shows the address with its query values elided', async () => {
    await openWindow();
    const address = byTestId('review.window.address') as HTMLInputElement;
    expect(address.value).toBe('https://staging.acme.test/orders?page=…');
    expect(byTestId('review.window.blocked')?.textContent).toContain('3');
    expect(byTestId('review.target.openWindow')).toBeNull();
  });

  it('offers no review window for an http target off this machine, or with no target', async () => {
    app = await mountReview();
    await startSession(128);
    expect(byTestId('review.target.openWindow')).toBeNull();
    await click('review.target.url');
    type(await waitFor('review.target.urlInput'), 'http://staging.acme.test/');
    await settle();
    await click('review.target.save');
    await waitFor('review.target.value');
    expect(byTestId('review.target.openWindow')).toBeNull();
  });

  it('goes where it is told, back, forward and reload; a host it may not reach says to allow it first', async () => {
    await openWindow();
    const address = byTestId('review.window.address')!;
    type(address, 'https://staging.acme.test/refunds?id=7');
    await settle();
    await click('review.window.go');
    await until(() =>
      (byTestId('review.window.address') as HTMLInputElement).value.endsWith('/refunds?id=…'),
    );
    type(address, 'https://elsewhere.example/');
    await settle();
    await click('review.window.go');
    expect((await waitFor('review.window.notCovered')).textContent).toContain('elsewhere.example');
    for (const button of ['back', 'forward', 'reload']) await click(`review.window.${button}`);
    expect(byTestId('review.window.notCovered')).toBeNull();
  });

  it('allows a blocked host for the window, or always for the repository, listed in Settings with Remove', async () => {
    await openWindow();
    await click('review.window.blocked');
    await click('review.window.blocked.fonts.bunny.net:443.allow');
    await until(() => byTestId('review.window.blocked')?.textContent?.includes('2') === true);
    await click('review.window.blocked.js.stripe.com:443.remember');
    await until(() => byTestId('review.window.blocked')?.textContent?.includes('1') === true);

    await app!.shell.featureContext.commands.execute('settings.open', { section: 'reviewHosts' });
    await waitFor('review.settings.hosts.js.stripe.com:443.remove');
    expect(byTestId('review.settings.hosts.fonts.bunny.net:443.remove')).toBeNull();
    await click('review.settings.hosts.js.stripe.com:443.remove');
    await until(() => byTestId('review.settings.hosts.js.stripe.com:443.remove') === null);
  });

  it('warns that a blocked service port looks like a database, and offers a blocked https popup to the browser', async () => {
    await openWindow();
    const open = vi.spyOn(app!.shell.platform, 'openExternal').mockResolvedValue();
    changed({ reason: 'blocked', host: 'localhost', port: 3306 });
    changed({
      reason: 'blocked',
      host: 'docs.example.org',
      port: 443,
      url: 'https://docs.example.org/guide',
    });
    await until(() => byTestId('review.window.blocked')?.textContent?.includes('5') === true);
    await click('review.window.blocked');
    expect((await waitFor('review.window.blocked.localhost:3306.service')).textContent).toContain('database');
    expect(byTestId('review.window.blocked.fonts.bunny.net:443.service')).toBeNull();
    await click('review.window.blocked.docs.example.org:443.open');
    expect(open).toHaveBeenCalledWith('https://docs.example.org/guide');
  });

  it('says when the page crashed, with Reload, and goes when the window closes', async () => {
    await openWindow();
    changed({ reason: 'crashed' });
    expect((await waitFor('review.window.crashed')).textContent).not.toBe('');
    await click('review.window.crashed.reload');
    await until(() => byTestId('review.window.crashed') === null);
    changed({ reason: 'closed' });
    await until(() => byTestId('review.window.strip') === null);
    expect(await waitFor('review.target.openWindow')).not.toBeNull();
  });

  it('closes from the strip', async () => {
    await openWindow();
    await click('review.window.close');
    await until(() => byTestId('review.window.strip') === null);
  });
});

describe('captures', () => {
  it('captures the focused step, and shows its badge from capture’s answer', async () => {
    await openWindow();
    const [, second] = stepIds();
    byTestId(`review.step.${second}`)?.querySelector<HTMLElement>('[role="radio"]')?.focus();
    await click('review.window.capture');
    const badge = await waitFor(`review.step.${second}.capture`);
    expect(badge.textContent).toContain('console 2');
    expect(badge.textContent).toContain('network 3');
    // The capture's screenshot is the step's evidence, a thumbnail beside the step's own.
    await until(() => thumbs(second!).length === 1);
  });

  it('captures a step from its row with ⇧⌘S or Ctrl+Shift+S, as the review window does', async () => {
    await openWindow();
    const [, , third, fourth] = stepIds();
    const radio = (id: string) =>
      byTestId(`review.step.${id}`)!.querySelector<HTMLElement>('[role="radio"]')!;
    press(radio(third!), 'S', { metaKey: true, shiftKey: true });
    await waitFor(`review.step.${third}.capture`);
    press(radio(fourth!), 's', { ctrlKey: true, shiftKey: true });
    await waitFor(`review.step.${fourth}.capture`);
  });

  it('captures the first unanswered step when no step has the focus, also when the window asks', async () => {
    await openWindow();
    const [first, second] = stepIds();
    await useSessionStore().setStep(first!, 'pass');
    changed({ reason: 'captureRequested' });
    await waitFor(`review.step.${second}.capture`);
    expect(byTestId(`review.step.${first}.capture`)).toBeNull();
  });

  it('shows a capture’s console and network as text, copies each tab, and deletes it after a confirmation', async () => {
    await openWindow();
    const [first] = stepIds();
    await click('review.window.capture');
    const badge = await waitFor(`review.step.${first}.capture`);
    badge.querySelector<HTMLElement>('button')?.click();
    await flushPromises();
    const viewer = await waitFor('review.capture.viewer');
    await until(() => viewer.textContent?.includes('Cannot read properties of null') === true);
    expect(viewer.querySelectorAll('a')).toHaveLength(0);

    // What the page logged is text, whatever it looks like.
    const windows = useReviewWindowStore();
    const shown = windows.viewing!;
    const hostile = '<img src=x onerror="window.pwned=1"><a href="https://evil.example">x</a>';
    windows.viewing = {
      ...shown,
      console: [{ ...shown.console[0]!, text: hostile }],
      network: [{ ...shown.network[0]!, url: `https://shop.test/${hostile}` }],
    };
    await settle();
    expect(viewer.textContent).toContain(hostile);
    expect(viewer.querySelectorAll('img, a')).toHaveLength(0);
    await click('review.capture.tab.network');
    expect(viewer.querySelectorAll('img, a')).toHaveLength(0);
    await click('review.capture.tab.console');
    windows.viewing = shown;
    await settle();

    const write = vi.spyOn(app!.shell.platform.clipboard, 'writeText').mockResolvedValue();
    await click('review.capture.copy');
    expect(write.mock.calls[0]?.[0]).toContain(
      "Uncaught TypeError: Cannot read properties of null (reading 'total')",
    );

    await click('review.capture.tab.network');
    await until(() => viewer.textContent?.includes('/refunds') === true);
    expect(viewer.querySelector('[data-blocked="true"]')?.textContent).toContain('googletagmanager');
    await click('review.capture.copy');
    expect(write.mock.calls[1]?.[0]).toContain('POST');

    await click('review.capture.remove');
    await click('shell.dialog.confirm');
    await until(() => byTestId(`review.step.${first}.capture`) === null);
    expect(byTestId('review.capture.viewer')).toBeNull();
  });
});
