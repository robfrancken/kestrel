import { describe, expect, it } from 'vitest';

import {
  ConfirmPluginParamsSchema,
  DRIVER_UNAVAILABLE_REASONS,
  InstalledPluginSchema,
  PLUGIN_REASONS,
  PluginListingSchema,
  PluginProgressSchema,
  REGISTRY_PROBLEMS,
  type PluginClaims,
  type PluginListing,
} from '../index';

// WP 5.2 (2.48.0, 02 §5.ay): the registry's listings, an install's progress and main's trust prompt, each bounded.

const claims: PluginClaims = {
  engines: [{ engine: 'csv', displayName: 'CSV files' }],
  urlSchemes: [],
  fileExtensions: ['csv'],
  features: [],
};
const listing: PluginListing = {
  id: 'csv-files',
  kind: 'driver',
  name: 'CSV files',
  description: 'A folder of CSV files as a database.',
  publisher: { name: 'The Octocat', github: 'octocat', url: 'https://github.com/octocat' },
  license: 'MIT',
  repository: 'https://github.com/octocat/suite-driver-csv',
  versions: [
    {
      version: '0.2.0',
      protocol: '1.0',
      publishedAt: '2026-10-30T00:00:00Z',
      platforms: ['darwin-arm64', 'linux-x64'],
      claims,
      conformance: {
        suite: '2.48.0',
        ranAt: '2026-10-30T00:00:00Z',
        platform: 'linux-x64',
        engines: {
          csv: {
            passed: ['connect'],
            skipped: [{ group: 'transactions', reason: 'No transactions' }],
            failed: [],
          },
        },
      },
      archive: { size: 1234567, sha256: 'a'.repeat(64) },
      installable: { ok: true },
    },
  ],
};

describe('PluginListingSchema', () => {
  it('takes a listing', () => {
    expect(PluginListingSchema.parse(listing)).toEqual(listing);
  });

  it('refuses 51 versions, a 201-character group, another host, and a reserved engine', () => {
    const [version] = listing.versions;
    if (!version) throw new Error('no version');
    const many = Array.from({ length: 51 }, (_, i) => ({ ...version, version: `0.${i}.0` }));
    expect(PluginListingSchema.safeParse({ ...listing, versions: many }).success).toBe(false);
    const longGroup = {
      ...version,
      conformance: {
        ...version.conformance,
        engines: { csv: { passed: ['x'.repeat(201)], skipped: [], failed: [] } },
      },
    };
    expect(PluginListingSchema.safeParse({ ...listing, versions: [longGroup] }).success).toBe(false);
    for (const repository of [
      'https://gitlab.com/octocat/suite-driver-csv',
      'https://github.com.evil.test/octocat/x',
      'http://github.com/octocat/x',
    ])
      expect(PluginListingSchema.safeParse({ ...listing, repository }).success, repository).toBe(false);
    for (const name of ['.', '..'])
      expect(
        PluginListingSchema.safeParse({ ...listing, repository: `https://github.com/octocat/${name}` })
          .success,
        name,
      ).toBe(false);
    const longProtocol = { ...version, protocol: `1.${'0'.repeat(15)}` };
    expect(PluginListingSchema.safeParse({ ...listing, versions: [longProtocol] }).success).toBe(false);
    const postgres = {
      ...version,
      claims: { ...claims, engines: [{ engine: 'postgres', displayName: 'Postgres' }] },
    };
    expect(PluginListingSchema.safeParse({ ...listing, versions: [postgres] }).success).toBe(false);
  });

  it("refuses a publisher whose url isn't its GitHub profile", () => {
    const publisher = { ...listing.publisher, url: 'https://evil.test/octocat' };
    expect(PluginListingSchema.safeParse({ ...listing, publisher }).success).toBe(false);
  });
});

describe('PluginProgressSchema', () => {
  const progress = {
    installId: 'i1',
    id: 'csv-files',
    version: '0.2.0',
    step: 'download',
    state: 'running',
    received: 10,
    total: 100,
    problem: null,
    detail: null,
  };

  it("refuses a step 'run' and a negative received", () => {
    expect(PluginProgressSchema.parse(progress)).toEqual(progress);
    expect(PluginProgressSchema.safeParse({ ...progress, step: 'run' }).success).toBe(false);
    expect(PluginProgressSchema.safeParse({ ...progress, received: -1 }).success).toBe(false);
  });
});

describe('main.confirmPlugin', () => {
  const file = {
    windowId: null,
    plugin: {
      id: 'csv-files',
      name: 'CSV files',
      version: '0.2.0',
      update: false,
      source: 'file',
      publisher: null,
      repository: null,
      license: null,
      claims,
      conformance: null,
      archiveSha256: 'b'.repeat(64),
      previous: null,
    },
  };

  it('takes a file install from an unknown publisher, and refuses 9 engines', () => {
    expect(ConfirmPluginParamsSchema.safeParse(file).success).toBe(true);
    const engines = Array.from({ length: 9 }, (_, i) => ({ engine: `engine-${i}`, displayName: `E${i}` }));
    expect(
      ConfirmPluginParamsSchema.safeParse({
        ...file,
        plugin: { ...file.plugin, claims: { ...claims, engines } },
      }).success,
    ).toBe(false);
  });
});

describe('the reasons', () => {
  it('names untrusted and revoked drivers, a retired key, and the install and rollback refusals', () => {
    expect(DRIVER_UNAVAILABLE_REASONS).toEqual(expect.arrayContaining(['untrusted', 'revoked']));
    expect(REGISTRY_PROBLEMS).toEqual(expect.arrayContaining(['keyRetired', 'keyRevoked', 'unknownKey']));
    expect(PLUGIN_REASONS).toEqual(['notChosen', 'notNewer', 'noPrevious']);
  });
});

describe('InstalledPluginSchema (review of #498)', () => {
  it('bounds the unavailable message', () => {
    const installed = {
      id: 'evil',
      name: 'Evil',
      version: '1.0.0',
      previousVersion: null,
      source: 'registry',
      publisher: null,
      claims,
      archiveSha256: 'e'.repeat(64),
      installedAt: '2026-10-20T09:00:00.000Z',
      status: 'unavailable',
      unavailable: { reason: 'revoked', message: 'Revoked.' },
      update: null,
      conformance: null,
    };
    expect(InstalledPluginSchema.safeParse(installed).success).toBe(true);
    expect(
      InstalledPluginSchema.safeParse({
        ...installed,
        unavailable: { reason: 'revoked', message: 'x'.repeat(201) },
      }).success,
    ).toBe(false);
  });
});
