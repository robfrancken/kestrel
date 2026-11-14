import { MonitorCertificatesSchema, MonitorHardeningSchema, type MonitorHardening } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { AuditRead } from '#core/servers/audit';
import type { FirewallRead } from '#core/servers/firewall-read';
import { certificatesOf, parseCertificate } from '../certificates';
import { hardeningFindings, mergeHardening, type HardeningContext } from '../hardening';
import { nginxServers } from '../remote/discover';
import type { EnvFacts, HardeningApp, HardeningRead } from '../remote/hardening';

// Monitor applet design §4.8, MON-26 and MON-27 (WP 16.13): the hardening checks judged from a read, their history,
// and the certificates nginx serves.

const T0 = Date.parse('2026-11-14T09:00:00.000Z');
const DAY = 86_400_000;
const CERT = '/etc/letsencrypt/live/shop.example.com/fullchain.pem';

const audit = (overrides: Partial<AuditRead> = {}): AuditRead => ({
  sshd: {
    passwordAuthentication: false,
    kbdInteractiveAuthentication: false,
    usePam: true,
    permitRootLogin: 'no',
    ports: [22],
  },
  unattendedUpgrades: true,
  sudoUsers: [{ name: 'deploy', unprompted: true }],
  ports: [],
  rebootRequired: true,
  fail2ban: true,
  securityUpdates: 3,
  foreignRules: 0,
  ...overrides,
});

const ufw = (active: boolean): FirewallRead => ({
  client: null,
  active,
  ipv6: false,
  defaultIncoming: 'deny',
  v4: { text: '', hash: '' },
  v6: { text: '', hash: '' },
});

const port = (number: number, address = '0.0.0.0') => ({
  protocol: 'tcp' as const,
  address,
  port: number,
  process: null,
  public: address === '0.0.0.0',
});

const shop: HardeningApp = {
  path: '/var/www/shop',
  envFile: '/var/www/shop/shared/.env',
  name: 'shop',
  target: { projectId: 'p1', environmentKey: 'production' },
};

function read(overrides: { audit?: Partial<AuditRead>; [key: string]: unknown } = {}): HardeningRead {
  const { audit: auditOverrides, ...rest } = overrides;
  return {
    audit: audit(auditOverrides),
    facts: { ufw: true, ntp: true, php: [], nginx: new Map(), servers: [], timers: [] },
    firewall: ufw(true),
    plan: { envs: [], roots: [], certificates: [] },
    apps: { envs: new Map(), git: new Map(), certificates: new Map() },
    ...rest,
  };
}

const ctx = (overrides: Partial<HardeningContext> = {}): HardeningContext => ({
  login: 'deploy',
  environment: 'production',
  expectedPorts: [],
  apps: [shop],
  ...overrides,
});

const ids = (result: ReturnType<typeof hardeningFindings>) =>
  result.findings.map((finding) => [finding.id, finding.severity, finding.subject]);

