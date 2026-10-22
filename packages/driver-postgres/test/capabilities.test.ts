import { DriverCapabilitiesSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { postgresCapabilitiesFor } from '../src/capabilities';
import { postgresInfo } from '../src/descriptor';
import { securityCapabilitiesPostgres } from '../src/security/capabilities';

const server = (versionNumber: number | null) => ({
  version: String(versionNumber),
  versionNumber,
  flavor: null,
});

describe('postgresCapabilitiesFor', () => {
  it('matches the descriptor defaults on 14 and 18, but for what 18 can do with roles (WP 5.11)', () => {
    for (const versionNumber of [140013, 180000]) {
      const capabilities = postgresCapabilitiesFor(server(versionNumber));
      expect(DriverCapabilitiesSchema.parse(capabilities)).toEqual(capabilities);
      expect(capabilities).toEqual({
        ...postgresInfo.capabilities,
        security: securityCapabilitiesPostgres(versionNumber),
      });
    }
    expect(postgresCapabilitiesFor(server(140013)).security).toEqual(postgresInfo.capabilities.security);
  });

  it('returns a copy the caller may change', () => {
    const capabilities = postgresCapabilitiesFor(server(180000));
    capabilities.objectKinds.pop();
    expect(postgresInfo.capabilities.objectKinds).toContain('index');
  });

  it('drops procedures before Postgres 11', () => {
    expect(postgresCapabilitiesFor(server(100023)).objectKinds).not.toContain('procedure');
    expect(postgresCapabilitiesFor(server(110000)).objectKinds).toContain('procedure');
  });

  it('assumes a current server when the version is unknown', () => {
    expect(postgresCapabilitiesFor(server(null))).toEqual(postgresInfo.capabilities);
  });
});
