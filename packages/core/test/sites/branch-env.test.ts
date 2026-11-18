import { describe, expect, it } from 'vitest';

import {
  envLine,
  envRows,
  envValues,
  isKeptEnvKey,
  KEPT_ENV_KEYS,
  newAppKey,
  rewriteEnv,
  untrustedEnv,
  withheldKeys,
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

describe('what an untrusted run keeps of the main .env', () => {
  const env = [
    MAIN,
    'APP_KEY=base64:c2VjcmV0',
    'APP_ENV=local',
    'APP_LOCALE=en',
    'APP_MAINTENANCE_DRIVER=file',
    'LOG_LEVEL=debug # was: token abc123',
    '# MAIL_PASSWORD=commented-out-secret',
    'REDIS_URL=redis://:s3cret@127.0.0.1:6379',
    'RESEND_KEY=re_live_123',
    'FLARE_KEY=flare_123',
    'LOG_SLACK_WEBHOOK_URL=https://hooks.slack.com/services/T0/B0/x',
    "'X_PASSWORD'=quoted-name",
    'MAIL_PASS= # was: hunter3',
    'CACHE_PREFIX=redis://u:leak@cache',
    '',
  ].join('\n');
  // What a create run writes itself (create-plan.ts).
  const changes = [
    { key: 'APP_URL', value: 'http://x.test' },
    { key: 'DB_DATABASE', value: 'shop_x' },
    { key: 'SESSION_DOMAIN', value: null },
  ];

  it("withholds every key with a value but the known non-secret ones and the run's own, by allow-list", () => {
    expect(withheldKeys(env, changes)).toEqual([
      'DB_PASSWORD',
      'PRIVATE_KEY',
      'APP_KEY',
      'REDIS_URL',
      'RESEND_KEY',
      'FLARE_KEY',
      'LOG_SLACK_WEBHOOK_URL',
      // `MAIL_PASS= # was: …` is empty, as phpdotenv reads it (review of #360): nothing to withhold, and the run's
      // .env has no comment line, so `hunter3` is never copied.
      // A known key whose value is a URL with a password is withheld all the same.
      'CACHE_PREFIX',
    ]);
    // APP_KEY is listed even when empty: the run gets a new one.
    expect(withheldKeys('APP_NAME=shop\nAPP_KEY=\nMAIL_PASSWORD=\n', [])).toEqual(['APP_KEY']);
  });

  it("writes them empty, gives the run an APP_KEY of its own, and drops the lines it can't read", () => {
    const text = untrustedEnv(env, changes, () => 'base64:bmV3');
    expect(text).not.toMatch(
      /hunter2|BEGIN KEY|END KEY|c2VjcmV0|s3cret|re_live|flare_|hooks\.slack|quoted|leak|abc123|hunter3|commented-out/,
    );
    expect(
      envValues(text, [
        'APP_KEY',
        'DB_PASSWORD',
        'PRIVATE_KEY',
        'RESEND_KEY',
        'APP_URL',
        'DB_DATABASE',
        'APP_NAME',
        'APP_LOCALE',
        'LOG_LEVEL',
      ]),
    ).toEqual({
      APP_KEY: 'base64:bmV3',
      DB_PASSWORD: '',
      PRIVATE_KEY: '',
      RESEND_KEY: '',
      APP_URL: 'http://x.test',
      DB_DATABASE: 'shop_x',
      APP_NAME: 'My Shop',
      APP_LOCALE: 'en',
      LOG_LEVEL: 'debug',
    });
    // Only lines the core writes itself: no comment (a commented-out password) and no inline one.
    expect(text).not.toContain('#');
    expect(text).not.toContain('SESSION_DOMAIN');
    expect(untrustedEnv('A=1\r\nB=2\r\n', [], () => 'k')).toBe('A=\r\nB=\r\n');
  });

  it('makes a Laravel key from 32 random bytes, new each time', () => {
    const key = newAppKey();
    expect(key).toMatch(/^base64:[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(key.slice('base64:'.length), 'base64')).toHaveLength(32);
    expect(newAppKey()).not.toBe(key);
  });

  it('keeps the known non-secret keys in one list, a trailing * standing for a family', () => {
    expect(KEPT_ENV_KEYS).toEqual([
      'APP_NAME',
      'APP_ENV',
      'APP_DEBUG',
      'APP_TIMEZONE',
      'APP_LOCALE*',
      'APP_FALLBACK_LOCALE',
      'APP_FAKER_LOCALE',
      'APP_MAINTENANCE_*',
      'BCRYPT_ROUNDS',
      'LOG_CHANNEL',
      'LOG_STACK',
      'LOG_LEVEL',
      'LOG_DEPRECATIONS_CHANNEL',
      'DB_CONNECTION',
      'SESSION_DRIVER',
      'SESSION_LIFETIME',
      'SESSION_ENCRYPT',
      'SESSION_PATH',
      'BROADCAST_CONNECTION',
      'FILESYSTEM_DISK',
      'QUEUE_CONNECTION',
      'CACHE_STORE',
      'CACHE_PREFIX',
      'MAIL_MAILER',
      'MAIL_FROM_ADDRESS',
      'MAIL_FROM_NAME',
      'VITE_APP_NAME',
    ]);
    for (const key of ['APP_NAME', 'APP_LOCALE', 'APP_LOCALE_PHP', 'APP_MAINTENANCE_STORE', 'VITE_APP_NAME'])
      expect(isKeptEnvKey(key), key).toBe(true);
    for (const key of ['APP_KEY', 'APP_MAINTENANCE', 'app_name', 'APP_NAME_X', 'MAIL_PASSWORD', 'XAPP_NAME'])
      expect(isKeptEnvKey(key), key).toBe(false);
  });
});
