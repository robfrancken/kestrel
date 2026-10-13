import { describe, expect, it } from 'vitest';

import { isExpiredTestDatabase, parseTestDatabaseName, testDatabaseName } from '../src/names.js';

const now = new Date(Date.UTC(2026, 8, 30, 15, 42, 17));
const fixed = () => 'k3x9';

describe('testDatabaseName', () => {
  it('encodes the UTC creation minute, a random suffix and the suite', () => {
    expect(testDatabaseName('conformance', { now, random: fixed })).toBe('suite_2609301542k3x9_conformance');
  });

  it('turns any suite text into a safe identifier', () => {
    expect(testDatabaseName('Driver Postgres: TLS!', { now, random: fixed })).toBe(
      'suite_2609301542k3x9_driver_postgres_tls',
    );
  });

  it('never exceeds 63 characters', () => {
    expect(testDatabaseName('x'.repeat(200), { now, random: fixed })).toHaveLength(63);
  });

  it('rejects a suite with no usable characters', () => {
    expect(() => testDatabaseName('!!!', { now, random: fixed })).toThrow(/invalid test suite name/);
  });

  it('produces names that parse back to their creation minute', () => {
    const parsed = parseTestDatabaseName(testDatabaseName('roundtrip', { now }));
    expect(parsed?.createdAt.toISOString()).toBe('2026-09-30T15:42:00.000Z');
  });
});

describe('parseTestDatabaseName', () => {
  it.each([
    'suite_customers',
    'suite_2613301542k3x9_bad_month',
    'suite_2609301542K3X9_upper',
    'suite_2609301542k3x9',
    'suite',
    '',
  ])('returns null for %j', (name) => {
    expect(parseTestDatabaseName(name)).toBeNull();
  });
});

describe('isExpiredTestDatabase (the janitor only drops these)', () => {
  it('expires test databases older than 24 hours', () => {
    expect(isExpiredTestDatabase('suite_2609291500abcd_suite', now)).toBe(true);
  });

  it('keeps test databases younger than 24 hours', () => {
    expect(isExpiredTestDatabase('suite_2609291600abcd_suite', now)).toBe(false);
  });

  it('keeps databases stamped in the future', () => {
    expect(isExpiredTestDatabase('suite_2701011200abcd_suite', now)).toBe(false);
  });

  it.each(['suite_customers', 'suite_orders_2020', 'postgres', 'mysql', 'suite_2609291500abcd'])(
    'never expires %j',
    (name) => {
      expect(isExpiredTestDatabase(name, now)).toBe(false);
    },
  );
});
