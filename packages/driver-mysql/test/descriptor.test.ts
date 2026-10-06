import { DriverInfoSchema } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { mariadbDescriptor, mysqlDescriptor } from '../src';

// The descriptors' info is real and complete; parseUrl, capabilitiesFor, connect and the dialect have their own tests.
const cases: [
  DriverDescriptor,
  { engine: string; defaultPort: number | null; urlSchemes: string[]; fileExtensions: string[] },
][] = [
  [mysqlDescriptor, { engine: 'mysql', defaultPort: 3306, urlSchemes: ['mysql'], fileExtensions: [] }],
  [mariadbDescriptor, { engine: 'mariadb', defaultPort: 3306, urlSchemes: ['mariadb'], fileExtensions: [] }],
];

describe.each(cases)('$0.info.engine descriptor', (descriptor, expected) => {
  it('has complete, valid info', () => {
    expect(DriverInfoSchema.parse(descriptor.info)).toEqual(descriptor.info);
    expect(descriptor.info).toMatchObject(expected);
    const keys = descriptor.info.fields.map((field) => field.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
