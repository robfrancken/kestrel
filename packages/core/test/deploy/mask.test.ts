import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

// Deploy applet design §3.4 (DEPLOY-14): the output mask runs on the server with its own awk. Here it runs with this
// machine's awk (BSD awk on macOS, gawk or mawk on Linux), which the POSIX-only program must suit alike.

const program = fileURLToPath(new URL('../../src/servers/logs/mask.awk', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'deploy-mask-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function mask(env: string, input: string): string {
  const file = join(dir, `${Math.random().toString(36).slice(2)}.env`);
  writeFileSync(file, env);
  return execFileSync('awk', ['-v', `env=${file}`, '-f', program], { input, encoding: 'utf8' });
}

const ENV = [
  'APP_NAME=Shop',
  'APP_KEY=base64:c2VjcmV0LWtleS12YWx1ZQ==',
  'DB_PASSWORD="p@ss word#1"',
  "export MAIL_PASSWORD='mail-secret'",
  'STRIPE_SECRET=sk_live_123456 # the live key',
  'REDIS_PASS=short',
  'AWS_ACCESS_KEY_ID=AKIAEXAMPLE',
  'SENTRY_DSN=https://abc@o1.ingest.sentry.io/2',
  'BASIC_AUTH=user:hunter22',
  'GITHUB_TOKEN=ghp_tokentoken\r',
  'DB_DATABASE=shop_production',
  '# DB_PASSWORD=commented-out-value',
  'EMPTY_SECRET=',
].join('\n');

describe.runIf(process.platform !== 'win32')('the output mask', () => {
  it('masks values of secret-looking keys of 6 or more characters, wherever they appear', () => {
    const out = mask(
      ENV,
      [
        'key base64:c2VjcmV0LWtleS12YWx1ZQ== twice base64:c2VjcmV0LWtleS12YWx1ZQ==',
        'mysql -pp@ss word#1 connected',
        'mail: mail-secret, stripe: sk_live_123456',
        'dsn https://abc@o1.ingest.sentry.io/2 auth user:hunter22 token ghp_tokentoken',
        'aws AKIAEXAMPLE',
      ].join('\n') + '\n',
    );
    expect(out).toBe(
      [
        'key **** twice ****',
        'mysql -p**** connected',
        'mail: ****, stripe: ****',
        'dsn **** auth **** token ****',
        'aws AKIAEXAMPLE', // ACCESS_KEY_ID doesn't end in a secret suffix
      ].join('\n') + '\n',
    );
  });

  it('leaves short values, other keys and comments alone', () => {
    const out = mask(ENV, 'redis short, database shop_production, Shop, commented-out-value\n');
    expect(out).toBe('redis short, database shop_production, Shop, commented-out-value\n');
  });

  it('matches values as text, not as patterns', () => {
    expect(mask('API_KEY=a.b*c[d]e\n', 'axbbbcde a.b*c[d]e\n')).toBe('axbbbcde ****\n');
  });

  it('keeps masking after a quoted value with a comment, which never opens a value spanning lines', () => {
    const env = [
      'APP_NAME="Shop" # shown in mails',
      'APP_KEY=base64:Zm9vYmFyYmF6cXV4',
      'DB_PASSWORD=hunter22secret',
      "MAIL_FROM_NAME='${APP_NAME}' # the name",
      'STRIPE_SECRET="sk_test_abcdef" # test mode',
      'STRIPE_KEY=sk_test_ghijkl',
    ].join('\n');
    expect(
      mask(env, 'pw=hunter22secret key=base64:Zm9vYmFyYmF6cXV4 s=sk_test_abcdef k=sk_test_ghijkl Shop\n'),
    ).toBe('pw=**** key=**** s=**** k=**** Shop\n');
  });

  it('passes input through when no value qualifies', () => {
    expect(mask('APP_NAME=Shop\n', 'line one\nline two\n')).toBe('line one\nline two\n');
  });

  it('masks a value that contains another whole, longest first', () => {
    const env = 'SHORT_TOKEN=abcdef\nLONG_SECRET=xxabcdefyy\n';
    expect(mask(env, 'long xxabcdefyy short abcdef\n')).toBe('long **** short ****\n');
  });

  it('masks the password inside a URL value, and leaves the rest of the URL readable', () => {
    const env = [
      'DB_URL=mysql://shop:db-hunter22@127.0.0.1:3306/shop',
      'REDIS_URL="redis://:redis-pass-1@cache:6379/0"',
      'QUEUE_URL=https://sqs.example.com/queue',
      'APP_URL=https://user:short@shop.example.com',
    ].join('\n');
    const out = mask(env, 'mysql://shop:db-hunter22@127.0.0.1 redis-pass-1 short\n');
    expect(out).toBe('mysql://shop:****@127.0.0.1 **** short\n');
  });

  it('masks every line of a quoted value that spans lines', () => {
    const env = [
      'JWT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC',
      'mOreKeyMaterialHere123456',
      '-----END PRIVATE KEY-----"',
      'APP_NAME=Shop',
      "OTHER_SECRET='one",
      "two-two-two'",
    ].join('\n');
    const out = mask(env, 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC\nmOreKeyMaterialHere123456\ntwo-two-two Shop\n');
    expect(out).toBe('****\n****\n**** Shop\n');
  });
});
