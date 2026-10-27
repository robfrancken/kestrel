import { afterEach, describe, expect, it } from 'vitest';

import { setup } from '../helpers';
import { reviewScenario, sessionOf, shop } from './helpers';

// Review Phase 3 plan §3.1 and §6.7 in the mock: the review window's state (no window opens), its blocked hosts, and
// captures per step.

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

let close: (() => void) | null = null;
afterEach(() => close?.());

async function opened() {
  const ctx = reviewScenario();
  close = ctx.close;
  const { core } = ctx;
  const vat = await sessionOf(core, 131);
  await core.review.sessions.update({
    sessionId: vat.id,
    patch: { target: { kind: 'url', url: 'http://pr-131.shop.localhost:8180/orders?page=2' } },
  });
  return { core, vat, window: await core.review.browser.open({ sessionId: vat.id }) };
}

describe('the review window in the mock', () => {
  it('reaches only its target until the tester allows more, and lists what the page tried', async () => {
    const { core, window } = await opened();
    expect(window).toMatchObject({
      url: 'http://pr-131.shop.localhost:8180/orders?page=…',
      loopback: ['pr-131.shop.localhost:8180'],
      hosts: [],
      overlay: false,
    });
    expect(window.blocked.map((b) => b.host)).toEqual([
      'fonts.bunny.net',
      'www.googletagmanager.com',
      'js.stripe.com',
    ]);
    await expect(
      core.review.browser.navigate({ browserId: window.id, to: { url: 'https://fonts.bunny.net/css' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCovered', host: 'fonts.bunny.net' },
    });
    const allowed = await core.review.browser.allow({
      browserId: window.id,
      host: 'fonts.bunny.net',
      port: 443,
      remember: true,
    });
    expect(allowed.hosts).toEqual([{ host: 'fonts.bunny.net', port: 443 }]);
    expect(allowed.blocked.map((b) => b.host)).not.toContain('fonts.bunny.net');
    expect(await core.review.browser.hosts({ repository: shop })).toEqual([
      { host: 'fonts.bunny.net', port: 443 },
    ]);
    await core.review.browser.navigate({ browserId: window.id, to: { url: 'https://fonts.bunny.net/css' } });
  });

  it('refuses a session with nowhere to test', async () => {
    const ctx = reviewScenario();
    close = ctx.close;
    const session = await ctx.core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'builtIn' },
    });
    await expect(ctx.core.review.browser.open({ sessionId: session.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noTarget' },
    });
  });

  it('captures a step: a screenshot, and a console and network joined to the router by request id', async () => {
    const { core, vat, window } = await opened();
    const { evidence, capture } = await core.review.browser.capture({
      browserId: window.id,
      stepId: 'refunds',
    });
    expect(evidence).toMatchObject({ stepId: 'refunds', mime: 'image/png' });
    expect(capture).toMatchObject({ evidenceId: evidence.id, counts: { errors: 1, failed: 2 } });
    const full = await core.review.captures.get({ captureId: capture.id });
    expect(full.network.find((r) => r.method === 'POST')?.requestId).toMatch(/^r_[0-9a-f]{32}$/);
    expect(full.network.find((r) => r.blocked)?.requestId).toBeNull();
    const step = (await core.review.sessions.get({ sessionId: vat.id })).steps.find(
      (s) => s.id === 'refunds',
    );
    expect(step?.captures).toBe(1);
    await core.review.captures.remove({ captureId: capture.id });
    expect(await core.review.captures.list({ sessionId: vat.id })).toEqual([]);
  });

  it('shows a mock-up over the site, refusing an SVG', async () => {
    const { core, window } = await opened();
    const on = { browserId: window.id, opacity: 0.5, offset: { x: 0, y: 0 }, follow: false };
    await expect(core.review.browser.overlay({ ...on, image: btoa('<svg></svg>') })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unsupportedImage' },
    });
    await core.review.browser.overlay({ ...on, image: PNG });
    expect((await core.review.browser.list())[0]?.overlay).toBe(true);
    await core.review.browser.overlay({ browserId: window.id, off: true });
    expect((await core.review.browser.list())[0]?.overlay).toBe(false);
  });

  it('keeps one window per session, and refuses plain http off this machine (contract review of #342)', async () => {
    const { core, vat, window } = await opened();
    expect((await core.review.browser.open({ sessionId: vat.id })).id).toBe(window.id);
    await expect(
      core.review.browser.navigate({ browserId: window.id, to: { url: 'http://staging.acme.dev/' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCovered', host: 'staging.acme.dev' },
    });
    await core.review.sessions.update({
      sessionId: vat.id,
      patch: { target: { kind: 'url', url: 'http://staging.acme.dev/' } },
    });
    await core.review.browser.close({ browserId: window.id });
    await expect(core.review.browser.open({ sessionId: vat.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notCovered' },
    });
  });

  it('allows at most BROWSER_HOSTS_MAX hosts per window', async () => {
    const { core, window } = await opened();
    for (let n = 0; n < 99; n += 1)
      await core.review.browser.allow({
        browserId: window.id,
        host: `cdn${n}.example.dev`,
        port: 443,
        remember: false,
      });
    await expect(
      core.review.browser.allow({
        browserId: window.id,
        host: 'one-more.example.dev',
        port: 443,
        remember: false,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'tooMany' } });
  });

  it('is driven only by the window that opened it', async () => {
    const { window } = await opened();
    const other = setup({ scenario: 'review' });
    try {
      await expect(other.core.review.browser.close({ browserId: window.id })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    } finally {
      other.close();
    }
  });
});
