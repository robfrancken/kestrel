import { DriverInfoSchema } from '@freetable/contracts';
import type { DriverDescriptor } from '@freetable/driver-api';
import { describe, expect, it } from 'vitest';

import { mariadbDescriptor, mysqlDescriptor } from '../src';

// WP 0.2: the descriptor's info is real and complete; everything else waits for the driver WP.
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

  it('rejects everything else with UNSUPPORTED until the driver lands', async () => {
    const codeOf = (fn: () => unknown): string | undefined => {
      try {
        fn();
      } catch (error) {
        return (error as { code?: string }).code;
      }
      return undefined;
    };
    expect(codeOf(() => descriptor.parseUrl('x://y'))).toBe('UNSUPPORTED');
    expect(codeOf(() => descriptor.createDialect(null))).toBe('UNSUPPORTED');
    expect(codeOf(() => descriptor.capabilitiesFor({ version: '1', versionNumber: 1, flavor: null }))).toBe(
      'UNSUPPORTED',
    );
    await expect(descriptor.connect({} as never, new AbortController().signal)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    await expect(
      descriptor.cancel({} as never, () => Promise.reject(new Error('unused'))),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});
