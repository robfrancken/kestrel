import { describe, expect, it } from 'vitest';

import {
  envLine,
  envRows,
  envValues,
  rewriteEnv,
  withheldKeys,
  withholding,
} from '#core/applets/sites/branches/env';

// Local sites design §9.1 item 3 and §4.9: a branch's .env is the main one rewritten line by line, keeping comments and
// order; the plan shows only the changed keys, and never a secret-looking value.

const MAIN = [
  '# The app',
  'APP_NAME="My Shop"',
  'APP_URL=https://shop.test',
  '',
  'DB_CONNECTION=mysql',
  'DB_DATABASE=shop # the main one',
  'DB_PASSWORD=hunter2',
  'export SESSION_DOMAIN=.shop.test',
  'PRIVATE_KEY="-----BEGIN KEY-----',
  'APP_URL=not-a-key-line',
  '-----END KEY-----"',
  '',
].join('\n');

describe('reading values', () => {
  it('reads the keys asked for, unquoted, without a comment, past multi-line values', () => {
    expect(envValues(MAIN, ['APP_NAME', 'APP_URL', 'DB_DATABASE', 'SESSION_DOMAIN', 'MISSING'])).toEqual({
      APP_NAME: 'My Shop',
      APP_URL: 'https://shop.test',
      DB_DATABASE: 'shop',
      SESSION_DOMAIN: '.shop.test',
    });
  });
});

describe('rewriting', () => {
  it('sets, removes and appends, keeping every other line as it was', () => {
    const text = rewriteEnv(MAIN, [
      { key: 'APP_URL', value: 'http://feature-x.shop.localhost:8180' },
      { key: 'DB_DATABASE', value: 'shop_feature_x' },
      { key: 'SESSION_DOMAIN', value: null },
      { key: 'MAIL_MAILER', value: 'log' },
    ]);
    expect(text.split('\n')).toEqual([
      '# The app',
      'APP_NAME="My Shop"',
      'APP_URL=http://feature-x.shop.localhost:8180',
      '',
      'DB_CONNECTION=mysql',
      'DB_DATABASE=shop_feature_x',
      'DB_PASSWORD=hunter2',
      'PRIVATE_KEY="-----BEGIN KEY-----',
      'APP_URL=not-a-key-line',
      '-----END KEY-----"',
      'MAIL_MAILER=log',
      '',
    ]);
  });

  it('keeps export and Windows line endings', () => {
    expect(rewriteEnv('export A=1\r\nB=2\r\n', [{ key: 'A', value: '3' }])).toBe('export A=3\r\nB=2\r\n');
    expect(rewriteEnv('A=1', [{ key: 'B', value: '2' }])).toBe('A=1\nB=2\n');
  });

  it('sets every line of a key that repeats', () => {
    expect(rewriteEnv('A=1\nA=2\n', [{ key: 'A', value: '3' }])).toBe('A=3\nA=3\n');
  });
});

describe('quoting for phpdotenv', () => {
  it('leaves plain values bare and quotes the rest so nothing is read as syntax', () => {
    expect(envLine('APP_URL', 'http://a.localhost:8180')).toBe('APP_URL=http://a.localhost:8180');
    expect(envLine('A', '')).toBe('A=');
    expect(envLine('DB_DATABASE', '/Users/me/My Code/db.sqlite')).toBe(
      "DB_DATABASE='/Users/me/My Code/db.sqlite'",
    );
    expect(envLine('A', 'x # y')).toBe("A='x # y'");
    expect(envLine('A', '${HOME}')).toBe("A='${HOME}'");
    expect(envLine('A', `it's $HOME "x" \\`)).toBe(`A="it's \\$HOME \\"x\\" \\\\"`);
  });

  it('refuses a value that would end its line', () => {
    expect(() => envLine('A', 'one\ntwo')).toThrow();
    expect(() => envLine('A', 'one\rtwo')).toThrow();
    expect(() => envLine('A', 'nul\0')).toThrow();
  });
});

describe('plan rows (§4.9)', () => {
  it('lists the changed keys only, masking secret keys and URLs with a password', () => {
    const current = {
      APP_URL: 'https://shop.test',
      DATABASE_URL: 'mysql://shop:pw@127.0.0.1/shop',
      QUEUE: 'sync',
    };
    expect(
      envRows(current, [
        { key: 'APP_URL', value: 'http://b.shop.localhost:8180' },
        { key: 'DATABASE_URL', value: 'mysql://shop:pw@127.0.0.1/shop_b' },
        { key: 'MAIL_PASSWORD', value: 'x' },
        { key: 'QUEUE', value: 'sync' },
        { key: 'SESSION_DOMAIN', value: null },
        { key: 'NEW', value: 'yes' },
      ]),
    ).toEqual([
      { key: 'APP_URL', from: 'https://shop.test', to: 'http://b.shop.localhost:8180', masked: false },
      { key: 'DATABASE_URL', from: null, to: null, masked: true },
      { key: 'MAIL_PASSWORD', from: null, to: null, masked: true },
      { key: 'NEW', from: null, to: 'yes', masked: false },
    ]);
  });
});

describe('withholding secrets from untrusted code', () => {
  const env = [
    MAIN,
    'APP_KEY=base64:c2VjcmV0',
    'REDIS_URL=redis://:s3cret@127.0.0.1:6379',
    'MAIL_PASS=',
    'AWS_ACCESS_KEY_ID=AKIAEXAMPLE',
    '',
  ].join('\n');

  it('finds every key whose value looks secret, once, except the ones the run sets and the empty ones', () => {
    expect(withheldKeys(env, [{ key: 'APP_URL', value: 'http://x.test' }])).toEqual([
      'DB_PASSWORD',
      'PRIVATE_KEY',
      'APP_KEY',
      'REDIS_URL',
    ]);
    expect(withheldKeys(env, [{ key: 'DB_PASSWORD', value: 'set-by-the-run' }])).not.toContain('DB_PASSWORD');
    expect(withheldKeys('APP_NAME=shop\n', [])).toEqual([]);
  });

  it('writes those values empty, a multi-line one included, and keeps every other line', () => {
    const changes = [{ key: 'APP_URL', value: 'http://x.test' }];
    const text = rewriteEnv(env, withholding(env, changes));
    expect(text).not.toMatch(/hunter2|BEGIN KEY|END KEY|c2VjcmV0|s3cret/);
    expect(envValues(text, ['DB_PASSWORD', 'PRIVATE_KEY', 'APP_KEY', 'REDIS_URL', 'APP_URL'])).toEqual({
      DB_PASSWORD: '',
      PRIVATE_KEY: '',
      APP_KEY: '',
      REDIS_URL: '',
      APP_URL: 'http://x.test',
    });
    expect(text).toContain('# The app');
    expect(text).toContain('AWS_ACCESS_KEY_ID=AKIAEXAMPLE');
    expect(text).toContain('export SESSION_DOMAIN=.shop.test');
  });
});
