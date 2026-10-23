import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type {
  DeployProjectSection,
  DeploySite,
  Project,
  Server,
  ServerCertificate,
  ServerChangeRequest,
  ServerChangeSet,
  ServerOperation,
  ServerProbe,
} from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import type { LinkedEnvironment, PlannedFile, PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { renderSite, site } from '#core/applets/deploy/changes/areas/site';
import { RENEWAL_HOOK, tls } from '#core/applets/deploy/changes/areas/tls';
import { stampHeader } from '#core/applets/deploy/changes/header';
import { parseRead, readScript, type LiveFile, type ServerDns } from '#core/applets/deploy/changes/read';
import { checkOperations } from '#core/applets/deploy/changes/script';
import { managedName } from '#core/applets/deploy/changes/templates';
import { EMAIL_NOT_STORED, storedChangeSet } from '#core/applets/deploy/jobs/records';

// TLS (deploy Phase 2 plan §3.4, PR 11, DEPLOY-25): certbot issues the certificate on the Server, through the site's
// ACME folder, before the site file names it; then the site file gets its TLS block, the renewal hook reloads nginx
// after each renewal, and nginx is checked and reloaded. Removing deletes the certificate after nginx stopped naming
// it. {brand} reads no private key and reaches no ACME server, and the Let's Encrypt email is never stored.

const exe = brand.executableName;
const name = managedName('/var/www/shop');
const AVAILABLE = `/etc/nginx/sites-available/${name}.conf`;
const POOL = `/etc/php/8.3/fpm/pool.d/${name}.conf`;
const ACME = `/var/lib/${exe}/acme`;
const DOMAINS = ['shop.example.com', 'www.shop.example.com'];

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'staging' } as Server;

const probe: ServerProbe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  uptimeSeconds: 100,
  load: [0, 0, 0],
  memory: { totalKb: 1, availableKb: 1 },
  disk: { totalKb: 1, freeKb: 1 },
  privilege: 'sudo',
  home: '/home/deploy',
  php: [{ version: '8.3', fpm: 'active', cliDefault: true }],
  services: [],
  tools: {
    nginx: 'nginx version: nginx/1.24.0',
    supervisor: null,
    certbot: 'certbot 2.9.0',
    ufw: null,
  },
  probedAt: '2026-10-24T09:00:00.000Z',
};

const SITE: DeploySite = { domains: DOMAINS, tls: 'letsencrypt', clientMaxBodySize: '64m' };

function environment(site: Partial<DeploySite> | null = {}): LinkedEnvironment {
  return {
    project: { id: 'p1', name: 'Shop' } as Project,
    environment: { key: 'staging', name: 'Staging', tag: 'staging' },
    settings: { path: '/var/www/shop', ...(site === null ? {} : { site: { ...SITE, ...site } }) },
    section: {
      recipe: { strategy: 'releases', php: '8.3' },
      environments: {},
    } as unknown as DeployProjectSection,
  };
}

type TlsRequest = Extract<ServerChangeRequest, { area: 'tls' }>;
const request = (action: 'issue' | 'remove', email?: string): TlsRequest => ({
  area: 'tls',
  projectId: 'p1',
  environmentKey: 'staging',
  action,
  ...(email === undefined ? {} : { email }),
});

const label = { project: 'Shop', environmentKey: 'staging' };
/** The site as PR 10 applied it: plain HTTP with the ACME folder, its header naming this environment. */
const applied = (tlsBlock = false, domains = DOMAINS): Map<string, LiveFile> => {
  const files = renderSite({
    path: '/var/www/shop',
    site: { ...SITE, domains },
    php: '8.3',
    appUser: 'deploy',
    tls: tlsBlock,
  });
  return new Map(
    files.map((file): [string, LiveFile] => [
      file.path,
      { kind: 'file', text: stampHeader(file.path, file.body ?? '', label), hash: 'h' },
    ]),
  );
};

