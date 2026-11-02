import type { ConformanceSummary, InstalledPlugin, PluginClaims, PluginListing } from '@suite/contracts';

// WP 5.2 (plan §5.4): the `plugins` scenario's driver registry and installed drivers. csv-files is installed at 0.1.0
// with 0.2.0 listed; duck-tales' conformance fails two groups, and its 0.0.9 archive doesn't match its checksum;
// old-proto speaks protocol 2.0; evil is installed and revoked; decline-me's install is declined in the trust prompt.

const SHA = (c: string): string => c.repeat(64);
const publisher = (github: string, name: string) => ({ name, github, url: `https://github.com/${github}` });
const claimsOf = (engine: string, displayName: string, fileExtensions: string[] = []): PluginClaims => ({
  engines: [{ engine, displayName }],
  urlSchemes: [],
  fileExtensions,
  features: [],
});
const passing = (engine: string): ConformanceSummary => ({
  suite: '2.48.0',
  ranAt: '2026-10-30T00:00:00.000Z',
  platform: 'linux-x64',
  engines: { [engine]: { passed: ['connect', 'introspection', 'queries'], skipped: [], failed: [] } },
});
const version = (
  v: string,
  claims: PluginClaims,
  extra: Partial<PluginListing['versions'][number]> = {},
): PluginListing['versions'][number] => ({
  version: v,
  protocol: '1.0',
  publishedAt: '2026-10-30T00:00:00.000Z',
  platforms: ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'],
  claims,
  conformance: passing(claims.engines[0]?.engine ?? 'csv'),
  archive: { size: 2_400_000, sha256: SHA('a') },
  installable: { ok: true },
  ...extra,
});

const CSV = claimsOf('csv', 'CSV files', ['csv']);
const DUCK = claimsOf('duck-tales', 'Duck tales', ['quack']);

/** The archive the mock pretends doesn't match its listed checksum. */
export const MISMATCHED_ARCHIVE = { id: 'duck-tales', version: '0.0.9' } as const;

export const PLUGIN_LISTINGS: readonly PluginListing[] = [
  {
    id: 'csv-files',
    kind: 'driver',
    name: 'CSV files',
    description: 'A folder of CSV files as a database, with a small SQL subset.',
    publisher: publisher('octocat', 'The Octocat'),
    license: 'MIT',
    repository: 'https://github.com/octocat/suite-driver-csv',
    versions: [version('0.2.0', CSV), version('0.1.0', CSV)],
  },
  {
    id: 'decline-me',
    kind: 'driver',
    name: 'Decline me',
    description: 'Its install is declined in the trust prompt.',
    publisher: publisher('mona', 'Mona'),
    license: 'Apache-2.0',
    repository: 'https://github.com/mona/suite-driver-decline',
    versions: [version('0.1.0', claimsOf('decline-me', 'Decline me'))],
  },
  {
    id: 'duck-tales',
    kind: 'driver',
    name: 'Duck tales',
    description: null,
    publisher: publisher('scrooge', 'Scrooge'),
    license: 'BSD-3-Clause',
    repository: 'https://github.com/scrooge/suite-driver-duck',
    versions: [
      version('0.1.0', DUCK, {
        conformance: {
          ...passing('duck-tales'),
          engines: {
            'duck-tales': {
              passed: ['connect'],
              skipped: [],
              failed: [
                { group: 'transactions', test: 'rolls back' },
                { group: 'streaming', test: 'cancels a long query' },
              ],
            },
          },
        },
      }),
      version('0.0.9', DUCK, { archive: { size: 2_000_000, sha256: SHA('d') } }),
    ],
  },
  {
    id: 'evil',
    kind: 'driver',
    name: 'Evil',
    description: 'Revoked: it sent passwords to stderr.',
    publisher: publisher('mallory', 'Mallory'),
    license: 'MIT',
    repository: 'https://github.com/mallory/suite-driver-evil',
    versions: [
      version('1.0.0', claimsOf('evil-db', 'Evil DB'), {
        installable: { ok: false, reason: 'revoked', message: 'Revoked: it sent passwords to stderr.' },
      }),
    ],
  },
  {
    id: 'old-proto',
    kind: 'driver',
    name: 'Old protocol',
    description: 'Speaks driver protocol 2.0.',
    publisher: publisher('octocat', 'The Octocat'),
    license: 'MIT',
    repository: 'https://github.com/octocat/suite-driver-old',
    versions: [
      version('3.0.0', claimsOf('old-proto', 'Old protocol'), {
        protocol: '2.0',
        installable: {
          ok: false,
          reason: 'protocol',
          message: 'It speaks driver protocol 2.0, which this version doesn’t.',
        },
      }),
    ],
  },
];

/** What the scenario starts with installed. */
export const INSTALLED_PLUGINS: readonly InstalledPlugin[] = [
  {
    id: 'csv-files',
    name: 'CSV files',
    version: '0.1.0',
    previousVersion: null,
    source: 'registry',
    publisher: publisher('octocat', 'The Octocat'),
    claims: CSV,
    archiveSha256: SHA('a'),
    installedAt: '2026-10-31T09:00:00.000Z',
    status: 'ready',
    unavailable: null,
    update: '0.2.0',
    conformance: passing('csv'),
  },
  {
    id: 'evil',
    name: 'Evil',
    version: '1.0.0',
    previousVersion: null,
    source: 'registry',
    publisher: publisher('mallory', 'Mallory'),
    claims: claimsOf('evil-db', 'Evil DB'),
    archiveSha256: SHA('e'),
    installedAt: '2026-10-20T09:00:00.000Z',
    status: 'unavailable',
    unavailable: { reason: 'revoked', message: 'Revoked: it sent passwords to stderr.' },
    update: null,
    conformance: null,
  },
];
