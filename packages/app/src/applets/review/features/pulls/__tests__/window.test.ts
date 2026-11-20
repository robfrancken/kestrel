import type { HandoffEnvelope } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { RunBranchPayload } from '../composables/site';
import { useSessionStore } from '../stores/session';
import { useReviewWindowStore } from '../stores/window';
import {
  byTestId,
  click,
  mountReview,
  mountWithSites,
  press,
  pressRun,
  settle,
  startSession,
  type,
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
    // Hunt 6 F5: refused, the field shows the page the window is still on, not the address it refused.
    expect((byTestId('review.window.address') as HTMLInputElement).value).toBe(
      'https://staging.acme.test/refunds?id=…',
    );
    for (const button of ['back', 'forward', 'reload']) await click(`review.window.${button}`);
    expect(byTestId('review.window.notCovered')).toBeNull();
  });

  // Hunt 6 F4: a typed host the window may not reach is allowed from the message itself, which then goes there.
  it('allows a typed host for the window from the message, then opens it', async () => {
    await openWindow();
    type(byTestId('review.window.address')!, 'https://elsewhere.example/docs');
    await settle();
    await click('review.window.go');
    const refused = await waitFor('review.window.notCovered');
    expect(refused.textContent).toContain('This window may not reach elsewhere.example yet.');
    expect(refused.textContent).not.toContain('blocked hosts');
    expect(byTestId('review.window.notCovered.service')).toBeNull();
    await click('review.window.notCovered.allow');
    await until(() => byTestId('review.window.notCovered') === null);
    await until(
      () =>
        (byTestId('review.window.address') as HTMLInputElement).value === 'https://elsewhere.example/docs',
    );
    // A port that looks like a database or a service is warned about before it is allowed, as in the blocked list.
    type(byTestId('review.window.address')!, 'http://127.0.0.1:5432/');
    await settle();
    await click('review.window.go');
    expect((await waitFor('review.window.notCovered.service')).textContent).toContain('database or service');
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
    byTestId(`review.step.${second}.pass`)?.focus();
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
    const radio = (id: string) => byTestId(`review.step.${id}.pass`)!;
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

describe('personas and the base beside the branch (review Phase 3 plan §3.6)', () => {
  /** #128 run as its branch site on the `sites` scenario, serving; `handed` records what review hands sites. */
  async function serving(handed: HandoffEnvelope<RunBranchPayload>[] = []): Promise<void> {
    app = await mountWithSites(handed, { scenario: 'sites' });
    await waitFor('review.pulls.item.128');
    await startSession(128);
    await click('review.target.runLocally');
    await until(() => useSessionStore().session?.target.kind === 'site');
    await app.shell.commands.execute('app.switchApplet', { appletId: 'review' });
    await pressRun(app, handed[0]!.payload);
    await waitFor('review.target.openAs');
  }

  it('lists the site’s test users and opens a window signed in as one, beside the plain one', async () => {
    await serving();
    await click('review.target.openAs');
    expect(byTestId('review.target.openAs.support')?.textContent).toContain(
      'Orders and refunds, no settings',
    );
    await click('review.target.openAs.admin');
    await waitFor('review.window.persona');
    expect(byTestId('review.window.persona')?.textContent).toContain('Signed in as Admin');
    expect(byTestId('review.window.pick')).toBeNull();

    await click('review.target.openWindow');
    await waitFor('review.window.pick');
    const windows = useReviewWindowStore();
    expect(windows.opened.map((shown) => shown.persona?.label ?? 'Site')).toEqual(['Admin', 'Site']);
    expect(byTestId('review.window.persona')).toBeNull();
    expect(byTestId('review.window.pick')?.textContent).toContain('Admin');
    // Open as… again picks the window that is open.
    await click('review.target.openAs');
    await click('review.target.openAs.admin');
    await until(() => windows.browser?.persona?.id === 'admin');
    expect(windows.opened).toHaveLength(2);
  });

  it('runs the base branch as its own site, then shows it beside the branch, syncs and captures both', async () => {
    const handed: HandoffEnvelope<RunBranchPayload>[] = [];
    await serving(handed);
    await click('review.target.runBase');
    await until(() => handed.length === 2);
    expect(handed[1]).toEqual({
      projectId: handed[0]!.projectId,
      environmentKey: 'local',
      payload: { branch: 'pr-128-base', remoteRef: `refs/heads/${useSessionStore().detail!.baseRef}` },
    });
    await app!.shell.commands.execute('app.switchApplet', { appletId: 'review' });
    await pressRun(app!, handed[1]!.payload);
    // Disabled until the base site serves.
    await until(() => (byTestId('review.target.compare') as HTMLButtonElement | null)?.disabled === false);
    await click('review.target.compare');
    await waitFor('review.window.sync');
    const windows = useReviewWindowStore();
    expect(windows.browser?.base?.url).toBe('http://pr-128-base.shop.localhost:8180/');

    // The typed client is a proxy, so the transport is watched.
    const synced: unknown[] = [];
    const transport = app!.transport();
    const send = transport.send.bind(transport);
    transport.send = (message) => {
      if (message.t === 'req' && message.method === 'review.browser.sync') synced.push(message.params);
      send(message);
    };
    await click('review.window.syncBase');
    await click('review.window.syncBranch');
    expect(synced).toEqual([
      { browserId: windows.browser!.id, from: 'branch' },
      { browserId: windows.browser!.id, from: 'base' },
    ]);

    await click('review.window.capture');
    await until(() => windows.captures.length === 2);
    expect(windows.captures.map((kept) => kept.side)).toEqual(['branch', 'base']);
    const stepId = windows.captures[0]!.stepId;
    const badges = byTestId(`review.step.${stepId}.capture`)?.textContent ?? '';
    expect(badges).toContain('Branch');
    expect(badges).toContain('Base');
  });
});
