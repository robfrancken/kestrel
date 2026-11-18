import type { CoreClient } from '@suite/rpc';
import { expect } from 'vitest';

import { contract } from './_harness';
import { eventWhere, monitorWindows, watchedId } from './_monitor';

// monitor.feeds.*, monitor.scans.*, monitor.inventory.list, monitor.vulns.*, monitor.eol.list, monitor.hardening.list
// and monitor.certificates.list (monitor applet design §4.6–§4.8, §4.15). Frozen by the monitor Phase 2 contract
// (2.59.0). The core answers UNSUPPORTED until WPs 16.10–16.13 build them, so each behaviour case runs on the mock
// only until its WP; the first two run on both: the contract refuses bad input before any handler, and the OSV feed
// (16.11) is refused while off, its refresh reaching nothing without an inventory (the egress run records it). On the
// `monitor` scenario's servers have the findings, hardening, certificates and end of life its data module describes,
// and both data feeds follow their real settings, off by default (MON-20).

const SCANS = { mockOnly: '16.10' } as const;
/** 16.11 built the core side; a finding reaches the core only through 16.10's scans of a watched server. */
const VULNS = { mockOnly: '16.10' } as const;
const EOL = { mockOnly: '16.12' } as const;
const HARDENING = { mockOnly: '16.13' } as const;

const DAY = 86_400_000;

async function shopId(core: CoreClient): Promise<string> {
  const shop = (await core.projects.list()).find((project) => project.name === 'shop');
  if (!shop) throw new Error('No shop Project');
  return shop.id;
}

const vulnerabilityData = (core: CoreClient, on: boolean) =>
  core.settings.set({ key: 'monitor.vulnerabilityData', value: on });