const HERE: ServerDns = {
  addresses: ['203.0.113.7', '2001:db8::7'],
  resolved: new Map(DOMAINS.map((domain) => [domain, ['203.0.113.7']])),
};
const CERTIFICATE: ServerCertificate = { name, domains: DOMAINS, expiresAt: '2027-01-22T09:00:00.000Z' };

function plan(
  req: TlsRequest,
  options: {
    env?: LinkedEnvironment;
    live?: Map<string, LiveFile>;
    dns?: ServerDns;
    certificates?: ServerCertificate[] | null;
    probe?: ServerProbe;
  } = {},
) {
  return tls.plan({
    request: req,
    server,
    probe: options.probe ?? probe,
    privilege: 'sudo',
    environment: options.env ?? environment(),
    appUser: 'deploy',
    live: options.live ?? applied(),
    certificates: options.certificates === undefined ? [] : options.certificates,
    dns: options.dns ?? HERE,
  });
}

const files = (operations: PlannedOperation[]) =>
  operations.filter((op): op is PlannedFile => op.kind === 'file');
const commands = (operations: PlannedOperation[]) =>
  operations.flatMap((op) => (op.kind === 'command' ? [[op.why, ...op.argv].join(' ')] : []));
const bodyOf = (operations: PlannedOperation[], file: string) =>
  files(operations).find((op) => op.path === file)?.body ?? null;
const golden = (text: string | null) => (text ?? '').replaceAll(exe, '<exe>');

/** As the engine turns planned operations into a change set's: files already as planned drop out. */
function asRun(operations: PlannedOperation[], live: ReadonlyMap<string, LiveFile>): ServerOperation[] {
  return operations.flatMap((op): ServerOperation[] => {
    if (op.kind === 'packages') return [op];
    if (op.kind === 'command') return [{ ...op, sudo: true }];
    const found = live.get(op.path);
    const before = found?.kind === 'file' ? found.text : null;
    const after = op.body === null ? null : stampHeader(op.path, op.body, op.label ?? label);
    if (before === after || (before === null && after === null)) return [];
    return [{ ...op, before, beforeHash: before && 'a'.repeat(64), after, diff: '', drift: null }];
  });
}

const CERTBOT = [
  'issue certbot certonly --webroot -w',
  ACME,
  '--cert-name',
  name,
  '-d shop.example.com -d www.shop.example.com --non-interactive --agree-tos',
].join(' ');

