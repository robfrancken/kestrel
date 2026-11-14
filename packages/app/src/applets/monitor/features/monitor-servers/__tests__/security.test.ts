import { PROJECT_IDS } from '@suite/mock-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  click,
  mountMonitor,
  openServer,
  SERVERS,
  textOf,
  until,
  waitFor,
  type TestApp,
} from '#app/applets/monitor/__tests__/helpers';

// Monitor applet design §5.3 Security, §4.6–§4.8 and §4.15 (WP 16.15): the Security tab, a finding's sheet, the
// Dependencies page and a finding's own page, on the mock's monitor scenario (web-1 has OS, backend and front-end
// findings, a public port and a certificate 10 days from expiry; both data feeds start off, as on a new computer).

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const OPENSSL = `${SERVERS.web1}~openssl`;
const GUZZLE = `${SERVERS.web1}~guzzle`;

/** Makes the core refuse `method`, as the real core does a part it hasn't read yet or doesn't serve yet. */
function refuse(target: TestApp, method: string): void {
  const transport = target.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) =>
    send(
      message.t === 'req' && message.method === method ? { ...message, method: `${method}.gone` } : message,
    );
}

async function withData(): Promise<TestApp> {
  const mounted = await mountMonitor();
  await mounted.shell.core.client.settings.set({ key: 'monitor.vulnerabilityData', value: true });
  await mounted.shell.core.client.settings.set({ key: 'monitor.endOfLifeData', value: true });
  return mounted;
}

describe('a server’s Security tab', () => {
  it('with the data off, says what is sent where before anything is; Turn on shows the findings', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'security');
    await waitFor('monitor.security.optInCard');
    expect(textOf('monitor.security.optIn.what')).toContain('api.osv.dev');
    expect(textOf('monitor.security.optInCard')).toContain('endoflife.date');
    // Hardening and certificates are read on the server: they show without either feed.
    await waitFor(`monitor.hardening.row.publicPort`);
    expect(textOf('monitor.certs.row.shop.example.com')).toContain('Expires in 10 days');
    expect(byTestId('monitor.eol.off')).not.toBeNull();

    await click('monitor.security.optIn');
    await waitFor(`monitor.vulns.row.${OPENSSL}`);
    expect(byTestId('monitor.security.optInCard')).toBeNull();
    const settings = await app.shell.core.client.settings.get();
    expect([settings['monitor.vulnerabilityData'], settings['monitor.endOfLifeData']]).toEqual([true, true]);
    expect(textOf('monitor.security.tile.vulns')).toContain('1 critical');
    expect(textOf(`monitor.vulns.row.${OPENSSL}`)).toContain('fix 3.0.13-0ubuntu3.5 available');
    await waitFor('monitor.eol.row.php');
    expect(byTestId('monitor.eol.off')).toBeNull();
  });

  it('a finding’s sheet: both ratings, how the fix arrives, and Ignore with a reason, then Stop ignoring', async () => {
    app = await withData();
    await openServer(app, SERVERS.web1, 'security');
    await click(`monitor.vulns.row.${OPENSSL}`);
    await waitFor('monitor.vulns.detail');
    expect(textOf('monitor.vulns.rating')).toBe('Ubuntu: High · CVSS 7.5');
    expect(textOf('monitor.vulns.route')).toContain('A pending update installs the fix');
    expect(byTestId('monitor.vulns.apply')).not.toBeNull();

    await click('monitor.vulns.ignore');
    const reason = (await waitFor('monitor.vulns.ignore.reason')) as HTMLTextAreaElement;
    reason.value = 'Not reachable: no TLS client code runs';
    reason.dispatchEvent(new Event('input'));
    await click('monitor.vulns.ignore.confirm');
    await until(() => textOf('monitor.vulns.ignored.reason').includes('Not reachable'));
    await until(() => byTestId('monitor.vulns.ignored') !== null);
    await click('monitor.vulns.unignore');
    await until(() => byTestId('monitor.vulns.ignored') === null);
  });

  it('a dependency already fixed in the Project offers Deploy…, which opens the deploy, pre-filled, never started', async () => {
    app = await withData();
    await openServer(app, SERVERS.web1, 'security');
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await click(`monitor.vulns.row.${GUZZLE}`);
    await waitFor('monitor.vulns.deploy');
    await click('monitor.vulns.deploy');
    expect(execute).toHaveBeenCalledWith('deploy.deploy', expect.objectContaining({ payload: {} }));
  });

  it('hardening: Fix opens {applet.deploy}’s Provision tab with the module set; passing checks fold', async () => {
    app = await mountMonitor();
    await openServer(app, SERVERS.web1, 'security');
    await waitFor('monitor.hardening.row.publicPort');
    expect(textOf('monitor.hardening.passing.toggle')).toMatch(/^\d+ checks pass$/);
    expect(byTestId('monitor.hardening.howTo.phpDisplayErrors')).not.toBeNull();
    // Last: the hand-off shows {applet.deploy}.
    const execute = vi.spyOn(app.shell.commands, 'execute');
    await click('monitor.hardening.fix.publicPort');
    expect(execute).toHaveBeenCalledWith('deploy.openServer', {
      payload: { serverId: SERVERS.web1, fix: 'firewall' },
    });
  });

  it('a part the core can’t answer yet (end of life before the first read) leaves the rest showing', async () => {
    app = await withData();
    refuse(app, 'monitor.eol.list');
    await openServer(app, SERVERS.web1, 'security');
    await waitFor(`monitor.vulns.row.${OPENSSL}`);
    await waitFor('monitor.hardening.row.publicPort');
    expect(byTestId('monitor.eol.none')).not.toBeNull();
    expect(byTestId('monitor.eol.row.php')).toBeNull();
  });

  it('counts the open critical and high findings in the tab’s pill', async () => {
    app = await withData();
    await openServer(app, SERVERS.web1, 'health');
    await until(() => textOf('monitor.server.tabs.security.count') === '3');
  });

  it('Scan now shows the scan’s step, then when it ended', async () => {
    app = await withData();
    await openServer(app, SERVERS.web1, 'security');
    await click('monitor.security.scanNow');
    await until(() => textOf('monitor.security.scan').startsWith('Scanning'));
    await until(() => textOf('monitor.security.scan').startsWith('Scanned just now'));
  });
});

describe('the Dependencies page and a finding’s page', () => {
  it('lists the Project’s findings and its lockfiles’ packages, searchable', async () => {
    app = await withData();
    await app.shell.commands.execute('monitor.openDependencies', {
      projectId: PROJECT_IDS.shop,
      payload: {},
    });
    await waitFor('monitor.dependencies');
    await waitFor('monitor.vulns');
    await waitFor('monitor.inventory.row.0');
    const search = (await waitFor('monitor.inventory.search')) as HTMLInputElement;
    search.value = 'vue';
    search.dispatchEvent(new Event('input'));
    await until(
      () =>
        textOf('monitor.inventory.row.0').startsWith('vue') && byTestId('monitor.inventory.row.1') === null,
    );
    expect(textOf('monitor.inventory.row.0.check')).toBe('No known vulnerabilities');
    await click('monitor.dependencies.back');
    await waitFor('monitor.overview');
  });

  it('monitor.openVulnerability opens the finding on its own page', async () => {
    app = await withData();
    await app.shell.commands.execute('monitor.openVulnerability', { payload: { findingId: OPENSSL } });
    await waitFor('monitor.vulnerability');
    await waitFor('monitor.vulns.detail');
    expect(textOf('monitor.vulns.summary')).toContain('X.509');
  });
});
