import { describe, expect, it } from 'vitest';

import {
  FORBIDDEN_FILE_KEYS,
  ProjectFileSchema,
  ProjectPatchSchema,
  SECRET_KEY_NAMES,
  SECRET_KEY_WORDS,
  isSecretKeyName,
  keyPathsNamed,
  secretKeyPaths,
} from '../index';

// Suite integration design §3.2–§3.3: the committed project file.
const example = {
  version: 1,
  name: 'shop',
  environments: [
    { key: 'local', name: 'Local', tag: 'local' },
    { key: 'staging', name: 'Staging', tag: 'staging' },
    { key: 'production', name: 'Production', tag: 'production' },
  ],
  code: {},
  sites: {},
  review: {},
};

const issuePaths = (value: unknown) =>
  ProjectFileSchema.safeParse(value).error?.issues.map((issue) => issue.path) ?? [];

describe('ProjectFileSchema', () => {
  it('accepts the spec example and keeps applet sections and unknown keys', () => {
    const file = { ...example, review: { run: { steps: ['composer install'] } }, 'x-custom': 1 };
    expect(ProjectFileSchema.parse(file)).toEqual(file);
  });

  it('accepts a file without a name', () => {
    const rest: Partial<typeof example> = { ...example };
    delete rest.name;
    expect(ProjectFileSchema.safeParse(rest).success).toBe(true);
  });

  it('rejects another version, duplicate keys, a malformed key and an unknown tag', () => {
    expect(ProjectFileSchema.safeParse({ ...example, version: 2 }).success).toBe(false);
    const env = { key: 'local', name: 'Local', tag: 'local' };
    expect(ProjectFileSchema.safeParse({ ...example, environments: [env, env] }).success).toBe(false);
    expect(
      ProjectFileSchema.safeParse({ ...example, environments: [{ ...env, key: 'Production' }] }).success,
    ).toBe(false);
    expect(ProjectFileSchema.safeParse({ ...example, environments: [{ ...env, tag: 'prod' }] }).success).toBe(
      false,
    );
  });

  it('rejects secret-looking keys at any depth, case-insensitively, naming the path', () => {
    expect(issuePaths({ ...example, code: { remote: { Password: 'x' } } })).toEqual([
      ['code', 'remote', 'Password'],
    ]);
    expect(issuePaths({ ...example, sites: { sites: [{ name: 'a' }, { token: 't' }] } })).toEqual([
      ['sites', 'sites', 1, 'token'],
    ]);
    for (const key of FORBIDDEN_FILE_KEYS)
      expect(issuePaths({ ...example, deploy: { [key.toUpperCase()]: 1 } }), key).toEqual([
        ['deploy', key.toUpperCase()],
      ]);
  });

  it('allows hostnames inside an applet section', () => {
    expect(
      ProjectFileSchema.safeParse({ ...example, deploy: { hostname: 'shop.example.com' } }).success,
    ).toBe(true);
  });
});

describe('keyPathsNamed', () => {
  it('finds keys by name at any depth, case-insensitively, through arrays', () => {
    expect(keyPathsNamed({ a: { b: [1, 2, { Password: 'x', ok: 1 }] } }, ['password'])).toEqual([
      ['a', 'b', 2, 'Password'],
    ]);
    expect(keyPathsNamed({ token: { password: 1 } }, ['token', 'password'])).toEqual([['token']]);
    expect(keyPathsNamed('text', ['password'])).toEqual([]);
    expect(keyPathsNamed(null, ['password'])).toEqual([]);
  });

  it('names the secret-looking keys free-form data may not hold (suite principles §6)', () => {
    expect(SECRET_KEY_NAMES).toEqual([
      'password',
      'passwd',
      'passphrase',
      'secret',
      'token',
      'privateKey',
      'apiKey',
      'authorization',
      'cookie',
      'credential',
      'appKey',
      'secretKey',
      'secretAccessKey',
      'passwordDigest',
      'passwordHash',
    ]);
    expect(SECRET_KEY_WORDS).toEqual(['pass', 'dsn']);
  });
});

describe('secretKeyPaths', () => {
  it('matches secret names as a suffix, ignoring case, separators and a plural s', () => {
    for (const key of [
      'password',
      'Password',
      'DB_PASSWORD',
      'accessToken',
      'refresh_token',
      'tokens',
      'clientSecret',
      'client-secret',
      'secrets',
      'api_key',
      'X-Api-Key',
      'private_key',
      'sshPassphrase',
      'Authorization',
      'Set-Cookie',
      'cookies',
      'awsCredentials',
      'passwd',
      'APP_KEY',
      'SECRET_KEY',
      'STRIPE_SECRET_KEY',
      'AWS_SECRET_ACCESS_KEY',
      'password_digest',
      'password_hash',
      'passwordHash',
      'PASSWORD_DIGEST',
    ])
      expect(isSecretKeyName(key), key).toBe(true);
    for (const key of [
      'rows',
      'tokenCount',
      'secretary',
      'passwordChangedAt',
      'keys',
      'status',
      'host',
      'user',
      'AWS_ACCESS_KEY_ID',
      'hash',
      'content_hash',
      'digest',
      'password_hashed_at',
    ])
      expect(isSecretKeyName(key), key).toBe(false);
  });

  it('matches pass and dsn only as the last word, so DB_PASS is a secret and BYPASS is not', () => {
    for (const key of [
      'DB_PASS',
      'MAIL_PASS',
      'redis-pass',
      'dbPass',
      'pass',
      'SENTRY_DSN',
      'sentryDSN',
      'dsn',
    ])
      expect(isSecretKeyName(key), key).toBe(true);
    for (const key of ['BYPASS', 'compass', 'DB_PASS_FILE', 'passed', 'SENTRY_DSN_ENABLED', 'DB_PASS_'])
      expect(isSecretKeyName(key), key).toBe(false);
  });

  it('finds them at any depth, through arrays, without searching inside a match', () => {
    expect(
      secretKeyPaths({
        headers: { Authorization: 'Bearer x', 'X-Api-Key': 'k' },
        steps: [{ ok: 1 }, { accessToken: 't' }],
      }),
    ).toEqual([
      ['headers', 'Authorization'],
      ['headers', 'X-Api-Key'],
      ['steps', 1, 'accessToken'],
    ]);
    expect(secretKeyPaths({ secrets: { password: 'x' } })).toEqual([['secrets']]);
    expect(secretKeyPaths(['a', 1, null])).toEqual([]);
  });
});

describe('ProjectPatchSchema', () => {
  it('accepts a partial patch and rejects duplicate environment keys', () => {
    expect(ProjectPatchSchema.safeParse({ name: 'shop', color: null }).success).toBe(true);
    const env = { key: 'local', name: 'Local', tag: 'local' };
    expect(ProjectPatchSchema.safeParse({ environments: [env] }).success).toBe(true);
    expect(ProjectPatchSchema.safeParse({ environments: [env, { ...env, name: 'Again' }] }).success).toBe(
      false,
    );
  });
});
