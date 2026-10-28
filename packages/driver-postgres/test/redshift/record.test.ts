import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { FIXTURES } from './fake-catalog';
import { errorLine, fixtureProblems, folderProblems, keptRows, recorderTarget, scrubbed } from './record';

// The Redshift fixture recorder's guards (WP 5.6 plan §2.7, approval change 10), and the guard over every committed
// fixture: no credentials, account ids, ARNs, endpoints or IAM user names ever reach the repository. The recorder
// itself runs only by hand, against the maintainer's cluster (PR 7).

describe('recorderTarget', () => {
  it('refuses a URL with a password in it: the password comes only from SUITE_REDSHIFT_PASSWORD', () => {
    expect(() =>
      recorderTarget(
        'redshift://admin:s3cret@w.123456789012.us-east-1.redshift-serverless.amazonaws.com/dev',
      ),
    ).toThrow(/SUITE_REDSHIFT_PASSWORD/);
    let message = '';
    try {
      recorderTarget('redshift://admin:s3cret@h/dev');
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain('s3cret');
  });

  it('takes a Redshift URL without a password', () => {
    expect(recorderTarget('redshift://admin@h:5439/dev')).toMatchObject({
      host: 'h',
      port: 5439,
      user: 'admin',
      database: 'dev',
    });
    expect(() => recorderTarget('postgresql://admin@h/dev')).toThrow(/redshift:\/\//);
  });
});

describe('keptRows', () => {
  it('keeps the scratch schema’s rows and the built-in ones, and drops every other schema’s', () => {
    const rows = [
      { schema: 'suite_rec_1', name: 't' },
      { schema: 'pg_catalog', name: 'pg_class' },
      { schema: 'information_schema', name: 'tables' },
      { schema: 'finance', name: 'salaries' },
    ];
    expect(keptRows('RELATIONS', rows, 'suite_rec_1')).toEqual(rows.slice(0, 3));
    expect(
      keptRows(
        'SCHEMAS',
        [{ name: 'suite_rec_1' }, { name: 'finance' }, { name: 'pg_catalog' }],
        'suite_rec_1',
      ),
    ).toEqual([{ name: 'suite_rec_1' }, { name: 'pg_catalog' }]);
    expect(keptRows('DATABASES', [{ name: 'prod' }, { name: 'dev' }], 'suite_rec_1')).toEqual([
      { name: 'dev' },
    ]);
  });
});

describe('errorLine', () => {
  it('prints the step and the SQLSTATE only, never the message, a URL or a row', () => {
    const error = Object.assign(new Error('relation "finance.salaries" at w.amazonaws.com does not exist'), {
      code: '42P01',
    });
    expect(errorLine('COLUMNS', error)).toBe('COLUMNS: 42P01');
    expect(errorLine('connect', new Error('getaddrinfo ENOTFOUND w.amazonaws.com'))).toBe('connect: error');
  });
});

describe('scrubbed', () => {
  it('replaces the endpoint with example.redshift.amazonaws.com', () => {
    expect(
      scrubbed(
        'on w.123456789012.us-east-1.redshift-serverless.amazonaws.com:5439',
        'w.123456789012.us-east-1.redshift-serverless.amazonaws.com',
      ),
    ).toBe('on example.redshift.amazonaws.com:5439');
  });
});

describe('the fixture guard', () => {
  const planted = mkdtempSync(path.join(tmpdir(), 'suite-redshift-fixtures-'));
  afterAll(() => rmSync(planted, { recursive: true, force: true }));

  it('finds nothing in the committed fixtures and plans', () => {
    expect(folderProblems(FIXTURES)).toEqual([]);
    expect(folderProblems(path.join(import.meta.dirname, 'explain', 'raw'))).toEqual([]);
  });

  it('fails on an ARN, an account id, an endpoint or an IAM user name', () => {
    expect(fixtureProblems('arn:aws:iam::123456789012:role/Redshift')).toEqual(
      expect.arrayContaining(['an ARN', 'a 12-digit number (an account id?)']),
    );
    expect(fixtureProblems('w.us-east-1.redshift-serverless.amazonaws.com')).toEqual(['an AWS host name']);
    expect(fixtureProblems('example.redshift.amazonaws.com')).toEqual([]);
    expect(fixtureProblems('{"owner": "IAMR:analyst"}')).toEqual(['an IAM user name']);
    expect(fixtureProblems('{"owner": "IAM:ada"}')).toEqual(['an IAM user name']);
    expect(fixtureProblems('{"rows": 120000, "oid": "100100"}')).toEqual([]);
  });

  it('fails a planted bad fixture', () => {
    writeFileSync(path.join(planted, 'COLUMNS.json'), '{"owner": "IAM:ada"}');
    expect(folderProblems(planted)).toEqual([`COLUMNS.json: an IAM user name`]);
  });
});