describe('hardening', () => {
  it('finds nothing on a hardened server, and leaves the reboot and the updates to the Updates tab', () => {
    expect(hardeningFindings(read(), ctx())).toEqual({ findings: [], unread: [] });
  });

  it('takes SSH, unattended upgrades, sudo and fail2ban from the shared audit, in its own words', () => {
    const result = hardeningFindings(
      read({
        audit: {
          sshd: {
            passwordAuthentication: true,
            kbdInteractiveAuthentication: false,
            usePam: true,
            permitRootLogin: 'prohibit-password',
            ports: [22],
          },
          unattendedUpgrades: false,
          sudoUsers: [
            { name: 'deploy', unprompted: true },
            { name: 'alice', unprompted: true },
            { name: 'bob', unprompted: false },
          ],
          fail2ban: false,
        },
      }),
      ctx(),
    );
    expect(ids(result)).toEqual([
      ['sshPasswordLogin', 'high', null],
      // fail2ban matters more while passwords are taken.
      ['noFail2ban', 'medium', null],
      ['noUnattendedUpgrades', 'medium', null],
      ['sshRootLogin', 'info', null],
      ['sudoNoPassword', 'info', 'alice'],
    ]);
    expect(result.findings.find((f) => f.id === 'sshPasswordLogin')).toMatchObject({
      fix: 'ssh',
      target: null,
    });
    expect(result.findings.find((f) => f.id === 'noFail2ban')?.fix).toBe('fail2ban');
    expect(ids(hardeningFindings(read({ audit: { fail2ban: false } }), ctx()))).toEqual([
      ['noFail2ban', 'low', null],
    ]);
  });

  it('calls what root reads unread through a login without it, never passed', () => {
    const result = hardeningFindings(
      read({
        audit: { sshd: null, sudoUsers: [{ name: 'alice', unprompted: null }], foreignRules: null },
        firewall: null,
      }),
      ctx(),
    );
    expect(result.unread).toEqual(['sshPasswordLogin', 'sshRootLogin', 'firewallOff', 'sudoNoPassword']);
    expect(result.findings).toEqual([]);
  });

  it('counts the firewall off only when no other firewall holds rules', () => {
    const off = (foreignRules: number | null, installed = true) =>
      hardeningFindings(
        read({
          audit: { foreignRules },
          facts: { ...read().facts, ufw: installed },
          firewall: installed ? ufw(false) : null,
        }),
        ctx(),
      );
    expect(ids(off(0))).toEqual([['firewallOff', 'high', null]]);
    expect(ids(off(0, false))).toEqual([['firewallOff', 'high', null]]);
    expect(off(4).findings).toEqual([]);
    expect(off(null).unread).toEqual(['firewallOff']);
  });

  it('judges public ports by what listens, says when the firewall blocks one, and keeps quiet about expected ones', () => {
    const ports = [port(22), port(443), port(3306), port(8080), port(6379, '127.0.0.1'), port(9000)];
    const open = hardeningFindings(
      read({ audit: { ports }, firewall: ufw(false) }),
      ctx({ expectedPorts: [9000] }),
    );
    expect(ids(open)).toEqual([
      ['firewallOff', 'high', null],
      ['publicPort', 'high', '0.0.0.0:3306/tcp'],
      ['publicPort', 'medium', '0.0.0.0:8080/tcp'],
    ]);
    expect(open.findings[0]?.fix).toBe('firewall');
    // ufw on, denying by default: still listed, as info.
    const blocked = hardeningFindings(read({ audit: { ports } }), ctx({ expectedPorts: [9000] }));
    expect(ids(blocked)).toEqual([
      ['publicPort', 'info', '0.0.0.0:3306/tcp'],
      ['publicPort', 'info', '0.0.0.0:8080/tcp'],
    ]);
  });

  it('checks the clock, and PHP’s display_errors in production only', () => {
    const facts = {
      ...read().facts,
      ntp: false,
      php: [
        { version: '8.3', displayErrors: true },
        { version: '8.2', displayErrors: false },
        { version: '7.4', displayErrors: null },
      ],
    };
    const production = hardeningFindings(read({ facts }), ctx());
    expect(ids(production)).toEqual([
      ['phpDisplayErrors', 'medium', '8.3'],
      ['timeNotSynced', 'low', null],
    ]);
    expect(production.unread).toEqual(['phpDisplayErrors']);
    expect(ids(hardeningFindings(read({ facts }), ctx({ environment: 'staging' })))).toEqual([
      ['timeNotSynced', 'low', null],
    ]);
    expect(hardeningFindings(read({ facts: { ...facts, ntp: null, php: [] } }), ctx()).unread).toEqual([
      'timeNotSynced',
    ]);
  });

  it('judges each app’s debug mode and .env from two facts, opened from its Project environment', () => {
    const appsRead = (env: Partial<EnvFacts>) => ({
      envs: new Map([
        [shop.envFile, { exists: true, mode: '640', appEnv: 'production', debug: false, ...env }],
      ]),
      git: new Map(),
      certificates: new Map(),
    });
    expect(hardeningFindings(read({ apps: appsRead({}) }), ctx()).findings).toEqual([]);
    const debug = hardeningFindings(read({ apps: appsRead({ debug: true, mode: '644' }) }), ctx());
    expect(debug.findings).toEqual([
      { id: 'appDebugInProduction', severity: 'high', subject: 'shop', fix: null, target: shop.target },
      { id: 'envReadable', severity: 'medium', subject: 'shop', fix: null, target: shop.target },
    ]);
    // Staging and an APP_ENV it didn't name count too; local and testing are meant to debug.
    for (const appEnv of ['staging', 'other', 'none'] as const)
      expect(ids(hardeningFindings(read({ apps: appsRead({ debug: true, appEnv }) }), ctx()))).toEqual([
        ['appDebugInProduction', 'high', 'shop'],
      ]);
    expect(
      hardeningFindings(read({ apps: appsRead({ debug: true, appEnv: 'local' }) }), ctx()).findings,
    ).toEqual([]);
    expect(
      hardeningFindings(read({ apps: appsRead({ debug: null, appEnv: null, mode: null }) }), ctx()).unread,
    ).toEqual(['appDebugInProduction', 'envReadable']);
  });

  it('finds a .git nginx serves, and old TLS protocols where a TLS server runs with them', () => {
    const root = '/var/www/shop/current/public';
    const site = [
      'server { listen 443 ssl; server_name shop.example.com; root /var/www/shop/current/public;',
      `  ssl_certificate ${CERT}; include /etc/letsencrypt/options-ssl-nginx.conf; }`,
      'server { listen 443 ssl; server_name old.example.com; root /var/www/old/public; }',
    ].join('\n');
    const nginx = new Map([
      [
        '/etc/nginx/nginx.conf',
        'http { ssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3; include sites-enabled/*; }',
      ],
      ['/etc/nginx/sites-enabled/shop', site],
      ['/etc/letsencrypt/options-ssl-nginx.conf', 'ssl_protocols TLSv1.2 TLSv1.3;'],
    ]);
    const result = hardeningFindings(
      read({
        facts: { ...read().facts, nginx, servers: nginxServers(site) },
        plan: { envs: [], roots: [{ root, name: 'shop.example.com', tls: true }], certificates: [] },
        apps: {
          envs: new Map(),
          git: new Map([
            [root, '200'],
            ['/var/www/old/public', null],
          ]),
          certificates: new Map(),
        },
      }),
      ctx(),
    );
    expect(result.findings).toEqual([
      { id: 'gitInWebRoot', severity: 'high', subject: 'shop.example.com', fix: null, target: shop.target },
      // Certbot's options make shop's TLS 1.2 and up; old.example.com runs with the http block's.
      { id: 'weakTlsProtocols', severity: 'low', subject: 'TLSv1 TLSv1.1', fix: null, target: null },
    ]);
    expect(result.unread).toEqual(['gitInWebRoot']);
    const modern = new Map([...nginx, ['/etc/nginx/nginx.conf', 'http { ssl_protocols TLSv1.2 TLSv1.3; }']]);
    expect(
      hardeningFindings(
        read({ facts: { ...read().facts, nginx: modern, servers: nginxServers(site) } }),
        ctx(),
      ).findings,
    ).toEqual([]);
  });

  it('keeps each finding’s history: first seen, fixed when it goes, kept 90 days; an unread check’s stay open', () => {
    const first = mergeHardening(
      null,
      [
        { id: 'noFail2ban', severity: 'low', subject: null, fix: 'fail2ban', target: null },
        { id: 'sshRootLogin', severity: 'high', subject: null, fix: 'ssh', target: null },
      ],
      [],
      T0,
    );
    expect(first.findings.map((f) => [f.id, f.status, f.firstSeenAt])).toEqual([
      ['sshRootLogin', 'open', '2026-11-14T09:00:00.000Z'],
      ['noFail2ban', 'open', '2026-11-14T09:00:00.000Z'],
    ]);
    // A day later: fail2ban is there; sshd couldn't be read.
    const second = mergeHardening(first, [], ['sshRootLogin'], T0 + DAY);
    expect(second.findings).toEqual([
      expect.objectContaining({
        id: 'sshRootLogin',
        status: 'open',
        firstSeenAt: '2026-11-14T09:00:00.000Z',
      }),
      expect.objectContaining({ id: 'noFail2ban', status: 'fixed', fixedAt: '2026-11-15T09:00:00.000Z' }),
    ]);
    expect(second.unread).toEqual(['sshRootLogin']);
    const later: MonitorHardening = mergeHardening(second, [second.findings[0]!], [], T0 + 91 * DAY);
    expect(later.findings.map((f) => [f.id, f.status])).toEqual([['sshRootLogin', 'open']]);
    expect(MonitorHardeningSchema.parse(later)).toEqual(later);
  });
});