describe('the TLS area', () => {
  it('is the tls area of the change-set engine, and reads the site, its certificate and its domains', () => {
    expect(AREAS.tls).toBe(tls);
    expect(tls.reads(request('issue'), environment())).toEqual({
      paths: [AVAILABLE, RENEWAL_HOOK],
      appUser: true,
      managed: true,
      certificates: true,
      resolve: DOMAINS,
    });
    expect(tls.reads(request('remove'), environment())).toMatchObject({ certificates: true, resolve: [] });
  });

  it('issues with certbot before any file changes, with the email or without one', () => {
    const withEmail = plan(request('issue', 'ops@example.com'));
    expect(withEmail.riskClass).toBe('write');
    expect(commands(withEmail.operations)).toEqual([
      `other install -d -m 0755 /var/lib/${exe} ${ACME}`,
      `${CERTBOT} --email ops@example.com --no-eff-email`,
      `link ln -sfn -- ${AVAILABLE} /etc/nginx/sites-enabled/${name}.conf`,
      'validate nginx -t',
      'validate php-fpm8.3 -t',
      'reload systemctl reload php8.3-fpm',
      'reload systemctl reload nginx',
    ]);
    const firstFile = withEmail.operations.findIndex((op) => op.kind === 'file');
    const certbot = withEmail.operations.findIndex((op) => op.kind === 'command' && op.why === 'issue');
    expect(certbot).toBeLessThan(firstFile);
    expect(commands(plan(request('issue')).operations)).toContain(
      `${CERTBOT} --register-unsafely-without-email`,
    );
    // Only Let's Encrypt's ACME endpoint, which the Server reaches; {brand} reaches none.
    expect(withEmail.serverReaches).toEqual(['acme-v02.api.letsencrypt.org']);
  });

  it('gives the site its TLS block, adds the renewal hook (root’s, 0755), and keeps the pool', async () => {
    const live = applied();
    const { operations } = plan(request('issue'), { live });
    const nginx = bodyOf(operations, AVAILABLE) ?? '';
    expect(nginx).toContain(`ssl_certificate /etc/letsencrypt/live/${name}/fullchain.pem;`);
    expect(nginx).toContain(`root ${ACME};`);
    const hook = files(operations).find((op) => op.path === RENEWAL_HOOK);
    expect(hook).toMatchObject({ owner: 'root', group: 'root', mode: '0755' });
    expect(hook?.label).toBeNull();
    await expect(golden(hook?.body ?? null)).toMatchFileSnapshot('golden/renewal-hook.golden');
    const run = asRun(operations, live);
    // The pool is already as rendered: only the site file and the hook change.
    expect(run.flatMap((op) => (op.kind === 'file' ? [op.path] : []))).toEqual([AVAILABLE, RENEWAL_HOOK]);
    expect(run.some((op) => op.kind === 'file' && op.path === POOL)).toBe(false);
    expect(() => checkOperations(run)).not.toThrow();
  });

  it('warns that Let’s Encrypt must reach port 80, and when a domain doesn’t resolve to this Server', () => {
    expect(plan(request('issue')).warnings).toEqual(['acmeNeedsPort80']);
    const elsewhere: ServerDns = {
      addresses: HERE.addresses,
      resolved: new Map([
        ['shop.example.com', ['203.0.113.7']],
        ['www.shop.example.com', ['198.51.100.9']],
      ]),
    };
    expect(plan(request('issue'), { dns: elsewhere }).warnings).toEqual(['dnsNotHere', 'acmeNeedsPort80']);
    const unresolved: ServerDns = { addresses: HERE.addresses, resolved: new Map() };
    expect(plan(request('issue'), { dns: unresolved }).warnings).toEqual(['dnsNotHere', 'acmeNeedsPort80']);
    const ipv6: ServerDns = {
      addresses: HERE.addresses,
      resolved: new Map(DOMAINS.map((domain) => [domain, ['2001:DB8::7']])),
    };
    expect(plan(request('issue'), { dns: ipv6 }).warnings).toEqual(['acmeNeedsPort80']);
    expect(
      plan(request('remove'), { certificates: [CERTIFICATE], live: applied(true) }).warnings ?? [],
    ).toEqual([]);
  });

  it('refuses before the site serves its domains, or when its project file asks for no TLS', () => {
    expect(() => plan(request('issue'), { live: new Map() })).toThrow(
      expect.objectContaining({ data: { reason: 'noSite' } }),
    );
    expect(() => plan(request('issue'), { live: applied(false, ['shop.example.com']) })).toThrow(
      expect.objectContaining({ data: { reason: 'noSite' } }),
    );
    expect(() => plan(request('issue'), { env: environment({ tls: 'none' }) })).toThrow(
      expect.objectContaining({ data: { reason: 'noSite' } }),
    );
    expect(() => plan(request('issue'), { env: environment(null) })).toThrow(
      expect.objectContaining({ data: { reason: 'noSite' } }),
    );
    const other = applied();
    other.set(AVAILABLE, {
      kind: 'file',
      text: stampHeader(AVAILABLE, 'server {}\n', { project: 'Blog', environmentKey: 'production' }),
      hash: 'h',
    });
    expect(() => plan(request('issue'), { live: other })).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'path' } }),
    );
  });

  it('refuses without certbot, and an email or a domain certbot’s argv can’t take', () => {
    expect(() =>
      plan(request('issue'), { probe: { ...probe, tools: { ...probe.tools, certbot: null } } }),
    ).toThrow(expect.objectContaining({ data: { reason: 'toolMissing' } }));
    for (const email of ['-x@example.com', 'a b@example.com', 'ops@example.com\n--staging'])
      expect(() => plan(request('issue', email))).toThrow(
        expect.objectContaining({ data: { reason: 'unsafeValue', field: 'email' } }),
      );
    expect(() =>
      plan(request('issue'), { env: environment({ domains: ['shop.example.com', '*.example.com'] }) }),
    ).toThrow(expect.objectContaining({ data: { reason: 'unsafeValue', field: 'site.domains.1' } }));
  });

  it('removes: the TLS block first, then the certificate once nginx no longer names it', () => {
    const live = applied(true);
    const { operations, riskClass } = plan(request('remove'), { live, certificates: [CERTIFICATE] });
    expect(riskClass).toBe('write');
    expect(bodyOf(operations, AVAILABLE)).not.toContain('ssl_certificate');
    expect(commands(operations).slice(-2)).toEqual([
      'reload systemctl reload nginx',
      `remove certbot delete --cert-name ${name} --non-interactive`,
    ]);
    expect(() => checkOperations(asRun(operations, live))).not.toThrow();
    // No certificate on the Server: nothing to delete.
    expect(commands(plan(request('remove'), { live, certificates: [] }).operations).join('\n')).not.toContain(
      'certbot',
    );
  });

  it('keeps the email out of the change set a window or a job record sees', () => {
    const { operations } = plan(request('issue', 'ops@example.com'));
    const changeSet = {
      request: request('issue', 'ops@example.com'),
      operations: asRun(operations, applied()),
    } as unknown as ServerChangeSet;
    const stored = storedChangeSet(changeSet);
    expect(JSON.stringify(stored)).not.toContain('ops@example.com');
    expect(JSON.stringify(stored)).toContain(`"--email","${EMAIL_NOT_STORED}"`);
  });
});

