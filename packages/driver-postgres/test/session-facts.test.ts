import { describe, expect, it } from 'vitest';

import { serverInfoOf } from '../src/session';

// What a session knows about its server from the query it runs right after connecting (WP 1.1; WP 5.11, review of
// #227: scram_iterations, which Postgres 16 added and earlier servers answer as null).

const facts = (scramIterations: string | null) => ({
  pid: '4101',
  version: '18.0',
  version_num: '180000',
  standard_strings: 'on',
  database: 'shop',
  scram_iterations: scramIterations,
});

describe('serverInfoOf', () => {
  it('reads the version, the strings setting and scram_iterations', () => {
    expect(serverInfoOf(facts('8192'))).toEqual({
      version: 'PostgreSQL 18.0',
      versionNumber: 180000,
      flavor: null,
      standardStrings: true,
      scramIterations: 8192,
    });
  });

  it('leaves scram_iterations null before Postgres 16, or when it isn’t a number', () => {
    expect(serverInfoOf(facts(null)).scramIterations).toBeNull();
    expect(serverInfoOf(facts('lots')).scramIterations).toBeNull();
  });
});
