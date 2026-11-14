import { describe, expect, it } from 'vitest';

import { EGRESS_FEED_IDS, EgressSourceSchema } from '#contracts/egress';
import { ServerAuditSchema, ServerProbeSchema, isCidr } from '#contracts/index';
import {
  MONITOR_FEED_HOSTS,
  MONITOR_HARDENING_IDS,
  MONITOR_METHODS,
  MonitorCertificatesSchema,
  MonitorEcosystemSchema,
  MonitorHardeningSchema,
  MonitorLocationSchema,
  MonitorPackageSchema,
  MonitorProjectSectionSchema,
  MonitorScanSchema,
  MonitorVulnDetailSchema,
  MonitorVulnFindingSchema,
  type MonitorScan,
  type MonitorVulnFinding,
} from '../index';

// Monitor applet design §4.6–§4.8, §4.13 and §4.15 (WP 16.9, 2.59.0): Phase 2's contract. What can leave the computer
// is only a public package's ecosystem, name and version, so the shapes that carry them refuse anything else (a host,
// a path); OSV's text is bounded and its links are https only; the project file's `monitor` key is data, with no
// secret-looking key; a target is a server or a Project, never both.

const finding: MonitorVulnFinding = {
  findingId: 'f1',
  primaryId: 'CVE-2026-1234',
  aliases: ['GHSA-abcd-efgh-ijkl', 'USN-7012-1'],
  summary: 'Heap overflow in X.509 parsing',
  severity: 'high',
  score: 9.8,
  scoreSource: 'distro',
  package: { ecosystem: 'Ubuntu:24.04:LTS', name: 'openssl', version: '3.0.13-0ubuntu3.4' },
  scope: 'os',
  location: { kind: 'os' },
  fixedVersion: '3.0.13-0ubuntu3.5',
  fixOnServer: true,
  fixRoute: 'applyUpdates',
  references: ['https://ubuntu.com/security/CVE-2026-1234'],
  status: 'open',
  ignore: null,
  firstSeenAt: '2026-11-14T10:00:00.000Z',
  fixedAt: null,
};

const scan: MonitorScan = {
  scanId: 'scan_1',
  target: { serverId: 's1' },
  trigger: 'manual',
  state: 'done',
  step: null,
  startedAt: '2026-11-14T10:00:00.000Z',
  finishedAt: '2026-11-14T10:01:00.000Z',
  files: [
    {
      scope: 'backend',
      format: 'composerInstalled',
      location: { kind: 'release', app: 'shop', file: 'vendor/composer/installed.json', dev: false },
      state: 'ok',
      packages: 112,
    },
  ],
  packages: 812,
  private: 2,
  counts: { critical: 0, high: 1, medium: 3, low: 0, unknown: 1 },
  newFindings: 1,
  fixedFindings: 0,
  error: null,
};

describe('what may leave the computer (MON-20)', () => {
  it('names only OSV’s ecosystems, never a host or a path', () => {
    for (const ecosystem of [
      'Debian:12',
      'Ubuntu:24.04:LTS',
      'Ubuntu:Pro:22.04:LTS',
      'Rocky Linux:9',
      'Packagist',
      'npm',
      'crates.io',
    ])
      expect(MonitorEcosystemSchema.safeParse(ecosystem).success, ecosystem).toBe(true);
    for (const ecosystem of ['web-1.example.com', '/var/www/shop', 'Ubuntu', 'npm ', 'Maven', ''])
      expect(MonitorEcosystemSchema.safeParse(ecosystem).success, ecosystem).toBe(false);
    expect(MonitorPackageSchema.safeParse({ ecosystem: 'npm', name: 'a\nb', version: '1.0.0' }).success).toBe(
      false,
    );
  });

  it('allows the feed source kind for the three feed ids only, each with its fixed host', () => {
    for (const id of EGRESS_FEED_IDS)
      expect(EgressSourceSchema.safeParse({ kind: 'feed', id }).success).toBe(true);
    expect(EgressSourceSchema.safeParse({ kind: 'feed', id: 'api.osv.dev' }).success).toBe(false);
    expect(MONITOR_FEED_HOSTS).toEqual({
      osv: 'api.osv.dev',
      osvDumps: 'osv-vulnerabilities.storage.googleapis.com',
      endOfLife: 'endoflife.date',
    });
  });

  it('keeps a lockfile’s place inside its release or Project', () => {
    const at = (file: string) =>
      MonitorLocationSchema.safeParse({ kind: 'release', app: 'shop', file, dev: false });
    expect(at('package-lock.json').success).toBe(true);
    for (const file of [
      '/etc/passwd',
      '../../etc/passwd',
      'vendor/../../x',
      'vendor\\..\\..\\x',
      '\\\\host\\share',
      'C:\\Windows',
      'a\u0000b',
    ])
      expect(at(file).success, file).toBe(false);
  });
});

