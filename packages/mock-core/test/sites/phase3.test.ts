import type { SystemStep } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, describe, expect, it } from 'vitest';

import { PROJECT_IDS } from '#mock-core/fixtures/projects';
import { SITE_IDS } from '#mock-core/applets/sites/fixtures';
import { memoryStorage, setup } from '../helpers';

// The sites applet's Phase 3 in the mock (plan §5 PR 1, 2.32.0): managed runtimes, system changes, native services,
// shares, parity and worktrees made elsewhere. The UI builds against these until the core's WPs 13.15–13.22 land.

let teardown: (() => void) | null = null;
afterEach(() => {
  teardown?.();
  teardown = null;
});

function sites(scenario: 'sites' | 'sites-shared' | 'sites-nophp' = 'sites') {
  const env = setup({ scenario, storage: memoryStorage() });
  teardown = env.close;
  return env;
}

/** Confirms every approval box, as a user pressing OK. */
function confirmAll(core: CoreClient): void {
  core.on('prompt.request', (prompt) => {
    if (prompt.kind === 'confirm')
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'confirm', confirmed: true },
      });
  });
}

async function eventually(predicate: () => Promise<boolean>): Promise<void> {
  const started = Date.now();
  while (!(await predicate())) {
    if (Date.now() - started > 5000) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const KEYCHAIN = '/Users/dev/Library/Keychains/login.keychain-db';

const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('managed runtimes', () => {
  it('lists the manifest with what is installed: PHP 8.4 in, 8.5 to get, Node 22 with an update', async () => {
    const { core } = sites();
    const rows = await core.sites.managed.list({});
    const row = (kind: string, version: string) => rows.find((r) => r.kind === kind && r.version === version);
    expect(row('php', '8.4.23')).toMatchObject({
      state: 'installed',
      update: null,
      host: 'dl.static-php.dev',
    });
    expect(row('php', '8.5.8')).toMatchObject({ state: 'available', diskBytes: null });
    expect(row('node', '22.21.1')).toMatchObject({ state: 'installed', update: '22.22.0' });
    expect(row('node', '24.11.0')).toMatchObject({ state: 'available' });
    expect(row('postgres', '18.6.1')).toMatchObject({ state: 'installed', inUse: true });
  });

  it('plays an install to the end, and a cancelled one leaves nothing', async () => {
    const { core } = sites();
    const steps: string[] = [];
    core.on('sites.managed.progress', (p) => steps.push(`${p.step}:${p.state}`));
    const { installId } = await core.sites.managed.install({ kind: 'php', version: '8.5.8' });
    expect(installId).toMatch(/^install-/);
    await eventually(async () =>
      (await core.sites.managed.list({})).some((r) => r.version === '8.5.8' && r.state === 'installed'),
    );
    expect(steps).toContain('verify:running');
    expect(steps.at(-1)).toBe('probe:done');

    const second = await core.sites.managed.install({ kind: 'node', version: '24.11.0' });
    await core.sites.managed.cancel({ installId: second.installId });
    expect((await core.sites.managed.list({})).find((r) => r.version === '24.11.0')?.state).toBe('available');
  });

  it('refuses a build the manifest doesn’t have, and removing one in use', async () => {
    const { core } = sites();
    expect(await failure(core.sites.managed.install({ kind: 'php', version: '7.4.33' }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notAvailableHere' },
    });
    expect(await failure(core.sites.managed.remove({ kind: 'postgres', version: '18.6.1' }))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'runtimeInUse' },
    });
  });
});

describe('system integration', () => {
  it('starts with every change off, and binds apply to the preview', async () => {
    const { core } = sites();
    confirmAll(core);
    expect((await core.sites.system.list({})).map((c) => [c.kind, c.state])).toEqual([
      ['testNames', 'off'],
      ['caTrust', 'off'],
      ['lowPorts', 'off'],
    ]);
    const preview = await core.sites.system.preview({ kind: 'testNames' });
    expect(preview.steps[0]).toMatchObject({ action: 'writeFile', path: '/etc/resolver/test', admin: true });
    expect(
      await failure(core.sites.system.apply({ kind: 'testNames', previewHash: 'b'.repeat(64) })),
    ).toMatchObject({ code: 'PREVIEW_REQUIRED' });
    expect(
      await core.sites.system.apply({ kind: 'testNames', previewHash: preview.previewHash }),
    ).toMatchObject({
      state: 'on',
      mechanism: 'resolverFile',
    });
  });

  it('holds sites.dnsPort while .test names is on, as the core does', async () => {
    const { core } = sites();
    confirmAll(core);
    const refusal = { code: 'INVALID_INPUT', data: { reason: 'testNamesOn' } };
    await core.settings.set({ key: 'sites.dnsPort', value: 15354 });
    const preview = await core.sites.system.preview({ kind: 'testNames' });
    await core.sites.system.apply({ kind: 'testNames', previewHash: preview.previewHash });
    expect(await failure(core.settings.set({ key: 'sites.dnsPort', value: 15355 }))).toMatchObject(refusal);
    expect(await failure(core.settings.reset({}))).toMatchObject(refusal);
    // An invalid port reports the schema error, not the hold.
    const invalid = await failure(core.settings.set({ key: 'sites.dnsPort', value: 80 }));
    expect(invalid).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'Invalid value for setting sites.dnsPort',
    });
    expect(invalid).not.toMatchObject(refusal);
    expect((await core.settings.get())['sites.dnsPort']).toBe(15354);
    await core.settings.set({ key: 'sites.dnsPort', value: 15354 });
    const undo = await core.sites.system.preview({ kind: 'testNames', undo: true });
    await core.sites.system.undo({ kind: 'testNames', previewHash: undo.previewHash });
    await core.settings.reset({ keys: ['sites.dnsPort'] });
    expect((await core.settings.get())['sites.dnsPort']).toBe(15353);
  });

  it('trusts the CA as the core does on macOS, naming its certificate by the SHA-256 and SHA-1 it has', async () => {
    const { core } = sites();
    confirmAll(core);
    const preview = await core.sites.system.preview({ kind: 'caTrust' });
    const [write, add, remove] = preview.steps as [SystemStep, SystemStep, SystemStep];
    expect(write).toMatchObject({ action: 'writeFile', admin: false });
    const pem = write.action === 'writeFile' ? write.content : '';
    const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----|\s/g, '')), (char) => char.charCodeAt(0));
    const digest = async (algorithm: string) =>
      [...new Uint8Array(await crypto.subtle.digest(algorithm, der))]
        .map((byte) => byte.toString(16).padStart(2, '0'))
        .join('');
    const file = write.action === 'writeFile' ? write.path : '';
    expect(add).toMatchObject({
      action: 'run',
      argv: ['/usr/bin/security', 'add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', KEYCHAIN, file],
    });
    expect(remove).toMatchObject({ action: 'removeFile', path: file });

    const on = await core.sites.system.apply({ kind: 'caTrust', previewHash: preview.previewHash });
    expect(on.detail.fingerprint).toBe(await digest('SHA-256'));
    const undo = await core.sites.system.preview({ kind: 'caTrust', undo: true });
    expect(undo.steps).toEqual([
      {
        action: 'run',
        argv: [
          '/usr/bin/security',
          'delete-certificate',
          '-t',
          '-Z',
          (await digest('SHA-1')).toUpperCase(),
          KEYCHAIN,
        ],
        admin: false,
      },
    ]);
  });

  it('offers low ports as a manual script, and Check records exactly the script the user ran', async () => {
    const { core } = sites();
    const preview = await core.sites.system.preview({ kind: 'lowPorts' });
    expect(preview).toMatchObject({ manual: true, mechanism: 'sysctl' });
    expect(preview.script).toContain('sysctl -w net.ipv4.ip_unprivileged_port_start=80');
    const check = (previewHash: string) => core.sites.system.check({ kind: 'lowPorts', previewHash });
    expect((await check(preview.previewHash)).state).toBe('on');
    // A second press doesn't flip it back.
    expect((await check(preview.previewHash)).state).toBe('on');
    expect(await failure(check('d'.repeat(64)))).toMatchObject({ code: 'PREVIEW_REQUIRED' });
    const undo = await core.sites.system.preview({ kind: 'lowPorts', undo: true });
    expect((await check(undo.previewHash)).state).toBe('off');
  });

  it('serves shop over HTTPS on its .test name once both are on', async () => {
    const { core } = sites('sites-shared');
    await eventually(async () => (await core.sites.get({ siteId: SITE_IDS.shop })).url !== null);
    expect((await core.sites.get({ siteId: SITE_IDS.shop })).url).toBe('https://shop.test:8443');
  });
});