describe('the renewal hook', () => {
  const unix = process.platform !== 'win32';
  const dir = mkdtempSync(path.join(tmpdir(), 'deploy-tls-hook-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it.runIf(unix)('runs as certbot runs a hook, through the shell, with its header first', () => {
    const hook = files(plan(request('issue')).operations).find((op) => op.path === RENEWAL_HOOK);
    const file = path.join(dir, `${exe}-reload-nginx`);
    writeFileSync(file, stampHeader(RENEWAL_HOOK, hook?.body ?? '', null));
    chmodSync(file, 0o755);
    expect(readFileSync(file, 'utf8').split('\n')[0]).toMatch(/^# .*-managed v1 sha256:/);
    const bin = path.join(dir, 'bin');
    execFileSync('mkdir', ['-p', bin]);
    writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$*" >> '${dir}/calls.log'\n`, {
      mode: 0o755,
    });
    execFileSync('sh', ['-c', file], { env: { PATH: `${bin}:/usr/bin:/bin` } });
    expect(readFileSync(path.join(dir, 'calls.log'), 'utf8')).toBe('reload nginx\n');
  });
});

describe('certificates on the Server', () => {
  const MARKER = 'f'.repeat(32);
  const frame = (...fields: string[]) => `\x1e${MARKER}\x1f${fields.join('\x1f')}\n`;

  it('are read with certbot as root, names, domains and expiry only, never live/ or archive/', () => {
    const script = readScript(MARKER, {
      root: 'sudo',
      paths: [],
      managed: true,
      owners: [],
      certificates: true,
    });
    expect(script).toContain('certbot certificates');
    expect(script).not.toMatch(/\/etc\/letsencrypt\/(?:live|archive)/);
    expect(script).not.toMatch(/privkey|Private Key/);
    expect(
      readScript(MARKER, { root: null, paths: [], managed: true, owners: [], certificates: true }),
    ).not.toContain('certbot');
    const read = parseRead(
      frame('certs', 'ok') +
        frame(
          'cert',
          name,
          'shop.example.com www.shop.example.com',
          '2027-01-22 09:00:00+00:00 (VALID: 89 days)',
        ) +
        frame('cert', 'bad name;', 'x', '2027-01-22 09:00:00+00:00') +
        frame('cert', 'old', 'old.example.com', 'never'),
      MARKER,
    );
    expect(read.certificates).toEqual([CERTIFICATE]);
    expect(parseRead(frame('certs', 'failed'), MARKER).certificates).toBeNull();
    expect(parseRead('', MARKER).certificates).toBeNull();
  });

  it('resolve each domain asked for on the Server, against its own addresses', () => {
    const script = readScript(MARKER, {
      root: 'sudo',
      paths: [],
      managed: false,
      owners: [],
      resolve: ['shop.example.com'],
    });
    expect(script).toContain("resolve 'shop.example.com'");
    expect(() =>
      readScript(MARKER, { root: 'sudo', paths: [], managed: false, owners: [], resolve: ['$(reboot)'] }),
    ).toThrow();
    const read = parseRead(
      frame('here', '203.0.113.7', '2001:db8::7') + frame('resolves', 'shop.example.com', '203.0.113.7'),
      MARKER,
    );
    expect(read.dns).toEqual({
      addresses: ['203.0.113.7', '2001:db8::7'],
      resolved: new Map([['shop.example.com', ['203.0.113.7']]]),
    });
  });

  it('decide whether the site renders its TLS block, as the Server page expects it', () => {
    const expected = (certificates: ServerCertificate[] | null, live = new Map<string, LiveFile>()) =>
      site
        .expected?.({ server, probe, environment: environment(), appUser: 'deploy', certificates, live })
        .find((file) => file.path === AVAILABLE)?.body ?? '';
    expect(expected([CERTIFICATE])).toContain('ssl_certificate');
    expect(expected([])).not.toContain('ssl_certificate');
    // certbot unread: the live file says.
    expect(expected(null, applied(true))).toContain('ssl_certificate');
    expect(expected(null)).not.toContain('ssl_certificate');
    const sitePlan = (certificates: ServerCertificate[]) =>
      site.plan({
        request: { area: 'site', projectId: 'p1', environmentKey: 'staging', action: 'apply' },
        server,
        probe,
        privilege: 'sudo',
        environment: environment(),
        appUser: 'deploy',
        live: applied(true),
        certificates,
      });
    // A certificate deleted by hand: applying the site drops the block nginx -t would refuse.
    expect(bodyOf(sitePlan([]).operations, AVAILABLE)).not.toContain('ssl_certificate');
    expect(bodyOf(sitePlan([CERTIFICATE]).operations, AVAILABLE)).toContain('ssl_certificate');
    // Review of #293: a domain the certificate doesn't cover yet isn't sent to HTTPS until it does.
    const older = { ...CERTIFICATE, domains: ['shop.example.com'] };
    expect(bodyOf(sitePlan([older]).operations, AVAILABLE)).not.toContain('ssl_certificate');
    expect(expected([older])).not.toContain('ssl_certificate');
  });

  it('deletes the site’s certificate when the site is removed, so certbot’s timer doesn’t renew it (review of #293)', () => {
    const removal = (certificates: ServerCertificate[]) =>
      site.plan({
        request: { area: 'site', projectId: 'p1', environmentKey: 'staging', action: 'remove' },
        server,
        probe,
        privilege: 'sudo',
        environment: environment(),
        appUser: null,
        live: applied(true),
        certificates,
      });
    const removed = removal([CERTIFICATE]);
    expect(commands(removed.operations).at(-1)).toBe(
      `remove certbot delete --cert-name ${name} --non-interactive`,
    );
    expect(() => checkOperations(asRun(removed.operations, applied(true)))).not.toThrow();
    expect(commands(removal([]).operations).join('\n')).not.toContain('certbot');
    expect(
      site.reads(
        { area: 'site', projectId: 'p1', environmentKey: 'staging', action: 'remove' },
        environment(),
      ),
    ).toMatchObject({ certificates: true });
  });
});
