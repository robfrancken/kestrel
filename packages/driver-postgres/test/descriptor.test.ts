import { DriverInfoSchema } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { postgresDescriptor } from '../src';
import { securityCapabilitiesPostgres } from '../src/security/capabilities';

// The descriptor's info is real and complete, and its pure functions are wired in.
const cases: [
  DriverDescriptor,
  { engine: string; defaultPort: number | null; urlSchemes: string[]; fileExtensions: string[] },
][] = [
  [
    postgresDescriptor,
    { engine: 'postgres', defaultPort: 5432, urlSchemes: ['postgres', 'postgresql'], fileExtensions: [] },
  ],
];

describe.each(cases)('$0.info.engine descriptor', (descriptor, expected) => {
  it('has complete, valid info', () => {
    expect(DriverInfoSchema.parse(descriptor.info)).toEqual(descriptor.info);
    expect(descriptor.info).toMatchObject(expected);
    const keys = descriptor.info.fields.map((field) => field.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('parses URLs and reports capabilities', () => {
    expect(descriptor.parseUrl('postgres://h/db').draft).toMatchObject({ engine: 'postgres', host: 'h' });
    // The defaults describe the oldest supported server; 18 adds MAINTAIN and the INHERIT and SET options (WP 5.11).
    expect(descriptor.capabilitiesFor({ version: '18.0', versionNumber: 180000, flavor: null })).toEqual({
      ...descriptor.info.capabilities,
      security: securityCapabilitiesPostgres(180000),
    });
  });
});