describe('native services', () => {
  it('lists Postgres running, MySQL not installed, and Redis unavailable on this computer', async () => {
    const { core } = sites();
    const byId = Object.fromEntries((await core.sites.native.list({})).map((s) => [s.id, s]));
    expect(byId['postgres-18']).toMatchObject({ state: 'running', port: 5432, available: true });
    expect(byId['mysql-8.4']).toMatchObject({ state: 'notInstalled', problem: 'serviceNotInstalled' });
    expect(byId['redis-9']).toMatchObject({ available: false, port: null });
    expect(byId['mysql-8.4']?.usedBy).toContain(SITE_IDS.shop);
    expect(byId['mysql-8.4']?.env).toContainEqual({ key: 'DB_PASSWORD', value: '' });
  });

  it('refuses to start one whose runtime isn’t installed, and lists the ones a site uses', async () => {
    const { core } = sites();
    expect(await failure(core.sites.native.start({ id: 'mysql-8.4' }))).toMatchObject({
      data: { reason: 'serviceNotInstalled' },
    });
    expect((await core.sites.services.list({ siteId: SITE_IDS.shop })).native).toEqual([
      { id: 'mysql-8.4', kind: 'mysql', state: 'notInstalled', port: 3306 },
    ]);
  });

  it('keeps an S3 instance’s buckets: listed while it runs, created, emptied and removed by typed name (B8)', async () => {
    const { core } = sites();
    confirmAll(core);
    const s3 = (await core.sites.native.list({})).find((s) => s.id === 's3-1');
    expect(s3).toMatchObject({ kind: 's3', available: true, port: 9000, uiPort: 9001 });
    // 2.78.0: this computer's pair; its secret key is a hidden line, copied only through the core.
    expect(s3?.env).toContainEqual({ key: 'AWS_SECRET_ACCESS_KEY', value: '', hidden: true });
    expect(await core.sites.services.copyEnv({ lines: s3?.env ?? [] })).toEqual({ copied: true });
    expect(
      await failure(
        core.sites.services.copyEnv({ lines: [{ key: 'DB_PASSWORD', value: '', hidden: true }] }),
      ),
    ).toMatchObject({ code: 'INVALID_INPUT' });
    await core.sites.managed.install({ kind: 's3', version: '1.0.5' });
    await eventually(async () =>
      (await core.sites.managed.list({})).some((r) => r.kind === 's3' && r.state === 'installed'),
    );
    expect(await failure(core.sites.native.entities.list({ id: 's3-1' }))).toMatchObject({
      data: { reason: 'serviceNotRunning' },
    });
    await core.sites.native.start({ id: 's3-1' });
    await eventually(async () =>
      (await core.sites.native.list({})).some((s) => s.id === 's3-1' && s.state === 'running'),
    );
    const bucket = { id: 's3-1', kind: 'bucket', name: 'shop-uploads' } as const;
    expect((await core.sites.native.entities.list({ id: 's3-1' })).map((b) => b.name)).toEqual([
      'shop-uploads',
    ]);
    expect(await failure(core.sites.native.entities.create(bucket))).toMatchObject({
      data: { reason: 'entityExists' },
    });
    await core.sites.native.entities.create({ ...bucket, name: 'media' });
    expect(await failure(core.sites.native.entities.remove({ ...bucket, typed: 'shop' }))).toMatchObject({
      code: 'INVALID_INPUT',
    });
    await core.sites.native.entities.empty({ ...bucket, typed: 'shop-uploads' });
    await core.sites.native.entities.remove({ ...bucket, typed: 'shop-uploads' });
    expect((await core.sites.native.entities.list({ id: 's3-1' })).map((b) => b.name)).toEqual(['media']);
    expect(
      await failure(core.sites.native.entities.empty({ ...bucket, typed: 'shop-uploads' })),
    ).toMatchObject({ code: 'NOT_FOUND', data: { reason: 'entityNotFound' } });
    expect(await failure(core.sites.native.entities.list({ id: 'mailpit-1' }))).toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});

describe('shares', () => {
  it('fails an ngrok share without a token before asking anything, and asks before a LAN share', async () => {
    const { core } = sites();
    const prompts: string[] = [];
    core.on('prompt.request', (prompt) => {
      prompts.push(prompt.kind);
      if (prompt.kind === 'confirm')
        void core.prompts.respond({
          promptId: prompt.promptId,
          response: { kind: 'confirm', confirmed: true },
        });
    });
    await eventually(async () => (await core.sites.get({ siteId: SITE_IDS.shop })).directUrl !== null);
    const failed = await core.sites.shares.start({ siteId: SITE_IDS.shop, kind: 'ngrok', minutes: 60 });
    expect(failed).toMatchObject({ share: { state: 'failed', problem: 'tokenMissing' }, shareSecret: null });
    expect(prompts).toEqual([]);
    await core.sites.shares.stop({ siteId: SITE_IDS.shop });

    const started = await core.sites.shares.start({
      siteId: SITE_IDS.shop,
      kind: 'lan',
      minutes: 15,
      address: '192.168.1.20',
    });
    // local's deploy rung is allow; a share asks at least confirm (Q14).
    expect(prompts).toEqual(['confirm']);
    expect(started.shareSecret).toMatch(/^[0-9a-f]{32}$/);
    await eventually(async () => (await core.sites.get({ siteId: SITE_IDS.shop })).share?.state === 'on');
    const share = (await core.sites.get({ siteId: SITE_IDS.shop })).share;
    expect(share?.url).toMatch(/^http:\/\/192\.168\.1\.20:\d+\/$/);
    expect(JSON.stringify(await core.sites.list({}))).not.toContain(started.shareSecret);
    expect(await core.sites.shares.link({ siteId: SITE_IDS.shop })).toEqual({
      url: share?.url,
      shareSecret: started.shareSecret,
    });
    const trust = (await core.sites.checks({ siteId: SITE_IDS.shop })).find((c) => c.id === 'trustProxies');
    expect(trust).toMatchObject({ state: 'warning', problem: 'proxiesNotTrusted' });
    // The core's own shape (checks.ts trustProxiesRow): the line to add, and nothing else.
    expect(trust?.values).toEqual({ snippet: "->trustProxies(at: '127.0.0.1')" });
  });

  it('leaves an ended share with its reason when its site stops, until the next one', async () => {
    const { core } = sites('sites-shared');
    expect((await core.sites.get({ siteId: SITE_IDS.shop })).share).toMatchObject({
      kind: 'cloudflare',
      state: 'on',
      url: 'https://quiet-river-4821.trycloudflare.com/',
    });
    expect((await core.sites.shares.link({ siteId: SITE_IDS.shop })).shareSecret).toMatch(/^[0-9a-f]{32}$/);
    await core.sites.stop({ siteId: SITE_IDS.shop });
    expect((await core.sites.get({ siteId: SITE_IDS.shop })).share).toMatchObject({
      state: 'ended',
      problem: 'siteStopped',
      url: null,
    });
    expect(await core.sites.shares.link({ siteId: SITE_IDS.shop })).toEqual({ url: null, shareSecret: null });
    expect(
      await failure(core.sites.shares.start({ siteId: SITE_IDS.blog, kind: 'cloudflare', minutes: 60 })),
    ).toMatchObject({ data: { reason: 'notSharable' } });
  });
});

describe('parity and worktrees', () => {
  it('compares shop with production by name, and says when an environment has no server', async () => {
    const { core } = sites();
    const production = await core.sites.parity({ projectId: PROJECT_IDS.shop, environmentKey: 'production' });
    expect(production.server).not.toBeNull();
    expect(production.env.filter((row) => row.server === 'missing').map((row) => row.key)).toEqual([
      'STRIPE_KEY',
      'STRIPE_SECRET',
    ]);
    expect(production.php.match).toBe('minor');
    const local = await core.sites.parity({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
    expect(local).toMatchObject({ server: null, serverEnv: 'unknown', problems: ['noServer'] });
  });

  it('adopts the hotfix worktree as the user’s, and refuses a path git doesn’t list', async () => {
    const { core } = sites();
    const worktrees = await core.sites.branches.worktrees({ projectId: PROJECT_IDS.shop });
    const hotfix = worktrees.find((w) => w.branch === 'hotfix/login');
    expect(hotfix?.siteId).toBeNull();
    expect(
      await failure(
        core.sites.branches.adopt({ projectId: PROJECT_IDS.shop, path: '/Users/dev/Code/elsewhere' }),
      ),
    ).toMatchObject({ code: 'INVALID_INPUT' });
    const site = await core.sites.branches.adopt({ projectId: PROJECT_IDS.shop, path: hotfix!.path });
    expect(site.branch).toMatchObject({ worktreeOwner: 'user', database: null, mainSiteId: SITE_IDS.shop });
  });
});

// Local sites Phase 3 plan §3.1 (PR 4's browser spec): a machine with no PHP, so the php rung's one action is a managed
// install of the manifest's PHP that the site's constraint accepts.
describe('the sites-nophp scenario', () => {
  it('offers the manifest’s PHP on the php rung, and fixing it installs that PHP', async () => {
    const { core } = sites('sites-nophp');
    const php = (await core.sites.checks({ siteId: SITE_IDS.shop })).find((c) => c.id === 'php');
    expect(php).toMatchObject({
      state: 'problem',
      action: 'installPhp',
      values: { kind: 'php', install: '8.5.8' },
    });
    expect((await core.sites.managed.list({})).filter((r) => r.kind === 'php').map((r) => r.state)).toEqual([
      'available',
      'available',
    ]);
    const { installId } = await core.sites.fixCheck({ siteId: SITE_IDS.shop, action: 'installPhp' });
    expect(installId).toBeTruthy();
    await eventually(async () =>
      (await core.sites.managed.list({})).some((r) => r.version === '8.5.8' && r.state === 'installed'),
    );
  });
});
