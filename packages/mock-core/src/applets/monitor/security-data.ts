import type {
  MonitorEolItem,
  MonitorHardeningFinding,
  MonitorHardeningId,
  MonitorInventoryFormat,
  MonitorScope,
  MonitorVulnFinding,
  MonitorVulnSeverity,
} from '@suite/contracts';

import type { MachineKey } from './machines';

// What a scan of each fake machine finds (monitor applet design §4.6–§4.8, WP 16.9 for WP 16.15). web-1 has the four
// security updates its Updates tab lists, and their findings (openssl, curl, sudo) are fixed by applying them; its
// app has a vulnerable Composer and npm package, a dev dependency and a private package; staging-1's app runs an
// older Laravel; db-1's MySQL waits for a fix that isn't in the archive yet. The shop Project's lockfile still has the
// axios web-1's release runs.

export const OS = 'Ubuntu:24.04:LTS';
export const APP = 'shop';
/** A lockfile or installed list, relative to the release or the Project. */
export interface FileDef {
  path: string;
  format: MonitorInventoryFormat;
  dev: boolean;
}

export interface VulnDef {
  key: string;
  primaryId: string;
  aliases: string[];
  summary: string;
  details: string;
  severity: MonitorVulnSeverity;
  score: number | null;
  scoreSource: MonitorVulnFinding['scoreSource'];
  scope: MonitorScope;
  ecosystem: string;
  name: string;
  version: string;
  /** A release file and whether it is a dev dependency; none for the OS. */
  file?: FileDef;
  fixedVersion: string | null;
  fixOnServer: boolean | null;
  fixRoute: MonitorVulnFinding['fixRoute'];
  references: string[];
}

export interface PackageDef {
  scope: MonitorScope;
  ecosystem: string;
  name: string;
  version: string;
  file?: FileDef;
  private?: boolean;
}

export interface CertificateDef {
  serverName: string;
  names: string[];
  expiresInDays: number;
}

export interface EolDef {
  product: MonitorEolItem['product'];
  version: string;
  release: string;
  origin: MonitorEolItem['origin'];
  /** Days from now: past ended, within 90 days ending soon. */
  eolInDays: number;
  latest: string | null;
}

/** A hardening finding; `app` ones are the app's, opened from its Project environment. */
export interface HardeningDef {
  id: MonitorHardeningId;
  severity: MonitorHardeningFinding['severity'];
  subject: string | null;
  fix: MonitorHardeningFinding['fix'];
  app?: boolean;
}

export interface MachineSecurity {
  vulns: VulnDef[];
  /** The other packages installed: none vulnerable. */
  packages: PackageDef[];
  hardening: HardeningDef[];
  certificates: CertificateDef[];
  eol: EolDef[];
}

const composer: FileDef = { path: 'vendor/composer/installed.json', format: 'composerInstalled', dev: false };
const npm: FileDef = { path: 'package-lock.json', format: 'packageLock', dev: false };
const npmDev: FileDef = { ...npm, dev: true };

/** An OS finding: its fix is one of the pending updates, or not in the server's archive yet; none without a fix. */
const osVuln = (
  def: Omit<VulnDef, 'scope' | 'ecosystem' | 'fixOnServer' | 'fixRoute'> & { pending: boolean },
): VulnDef => {
  const { pending, ...rest } = def;
  const fixed = def.fixedVersion !== null;
  return {
    ...rest,
    scope: 'os',
    ecosystem: OS,
    fixOnServer: fixed ? pending : null,
    fixRoute: !fixed ? null : pending ? 'applyUpdates' : 'notInArchive',
  };
};