contract('monitor Phase 2', ({ test }) => {
  test('the contract refuses bad Phase 2 input before anything runs, on the core’s stubs too', async (ctx) => {
    const { core } = monitorWindows(ctx);
    const serverId = 'any-server';
    const projectId = 'any-project';
    for (const call of [
      // A target is a server or a Project, never both, never neither.
      () => core.monitor.scans.run({ serverId, projectId }),
      () => core.monitor.scans.run({} as never),
      () => core.monitor.eol.list({ serverId, projectId }),
      () => core.monitor.vulns.list({ serverId, projectId }),
      // A feed is one of the two, never a host.
      () => core.monitor.feeds.refresh({ feed: 'api.osv.dev' as 'osv' }),
      // An ignore needs a reason: plain text, bounded.
      () => core.monitor.vulns.ignore({ findingId: 'f1', reason: '', team: false }),
      () => core.monitor.vulns.ignore({ findingId: 'f1', reason: 'a\u001bb', team: false }),
      () => core.monitor.vulns.ignore({ findingId: 'f1', reason: 'x'.repeat(501), team: false }),
      () => core.monitor.inventory.list({ serverId, query: 'x'.repeat(215) }),
      () => core.monitor.vulns.list({ minSeverity: 'severe' as 'high' }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test('the OSV feed: off by default and refused, nothing reached; on, a refresh with nothing to ask asks nothing', async (ctx) => {
    const { core } = monitorWindows(ctx);
    const reached = async () =>
      (await core.egress.ledger()).filter((row) =>
        ['api.osv.dev', 'osv-vulnerabilities.storage.googleapis.com'].includes(row.host),
      );
    expect((await core.monitor.feeds.status({})).osv).toMatchObject({ enabled: false, source: 'api' });
    await expect(core.monitor.feeds.refresh({ feed: 'osv' })).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
      data: { host: 'api.osv.dev', port: 443, applet: 'monitor' },
    });
    expect((await core.monitor.vulns.list({})).counts).toEqual({
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
      unknown: 0,
    });
    await core.settings.set({ key: 'monitor.vulnerabilityData', value: true });
    await core.monitor.feeds.refresh({ feed: 'osv' });
    const status = (await core.monitor.feeds.status({})).osv;
    expect(status).toMatchObject({ enabled: true, error: null });
    expect(status.lastRefreshAt).not.toBeNull();
    expect(await reached()).toEqual([]);
    await core.settings.set({ key: 'monitor.vulnerabilityData', value: false });
    await expect(core.monitor.feeds.refresh({ feed: 'osv' })).rejects.toMatchObject({
      code: 'EGRESS_DENIED',
    });
    expect(await reached()).toEqual([]);
  });

  test(
    'with vulnerability data off, the default: nothing is checked, a refresh is refused, and there are no findings',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      expect(await core.monitor.feeds.status({})).toEqual({
        osv: { enabled: false, lastRefreshAt: null, error: null, source: 'api' },
        endOfLife: { enabled: false, lastRefreshAt: null, error: null },
      });
      await expect(core.monitor.feeds.refresh({ feed: 'osv' })).rejects.toMatchObject({
        code: 'EGRESS_DENIED',
        data: { host: 'api.osv.dev', applet: 'monitor' },
      });
      await expect(core.monitor.feeds.refresh({ feed: 'endOfLife' })).rejects.toMatchObject({
        code: 'EGRESS_DENIED',
        data: { host: 'endoflife.date' },
      });
      const { findings, counts } = await core.monitor.vulns.list({});
      expect(findings).toEqual([]);
      expect(counts).toEqual({ critical: 0, high: 0, medium: 0, low: 0, unknown: 0 });
      // The inventory is read all the same; nothing in it was checked.
      const { items } = await core.monitor.inventory.list({ serverId });
      expect(items.length).toBeGreaterThan(0);
      expect(new Set(items.map((item) => item.check))).toEqual(new Set(['unchecked', 'private']));
      const web1 = (await core.monitor.servers.list({})).watched.find((s) => s.serverId === serverId)!;
      expect(web1.counts.vulns).toBeUndefined();
      // End of life says what is installed and where it came from, and no dates.
      const eol = await core.monitor.eol.list({ serverId });
      expect(eol.dataAt).toBeNull();
      expect(eol.items.every((item) => item.status === 'unknown' && item.eolFrom === null)).toBe(true);
    },
    VULNS,
  );

  test(
    'with it on: web-1’s findings, most severe first, each with its fix',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      await vulnerabilityData(core, true);
      await core.monitor.feeds.refresh({ feed: 'osv' });
      expect((await core.monitor.feeds.status({})).osv).toMatchObject({ enabled: true, error: null });
      expect((await core.monitor.feeds.status({})).osv.lastRefreshAt).not.toBeNull();

      const { findings, counts } = await core.monitor.vulns.list({ serverId });
      expect(findings[0]).toMatchObject({ severity: 'critical', package: { name: 'sudo' } });
      expect(counts).toMatchObject({ critical: 1, high: 2 });
      const byName = new Map(findings.map((finding) => [finding.package.name, finding]));
      // An OS package's fix is one of the server's pending updates; an app package's comes with a deploy.
      expect(byName.get('openssl')).toMatchObject({
        scope: 'os',
        location: { kind: 'os' },
        fixOnServer: true,
        fixRoute: 'applyUpdates',
      });
      expect(byName.get('guzzlehttp/guzzle')).toMatchObject({ scope: 'backend', fixRoute: 'deploy' });
      expect(byName.get('vite')?.location).toMatchObject({ kind: 'release', dev: true });
      for (const finding of findings)
        expect(finding.references.every((url) => url.startsWith('https://'))).toBe(true);

      const detail = await core.monitor.vulns.get({ findingId: byName.get('sudo')!.findingId });
      expect(detail.details).toEqual(expect.any(String));

      // The private package is never checked; the others were.
      const { items } = await core.monitor.inventory.list({ serverId, query: 'acme' });
      expect(items).toEqual([expect.objectContaining({ check: 'private', checkedAt: null })]);
      const openssl = await core.monitor.inventory.list({ serverId, query: 'openssl', check: 'checked' });
      expect(openssl.items[0]).toMatchObject({ findings: 1 });

      const high = await core.monitor.vulns.list({ serverId, minSeverity: 'high' });
      expect(high.findings.map((f) => f.severity).sort()).toEqual(['critical', 'high', 'high']);
      const web1 = (await core.monitor.servers.list({})).watched.find((s) => s.serverId === serverId)!;
      expect(web1.counts.vulns).toEqual({ critical: 1, high: 2 });

      // db-1's fix isn't in its archive yet; staging-1's libxml2 has none.
      const db1 = await core.monitor.vulns.list({ serverId: await watchedId(core, 'db-1') });
      expect(db1.findings[0]).toMatchObject({ fixOnServer: false, fixRoute: 'notInArchive' });
      const staging = await core.monitor.vulns.list({ serverId: await watchedId(core, 'staging-1') });
      expect(staging.findings.find((f) => f.package.name === 'libxml2')).toMatchObject({
        fixedVersion: null,
        fixRoute: null,
      });
      await expect(core.monitor.vulns.get({ findingId: 'no-such-finding' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    VULNS,
  );

  test(
    'an ignore: on this computer or for the team, until a later date; noProject where there’s no Project',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      await vulnerabilityData(core, true);
      const curl = (await core.monitor.vulns.list({ serverId })).findings.find(
        (f) => f.package.name === 'curl',
      )!;
      await expect(
        core.monitor.vulns.ignore({
          findingId: curl.findingId,
          reason: 'Not reachable',
          until: new Date(Date.now() - DAY).toISOString(),
          team: false,
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'invalidRange' } });

      const until = new Date(Date.now() + 30 * DAY).toISOString();
      await core.monitor.vulns.ignore({
        findingId: curl.findingId,
        reason: 'Not reachable',
        until,
        team: true,
      });
      const after = await core.monitor.vulns.list({ serverId });
      expect(after.findings.find((f) => f.findingId === curl.findingId)).toMatchObject({
        status: 'ignored',
        ignore: { reason: 'Not reachable', until, team: true },
      });
      expect(after.counts.medium).toBe(2);
      const open = await core.monitor.vulns.list({ serverId, status: 'open' });
      expect(open.findings.some((f) => f.findingId === curl.findingId)).toBe(false);
      await core.monitor.vulns.unignore({ findingId: curl.findingId });
      expect((await core.monitor.vulns.list({ serverId })).counts.medium).toBe(3);

      // staging-1 unlinked from the shop: its findings can only be ignored on this computer.
      const stagingId = await watchedId(core, 'staging-1');
      await core.projects.unlink({
        projectId: await shopId(core),
        environmentKey: 'staging',
        applet: 'shared',
        kind: 'server',
        targetId: stagingId,
      });
      const [laravel] = (await core.monitor.vulns.list({ serverId: stagingId })).findings;
      await expect(
        core.monitor.vulns.ignore({ findingId: laravel!.findingId, reason: 'Patched', team: true }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noProject' } });
      await core.monitor.vulns.ignore({ findingId: laravel!.findingId, reason: 'Patched', team: false });
    },
    VULNS,
  );

  test(
    'a scan plays its steps as monitor.scan.changed, then joins the last 30 with its diff',
    async (ctx) => {
      const { core, other } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const seeded = (await core.monitor.scans.list({ serverId })).scans;
      expect(seeded.map((scan) => [scan.trigger, scan.state])).toEqual([
        ['daily', 'done'],
        ['daily', 'done'],
        ['daily', 'done'],
      ]);
      await vulnerabilityData(core, true);

      // Another window sees it too: a scan is broadcast.
      const elsewhere = other();
      const step = eventWhere(elsewhere, 'monitor.scan.changed', (p) => p.scan.step === 'matching');
      const done = eventWhere(core, 'monitor.scan.changed', (p) => p.scan.state === 'done');
      const { scanId } = await core.monitor.scans.run({ serverId });
      // One scan per target at a time: a second run joins it.
      expect(await core.monitor.scans.run({ serverId })).toEqual({ scanId });
      expect((await step).scan.scanId).toBe(scanId);
      const { scan } = await done;
      expect(scan).toMatchObject({
        scanId,
        target: { serverId },
        trigger: 'manual',
        step: null,
        private: 1,
        counts: { critical: 1, high: 2, medium: 3 },
        newFindings: 6,
        fixedFindings: 0,
        error: null,
      });
      expect(scan.files.map((file) => file.format)).toEqual(['dpkg', 'composerInstalled', 'packageLock']);
      expect(await core.monitor.scans.get({ scanId })).toEqual(scan);
      expect((await core.monitor.scans.list({ serverId })).scans.map((s) => s.scanId)[0]).toBe(scanId);

      // Check now's `scan` kind runs one too.
      const checked = eventWhere(core, 'monitor.scan.changed', (p) => p.scan.scanId !== scanId);
      await core.monitor.servers.check({ serverId, checks: ['scan'] });
      expect((await checked).scan.target).toEqual({ serverId });
      await expect(core.monitor.scans.get({ scanId: 'scan_0' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    SCANS,
  );

  test(
    'a scan of a server that needs the user fails at once: a scan never prompts',
    async (ctx) => {
      const { core } = monitorWindows(ctx, 'monitor-sign-in');
      const serverId = await watchedId(core, 'web-1');
      const { scanId } = await core.monitor.scans.run({ serverId });
      expect(await core.monitor.scans.get({ scanId })).toMatchObject({
        state: 'failed',
        error: 'SSH_AUTH_FAILED',
      });
    },
    SCANS,
  );

  test(
    'a Project’s scan reads its lockfiles, and its end of life is its runtimes',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const projectId = await shopId(core);
      await vulnerabilityData(core, true);
      const done = eventWhere(core, 'monitor.scan.changed', (p) => p.scan.state === 'done');
      const { scanId } = await core.monitor.scans.run({ projectId });
      const { scan } = await done;
      expect(scan).toMatchObject({ scanId, target: { projectId }, counts: { high: 1 } });
      expect(scan.files.map((file) => [file.format, file.location.kind])).toEqual([
        ['packageLock', 'project'],
        ['composerLock', 'project'],
      ]);
      const { items } = await core.monitor.inventory.list({ projectId, scope: 'project' });
      expect(items.every((item) => item.location.kind === 'project')).toBe(true);
      const { findings } = await core.monitor.vulns.list({ projectId });
      expect(findings).toHaveLength(1);
      expect(findings[0]).toMatchObject({ scope: 'project', fixRoute: null, package: { name: 'axios' } });
      const eol = await core.monitor.eol.list({ projectId });
      expect(eol.items.map((item) => [item.product, item.where])).toEqual([
        ['php', { kind: 'project', projectId }],
        ['nodejs', { kind: 'project', projectId }],
      ]);
      await expect(core.monitor.scans.run({ projectId: 'no-such-project' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    SCANS,
  );

  test(
    'end of life with its data on: past it is high, within 90 days info; a distro build follows the OS',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      await core.settings.set({ key: 'monitor.endOfLifeData', value: true });
      await core.monitor.feeds.refresh({ feed: 'endOfLife' });
      const staging = await core.monitor.eol.list({ serverId: await watchedId(core, 'staging-1') });
      expect(staging.dataAt).not.toBeNull();
      expect(staging.items.find((item) => item.product === 'php')).toMatchObject({
        origin: 'ppa',
        follows: 'upstream',
        status: 'ended',
        severity: 'high',
        latest: '8.1.33',
      });
      const db1 = await core.monitor.eol.list({ serverId: await watchedId(core, 'db-1') });
      expect(db1.items.find((item) => item.product === 'mysql')).toMatchObject({
        follows: 'os',
        status: 'endingSoon',
        severity: 'info',
        latest: null,
      });
    },
    EOL,
  );

  test(
    'hardening and certificates: root’s checks are unread through a deploy login; a failing renewal shows',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const deploy = await core.monitor.hardening.list({ serverId });
      expect(deploy.unread).toEqual(['sshPasswordLogin', 'sshRootLogin', 'firewallOff']);
      expect(deploy.findings.find((f) => f.id === 'publicPort')).toMatchObject({
        severity: 'high',
        subject: '0.0.0.0:3306/tcp',
        fix: 'firewall',
        target: null,
      });
      const root = (await core.monitor.servers.list({})).available.find((s) => s.name === 'web-1 (root)')!;
      await core.monitor.servers.setLogin({ serverId, loginServerId: root.serverId });
      expect((await core.monitor.hardening.list({ serverId })).unread).toEqual([]);

      // staging-1's debug mode is the app's: its Project environment opens the fix.
      const stagingId = await watchedId(core, 'staging-1');
      const staging = await core.monitor.hardening.list({ serverId: stagingId });
      expect(staging.findings.find((f) => f.id === 'appDebugInProduction')?.target).toEqual({
        projectId: await shopId(core),
        environmentKey: 'staging',
      });
      const { certificates } = await core.monitor.certificates.list({ serverId: stagingId });
      expect(certificates).toHaveLength(1);
      expect(certificates[0]).toMatchObject({
        serverName: 'staging.shop.example.com',
        renewal: { ok: false },
      });
      expect(Date.parse(certificates[0]!.expiresAt!) - Date.now()).toBeLessThan(3 * DAY);
      await expect(core.monitor.certificates.list({ serverId: 'no-such-server' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    HARDENING,
  );
});
