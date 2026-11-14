import { afterEach, describe, expect, it } from 'vitest';

import {
  byTestId,
  choose,
  click,
  mountServers,
  openServer,
  SAVED_SERVER_IDS,
  showTab,
  textOf,
  type,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// WP 15.25 (deploy Phase 4 plan §3.5, PR 9; DEPLOY-42): the Server page's Heartbeats tab against the mock's `deploy`
// scenario, where shop-staging has a heartbeat `shop` that pings after the nightly backup, its URL set. The URL is a
// secret: the tab shows its host and `•••• set`, never the URL; the form sends it once to deploy.heartbeats.setUrl and
// forgets it, and the change set it plans has no field for it. Replace, Send a test ping and Remove go through the
// change-set sheet.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const STAGING = SAVED_SERVER_IDS.shopStaging;
const PROD = SAVED_SERVER_IDS.shopProd;
const PING = 'https://hc.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';

const requests = (sent: unknown[]): unknown[] =>
  sent.map((params) => (params as { request: unknown }).request);

async function heartbeats(serverId = STAGING): Promise<TestApp> {
  const mounted = await mountServers();
  await openServer(mounted, serverId);
  await waitFor('deploy.server.overview.os');
  await showTab('heartbeats');
  return mounted;
}

async function applyAndWait(): Promise<void> {
  await click('deploy.changes.apply');
  await click('projects.confirm.run');
  await waitFor('deploy.job');
  await until(() => textOf('deploy.job.state') === 'Succeeded', 20_000);
}

describe('the listing', () => {
  it('shows each heartbeat’s host and when it pings, and never its URL', async () => {
    app = await heartbeats();
    await waitFor('deploy.server.heartbeats.shop');
    expect(textOf('deploy.server.heartbeats.shop.title')).toBe('shop');
    expect(textOf('deploy.server.heartbeats.shop.url')).toBe('•••• set · ping.example.com');
    expect(textOf('deploy.server.heartbeats.shop.when')).toBe('After backup shop, and when it fails');
    // When the Server last pinged, and that it got through (2.63.0): from its units, never its URL.
    expect(textOf('deploy.server.heartbeats.shop.lastPing')).toMatch(/^Last ping .+ · Got through$/);
    // The seeded URL's path names the check: it never reaches the window.
    expect(document.body.textContent).not.toContain('0f3c5d7e');
  });

  it('without passwordless sudo, says what to add and reads nothing', async () => {
    const mounted = await mountServers();
    app = mounted;
    const listed = watchParams(mounted, 'deploy.heartbeats.list');
    await openServer(mounted, PROD);
    await waitFor('deploy.server.overview.privilege');
    await showTab('heartbeats');
    await waitFor('deploy.server.heartbeats.sudoRequired');
    expect(byTestId('deploy.server.heartbeats.add')).toBeNull();
    expect(listed).toEqual([]);
  });
});

describe('the form', () => {
  it('refuses a URL the Server can’t ping on its field, and sends nothing', async () => {
    app = await heartbeats();
    const set = watchParams(app, 'deploy.heartbeats.setUrl');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.heartbeats.add');
    await waitFor('deploy.server.heartbeats.form');
    expect(byTestId('deploy.server.heartbeats.form.url')?.getAttribute('type')).toBe('password');
    await type('deploy.server.heartbeats.form.slug', 'app');
    await type('deploy.server.heartbeats.form.url', 'http://hc.example.com/x');
    expect(textOf('deploy.server.heartbeats.form.url.error')).toBe(
      'Use an https URL with no user name, password, #, space, quote or backslash.',
    );
    await type('deploy.server.heartbeats.form.url', 'https://10.0.0.5/ping');
    expect(textOf('deploy.server.heartbeats.form.url.error')).toContain('It’s on my network');
    await click('deploy.server.heartbeats.form.review');
    expect(set).toEqual([]);
    expect(planned).toEqual([]);
    await click('deploy.server.heartbeats.form.onMyNetwork');
    expect(byTestId('deploy.server.heartbeats.form.url.error')).toBeNull();
    await choose('deploy.server.heartbeats.form.every', '');
    await click('deploy.server.heartbeats.form.review');
    expect(textOf('deploy.server.heartbeats.form.every.error')).toBe(
      'Ping every few minutes, after a backup, or both.',
    );
    expect(set).toEqual([]);
  });
});

describe('through the change set', () => {
  it('sets the URL apart, then plans the timer with no URL in it, and lists it once the job ends', async () => {
    app = await heartbeats();
    const set = watchParams(app, 'deploy.heartbeats.setUrl');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.heartbeats.add');
    await type('deploy.server.heartbeats.form.slug', 'app');
    await type('deploy.server.heartbeats.form.url', PING);
    await choose('deploy.server.heartbeats.form.every', '15');
    await click('deploy.server.heartbeats.form.review');
    await waitFor('deploy.changes');
    expect(set).toEqual([{ serverId: STAGING, slug: 'app', secret: PING, onMyNetwork: false }]);
    expect(requests(planned)).toEqual([{ area: 'heartbeat', action: 'install', slug: 'app', every: 15 }]);
    expect(JSON.stringify(planned)).not.toContain('5b2f8c1e');
    expect(textOf('deploy.changes.request')).toBe('Heartbeat · install · app');
    // The form forgot the URL once the core had it.
    expect(byTestId('deploy.server.heartbeats.form.url')).toBeNull();
    await applyAndWait();
    await showTab('heartbeats');
    await waitFor('deploy.server.heartbeats.app');
    expect(textOf('deploy.server.heartbeats.app.url')).toBe('•••• set · hc.example.com');
    expect(textOf('deploy.server.heartbeats.app.when')).toBe('Every 15 minutes');
    expect(document.body.textContent).not.toContain('5b2f8c1e');
  });

  it('Edit plans the same heartbeat without sending its URL again', async () => {
    app = await heartbeats();
    const set = watchParams(app, 'deploy.heartbeats.setUrl');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.heartbeats.shop.edit');
    await waitFor('deploy.server.heartbeats.form');
    expect((byTestId('deploy.server.heartbeats.form.slug') as HTMLInputElement).disabled).toBe(true);
    expect(byTestId('deploy.server.heartbeats.form.url')).toBeNull();
    expect(textOf('deploy.server.heartbeats.form.urlSet')).toContain('•••• set');
    await choose('deploy.server.heartbeats.form.every', '30');
    await click('deploy.server.heartbeats.form.review');
    await waitFor('deploy.changes');
    expect(set).toEqual([]);
    expect(requests(planned)).toEqual([
      { area: 'heartbeat', action: 'install', slug: 'shop', every: 30, after: 'shop' },
    ]);
  });

  it('Replace sends the new URL, then plans the heartbeat again to write it', async () => {
    app = await heartbeats();
    const set = watchParams(app, 'deploy.heartbeats.setUrl');
    const planned = watchParams(app, 'deploy.changes.plan');
    await click('deploy.server.heartbeats.shop.replace');
    await waitFor('deploy.server.heartbeats.form.url');
    await type('deploy.server.heartbeats.form.url', PING);
    await click('deploy.server.heartbeats.form.review');
    await waitFor('deploy.changes');
    expect(set).toEqual([{ serverId: STAGING, slug: 'shop', secret: PING, onMyNetwork: false }]);
    expect(requests(planned)).toEqual([
      { area: 'heartbeat', action: 'install', slug: 'shop', after: 'shop' },
    ]);
  });

  it('Send a test ping shows the new ping once its job ends', async () => {
    app = await heartbeats();
    await waitFor('deploy.server.heartbeats.shop.lastPing');
    const before = textOf('deploy.server.heartbeats.shop.lastPing');
    await click('deploy.server.heartbeats.shop.start');
    await waitFor('deploy.changes');
    await applyAndWait();
    // The list is read again once the job ends.
    await showTab('heartbeats');
    await until(() => ![before, ''].includes(textOf('deploy.server.heartbeats.shop.lastPing')));
    expect(textOf('deploy.server.heartbeats.shop.lastPing')).toMatch(/^Last ping .+ · Got through$/);
  });

  it('Send a test ping and Remove each plan their change set', async () => {
    app = await heartbeats();
    const planned = watchParams(app, 'deploy.changes.plan');
    await waitFor('deploy.server.heartbeats.shop');
    await click('deploy.server.heartbeats.shop.start');
    await waitFor('deploy.changes');
    expect(textOf('deploy.changes.request')).toBe('Heartbeat · start · shop');
    await click('deploy.changes.discard');
    await until(() => byTestId('deploy.changes') === null);
    await click('deploy.server.heartbeats.shop.remove');
    await waitFor('deploy.changes');
    expect(requests(planned)).toEqual([
      { area: 'heartbeat', action: 'start', slug: 'shop' },
      { area: 'heartbeat', action: 'remove', slug: 'shop' },
    ]);
  });
});