describe('certificates', () => {
  const lines = [
    'notAfter=Feb  1 12:00:00 2027 GMT',
    "issuer=CN=R11,O=Let's Encrypt,C=US",
    'X509v3 Subject Alternative Name: ',
    '    DNS:shop.example.com, DNS:*.shop.example.com, IP Address:203.0.113.7, DNS:<b>x</b>',
  ];

  it('reads the expiry, the issuer’s name as text, and the names', () => {
    expect(parseCertificate(lines)).toEqual({
      expiresAt: '2027-02-01T12:00:00.000Z',
      issuer: 'R11',
      names: ['shop.example.com', '*.shop.example.com'],
    });
    expect(
      parseCertificate(['issuer=O=Example\\, Inc.,C=US', 'notAfter=Dec 31 23:59:59 2030 GMT']),
    ).toMatchObject({
      issuer: 'Example, Inc.',
    });
    expect(parseCertificate(['issuer=CN=R11'])).toBeNull();
  });

  it('lists each TLS server’s certificate with Certbot’s last renewal, and one it couldn’t read', () => {
    const site = [
      `server { listen 443 ssl; server_name shop.example.com www.shop.example.com; ssl_certificate ${CERT}; }`,
      'server { listen 443 ssl; server_name intranet.example.com; ssl_certificate /etc/ssl/private/intranet.pem; }',
      'server { listen 80; server_name plain.example.com; }',
    ].join('\n');
    const list = certificatesOf(
      read({
        facts: {
          ...read().facts,
          servers: nginxServers(site),
          timers: [{ timer: 'certbot', lastRunAt: '2026-11-14T03:00:00.000Z', ok: false }],
        },
        apps: { envs: new Map(), git: new Map(), certificates: new Map([[CERT, lines]]) },
      }),
      T0,
    );
    expect(list).toEqual({
      checkedAt: '2026-11-14T09:00:00.000Z',
      certificates: [
        {
          serverName: 'shop.example.com',
          checkedName: 'shop.example.com',
          expiresAt: '2027-02-01T12:00:00.000Z',
          issuer: 'R11',
          names: ['shop.example.com', '*.shop.example.com'],
          error: null,
          renewal: { timer: 'certbot', lastRunAt: '2026-11-14T03:00:00.000Z', ok: false },
        },
        {
          serverName: 'intranet.example.com',
          checkedName: 'intranet.example.com',
          expiresAt: null,
          issuer: null,
          names: [],
          error: 'unreadable',
          renewal: { timer: null, lastRunAt: null, ok: null },
        },
      ],
    });
    expect(MonitorCertificatesSchema.parse(list)).toEqual(list);
  });
});