describe('OSV’s data (§4.6, §4.15)', () => {
  it('parses a finding, with links https only and its text bounded', () => {
    expect(MonitorVulnFindingSchema.parse(finding)).toEqual(finding);
    const bad = (patch: Partial<MonitorVulnFinding>) =>
      MonitorVulnFindingSchema.safeParse({ ...finding, ...patch }).success;
    expect(bad({ references: ['http://example.com/advisory'] })).toBe(false);
    expect(bad({ references: ['javascript:alert(1)'] })).toBe(false);
    expect(bad({ references: Array.from({ length: 6 }, () => 'https://example.com') })).toBe(false);
    expect(bad({ summary: 'x'.repeat(301) })).toBe(false);
    expect(bad({ aliases: Array.from({ length: 21 }, (_, i) => `CVE-2026-${i}`) })).toBe(false);
    expect(bad({ primaryId: '<img src=x>' })).toBe(false);
    expect(bad({ score: 11 })).toBe(false);
    const detail = { ...finding, details: 'x'.repeat(40 * 1024), publishedAt: null, modifiedAt: null };
    expect(MonitorVulnDetailSchema.safeParse(detail).success).toBe(false);
  });

  it('refuses a findings list asked for both a server and a Project', () => {
    const list = MONITOR_METHODS['monitor.vulns.list'].params;
    expect(list.safeParse({ serverId: 's1' }).success).toBe(true);
    expect(list.safeParse({}).success).toBe(true);
    expect(list.safeParse({ serverId: 's1', projectId: 'p1' }).success).toBe(false);
    const run = MONITOR_METHODS['monitor.scans.run'].params;
    expect(run.safeParse({ serverId: 's1' }).success).toBe(true);
    expect(run.safeParse({ projectId: 'p1' }).success).toBe(true);
    expect(run.safeParse({ serverId: 's1', projectId: 'p1' }).success).toBe(false);
    expect(run.safeParse({}).success).toBe(false);
    const ignore = MONITOR_METHODS['monitor.vulns.ignore'].params;
    expect(ignore.safeParse({ findingId: 'f1', reason: 'Not reachable', team: true }).success).toBe(true);
    expect(ignore.safeParse({ findingId: 'f1', reason: '', team: false }).success).toBe(false);
    expect(ignore.safeParse({ findingId: 'f1', reason: 'a\u001bb', team: false }).success).toBe(false);
  });

  it('parses a scan, with its files bounded', () => {
    expect(MonitorScanSchema.parse(scan)).toEqual(scan);
    expect(
      MonitorScanSchema.safeParse({ ...scan, files: Array.from({ length: 101 }, () => scan.files[0]) })
        .success,
    ).toBe(false);
  });
});

describe('hardening and certificates (§4.8)', () => {
  it('has the design’s thirteen checks, each finding with a module fix or none', () => {
    expect(MONITOR_HARDENING_IDS).toHaveLength(13);
    const hardening = {
      checkedAt: '2026-11-14T10:00:00.000Z',
      findings: [
        {
          id: 'publicPort',
          severity: 'high',
          subject: '0.0.0.0:3306/tcp',
          fix: 'firewall',
          target: null,
          status: 'open',
          firstSeenAt: '2026-11-14T10:00:00.000Z',
          fixedAt: null,
        },
      ],
      unread: ['sshPasswordLogin'],
    };
    expect(MonitorHardeningSchema.safeParse(hardening).success).toBe(true);
    const finding0 = hardening.findings[0]!;
    expect(
      MonitorHardeningSchema.safeParse({ ...hardening, findings: [{ ...finding0, fix: 'rm -rf /' }] })
        .success,
    ).toBe(false);
    expect(
      MonitorHardeningSchema.safeParse({
        ...hardening,
        findings: [{ ...finding0, subject: 'x'.repeat(201) }],
      }).success,
    ).toBe(false);
  });

  it('bounds a certificate’s names', () => {
    const certificate = {
      serverName: 'shop.example.com',
      checkedName: 'shop.example.com',
      expiresAt: '2026-11-24T00:00:00.000Z',
      issuer: 'R11',
      names: ['shop.example.com', 'www.shop.example.com'],
      error: null,
      renewal: { timer: 'certbot', lastRunAt: '2026-11-14T03:00:00.000Z', ok: true },
    };
    expect(
      MonitorCertificatesSchema.safeParse({ checkedAt: null, certificates: [certificate] }).success,
    ).toBe(true);
    const many = { ...certificate, names: Array.from({ length: 21 }, (_, i) => `n${i}.example.com`) };
    expect(MonitorCertificatesSchema.safeParse({ checkedAt: null, certificates: [many] }).success).toBe(
      false,
    );
  });
});

describe('the project file’s monitor key (MON-24)', () => {
  it('takes the team’s ignores, private packages and expected ports, bounded', () => {
    const section = {
      ignore: [
        {
          id: 'CVE-2026-1234',
          package: 'openssl',
          reason: 'Not reachable from the app',
          until: '2027-01-31',
        },
      ],
      privatePackages: ['acme/*', '@acme/*'],
      expectedPorts: [8080],
      later: { kept: true },
    };
    expect(MonitorProjectSectionSchema.parse(section)).toEqual(section);
    expect(MonitorProjectSectionSchema.safeParse({ expectedPorts: [70_000] }).success).toBe(false);
    expect(MonitorProjectSectionSchema.safeParse({ privatePackages: ['acme/* ; rm'] }).success).toBe(false);
    expect(
      MonitorProjectSectionSchema.safeParse({ ignore: Array.from({ length: 201 }, () => section.ignore[0]) })
        .success,
    ).toBe(false);
  });

  it('refuses a secret-looking key anywhere in it', () => {
    expect(MonitorProjectSectionSchema.safeParse({ apiToken: 'x' }).success).toBe(false);
    expect(
      MonitorProjectSectionSchema.safeParse({ ignore: [{ id: 'CVE-1', reason: 'r', password: 'x' }] })
        .success,
    ).toBe(false);
  });
});

describe('the shared moves', () => {
  it('keeps the probe, audit and ufw types under their names', () => {
    expect(ServerProbeSchema).toBeDefined();
    expect(ServerAuditSchema).toBeDefined();
    expect(isCidr('203.0.113.0/24')).toBe(true);
  });
});