export const SECURITY: Record<MachineKey, MachineSecurity> = {
  'web-1': {
    vulns: [
      osVuln({
        key: 'openssl',
        primaryId: 'CVE-2026-0101',
        aliases: ['USN-7012-1'],
        summary: 'A crafted certificate can make X.509 name checks read past a buffer',
        details: 'OpenSSL reads past the end of a buffer while checking a crafted certificate’s names.',
        severity: 'high',
        score: 7.5,
        scoreSource: 'distro',
        name: 'openssl',
        version: '3.0.13-0ubuntu3.4',
        fixedVersion: '3.0.13-0ubuntu3.5',
        references: ['https://ubuntu.com/security/CVE-2026-0101'],
        pending: true,
      }),
      osVuln({
        key: 'curl',
        primaryId: 'CVE-2026-0233',
        aliases: ['USN-7015-1'],
        summary: 'A redirect can send credentials to another host',
        details: 'curl can pass credentials on a cross-host redirect when told to follow it.',
        severity: 'medium',
        score: 5.3,
        scoreSource: 'distro',
        name: 'curl',
        version: '8.5.0-2ubuntu10.4',
        fixedVersion: '8.5.0-2ubuntu10.5',
        references: ['https://ubuntu.com/security/CVE-2026-0233'],
        pending: true,
      }),
      osVuln({
        key: 'sudo',
        primaryId: 'CVE-2026-0388',
        aliases: ['USN-7019-1'],
        summary: 'A local user can run commands as root through a chroot option',
        details: 'sudo’s chroot option lets a local user with any sudo rule run commands as root.',
        severity: 'critical',
        score: 9.3,
        scoreSource: 'cvss4',
        name: 'sudo',
        version: '1.9.15p5-3ubuntu5',
        fixedVersion: '1.9.15p5-3ubuntu5.24.04.1',
        references: ['https://ubuntu.com/security/CVE-2026-0388'],
        pending: true,
      }),
      {
        key: 'guzzle',
        primaryId: 'CVE-2026-1102',
        aliases: ['GHSA-q559-8m2m-g699'],
        summary: 'Cookies can leak to another host on a redirect',
        details: 'Guzzle forwards a Cookie header on a cross-origin redirect.',
        severity: 'medium',
        score: null,
        scoreSource: 'ghsa',
        scope: 'backend',
        ecosystem: 'Packagist',
        name: 'guzzlehttp/guzzle',
        version: '7.8.1',
        file: composer,
        fixedVersion: '7.8.2',
        fixOnServer: null,
        fixRoute: 'deploy',
        references: ['https://github.com/advisories/GHSA-q559-8m2m-g699'],
      },
      {
        key: 'axios',
        primaryId: 'CVE-2026-1170',
        aliases: ['GHSA-8hc4-vh64-cxmj'],
        summary: 'A crafted URL can make the client request an internal address',
        details: 'axios resolves a protocol-relative URL against the server’s own origin.',
        severity: 'high',
        score: 7.5,
        scoreSource: 'cvss3',
        scope: 'frontend',
        ecosystem: 'npm',
        name: 'axios',
        version: '1.7.2',
        file: npm,
        fixedVersion: '1.7.4',
        fixOnServer: null,
        fixRoute: null,
        references: ['https://github.com/advisories/GHSA-8hc4-vh64-cxmj'],
      },
      {
        key: 'vite',
        primaryId: 'CVE-2026-1301',
        aliases: ['GHSA-9cwx-2883-4wfx'],
        summary: 'The dev server can serve files outside the project',
        details: 'Vite’s dev server serves a file outside its root through a crafted path.',
        severity: 'medium',
        score: 5.9,
        scoreSource: 'cvss3',
        scope: 'frontend',
        ecosystem: 'npm',
        name: 'vite',
        version: '5.0.10',
        file: npmDev,
        fixedVersion: '5.0.13',
        fixOnServer: null,
        fixRoute: null,
        references: ['https://github.com/advisories/GHSA-9cwx-2883-4wfx'],
      },
    ],
    packages: [
      { scope: 'os', ecosystem: OS, name: 'nginx', version: '1.24.0-2ubuntu7.1' },
      { scope: 'os', ecosystem: OS, name: 'php8.3', version: '8.3.6-0ubuntu0.24.04.2' },
      {
        scope: 'backend',
        ecosystem: 'Packagist',
        name: 'laravel/framework',
        version: '11.31.0',
        file: composer,
      },
      {
        scope: 'backend',
        ecosystem: 'Packagist',
        name: 'acme/billing',
        version: '2.4.0',
        file: composer,
        private: true,
      },
      { scope: 'frontend', ecosystem: 'npm', name: 'vue', version: '3.5.12', file: npm },
    ],
    hardening: [
      { id: 'publicPort', severity: 'high', subject: '0.0.0.0:3306/tcp', fix: 'firewall' },
      { id: 'noFail2ban', severity: 'low', subject: null, fix: 'fail2ban' },
      { id: 'phpDisplayErrors', severity: 'medium', subject: '8.3', fix: null },
    ],
    certificates: [
      {
        serverName: 'shop.example.com',
        names: ['shop.example.com', 'www.shop.example.com'],
        expiresInDays: 10,
      },
    ],
    eol: [
      {
        product: 'ubuntu',
        version: '24.04',
        release: '24.04',
        origin: 'distro',
        eolInDays: 900,
        latest: null,
      },
      { product: 'php', version: '8.3.6', release: '8.3', origin: 'distro', eolInDays: 900, latest: null },
      {
        product: 'nginx',
        version: '1.24.0',
        release: '1.24',
        origin: 'distro',
        eolInDays: 900,
        latest: null,
      },
      { product: 'mysql', version: '8.0.40', release: '8.0', origin: 'distro', eolInDays: 900, latest: null },
      {
        product: 'laravel',
        version: '11.31.0',
        release: '11',
        origin: 'upstream',
        eolInDays: -200,
        latest: '11.44.2',
      },
    ],
  },
  'staging-1': {
    vulns: [
      {
        key: 'laravel',
        primaryId: 'CVE-2026-1415',
        aliases: ['GHSA-gv7v-rgg6-548h'],
        summary: 'A crafted query string can change the environment the app boots in',
        details: 'Laravel reads an environment from the query string when register_argc_argv is on.',
        severity: 'high',
        score: 7.3,
        scoreSource: 'cvss3',
        scope: 'backend',
        ecosystem: 'Packagist',
        name: 'laravel/framework',
        version: '10.48.4',
        file: composer,
        fixedVersion: '10.48.23',
        fixOnServer: null,
        fixRoute: 'deploy',
        references: ['https://github.com/advisories/GHSA-gv7v-rgg6-548h'],
      },
      osVuln({
        key: 'libxml2',
        primaryId: 'CVE-2026-0520',
        aliases: [],
        summary: 'A crafted document can exhaust memory while parsing',
        details: 'libxml2 can allocate without bound on a crafted document.',
        severity: 'unknown',
        score: null,
        scoreSource: null,
        name: 'libxml2',
        version: '2.9.14+dfsg-1.3ubuntu3',
        fixedVersion: null,
        references: [],
        pending: false,
      }),
    ],
    packages: [{ scope: 'os', ecosystem: OS, name: 'nginx', version: '1.24.0-2ubuntu7.1' }],
    hardening: [
      { id: 'appDebugInProduction', severity: 'high', subject: APP, fix: null, app: true },
      { id: 'envReadable', severity: 'medium', subject: APP, fix: null, app: true },
    ],
    certificates: [
      { serverName: 'staging.shop.example.com', names: ['staging.shop.example.com'], expiresInDays: 2 },
    ],
    eol: [
      {
        product: 'ubuntu',
        version: '24.04',
        release: '24.04',
        origin: 'distro',
        eolInDays: 900,
        latest: null,
      },
      { product: 'php', version: '8.1.31', release: '8.1', origin: 'ppa', eolInDays: -320, latest: '8.1.33' },
      {
        product: 'laravel',
        version: '10.48.4',
        release: '10',
        origin: 'upstream',
        eolInDays: -270,
        latest: '10.48.29',
      },
    ],
  },
  'db-1': {
    vulns: [
      osVuln({
        key: 'mysql',
        primaryId: 'CVE-2026-0611',
        aliases: ['USN-7030-1'],
        summary: 'An authenticated user can crash the server with a crafted query',
        details: 'MySQL Server’s optimizer can be made to crash by an authenticated user.',
        severity: 'medium',
        score: 4.9,
        scoreSource: 'distro',
        name: 'mysql-8.0',
        version: '8.0.40-0ubuntu0.24.04.1',
        fixedVersion: '8.0.41-0ubuntu0.24.04.1',
        references: ['https://ubuntu.com/security/CVE-2026-0611'],
        pending: false,
      }),
    ],
    packages: [{ scope: 'os', ecosystem: OS, name: 'openssh-server', version: '1:9.6p1-3ubuntu13.5' }],
    hardening: [{ id: 'timeNotSynced', severity: 'low', subject: null, fix: 'time' }],
    certificates: [],
    eol: [
      {
        product: 'ubuntu',
        version: '24.04',
        release: '24.04',
        origin: 'distro',
        eolInDays: 900,
        latest: null,
      },
      { product: 'mysql', version: '8.0.40', release: '8.0', origin: 'distro', eolInDays: 60, latest: null },
    ],
  },
  generic: { vulns: [], packages: [], hardening: [], certificates: [], eol: [] },
};

/** The checks that need root: a login without it (and without the read helper) can't run them (§4.2). */
export const ROOT_CHECKS: readonly MonitorHardeningId[] = ['sshPasswordLogin', 'sshRootLogin', 'firewallOff'];

/** The shop Project's lockfiles: the axios web-1's release still runs, and the rest of what it pins. */
export const SHOP_PROJECT: { vulns: VulnDef[]; packages: PackageDef[]; eol: EolDef[] } = {
  vulns: SECURITY['web-1'].vulns
    .filter((def) => def.key === 'axios')
    .map((def): VulnDef => ({ ...def, scope: 'project' })),
  packages: [
    { scope: 'project', ecosystem: 'npm', name: 'vue', version: '3.5.12', file: npm },
    { scope: 'project', ecosystem: 'npm', name: 'vite', version: '5.4.10', file: npmDev },
    {
      scope: 'project',
      ecosystem: 'Packagist',
      name: 'laravel/framework',
      version: '11.31.0',
      file: { path: 'composer.lock', format: 'composerLock', dev: false },
    },
  ],
  eol: [
    {
      product: 'php',
      version: '8.3.12',
      release: '8.3',
      origin: 'upstream',
      eolInDays: 900,
      latest: '8.3.27',
    },
    {
      product: 'nodejs',
      version: '22.11.0',
      release: '22',
      origin: 'upstream',
      eolInDays: 800,
      latest: '22.21.1',
    },
  ],
};
