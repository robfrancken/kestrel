import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ConnectionConfig } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { rdsIamMinter } from '#core/auth/aws-rds-iam';
import { createTokenProvider } from '#core/auth/tokens';
import { unseal } from '#core/runtime/sealed';

// WP 5.19 plan §4.2 (PR 5's row): a canary RDS token and a canary typed secret, through every way minting can end,
// reach no sink: no log line, no error (message, hint, detail, data) and no serialized token. The token leaves only
// sealed. The store never sees it: the provider has none (PR 6's open test checks the store's bytes end to end).

const BIN = path.join(import.meta.dirname, '..', 'tunnels', 'fixtures', 'bin');
const CANARY_SECRET = 'canary-typed-secret-4b81e2';
const CANARY_SIGNATURE = 'c0ffee0canary0signature0d15ea5e';
const CANARY_TOKEN = `db.example.com:5432/?Action=connect&DBUser=iam_user&X-Amz-Date=20261103T120000Z&X-Amz-Expires=900&X-Amz-Signature=${CANARY_SIGNATURE}`;
const CONFIG = {
  id: 'c1',
  engine: 'postgres',
  host: 'db.example.com',
  port: 5432,
  user: 'iam_user',
  file: null,
  tunnel: null,
  ssl: { mode: 'verify-full' },
  auth: { kind: 'awsRdsIam', accessKeyId: 'AKIAIOSFODNN7EXAMPLE', profile: null, region: 'eu-west-1' },
} as unknown as ConnectionConfig;

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-token-leaks-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

function setup(env: Record<string, string>, program = path.join(BIN, 'aws')) {
  const lines: unknown[] = [];
  const log = (...args: unknown[]) => void lines.push(args);
  const logger = { error: log, warn: log, info: log, debug: log };
  const provider = createTokenProvider({
    logger,
    mint: {
      awsRdsIam: rdsIamMinter({
        aws: () => Promise.resolve({ tool: 'aws', program, prefixArgs: [], configured: false }),
        secret: () => Promise.resolve(CANARY_SECRET),
        defaultPort: () => 5432,
        oneShot: {
          env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: temp, ...env },
          home: temp,
        },
      }),
    },
  });
  return { provider, lines };
}
const ctx = () => ({ origin: null, signal: new AbortController().signal });
const outcome = (promise: Promise<unknown>): Promise<unknown> => promise.catch((error: unknown) => error);
const leaked = (...values: unknown[]): string =>
  JSON.stringify(values, (_, value: unknown) =>
    value instanceof Error ? { ...value, message: value.message, stack: value.stack } : value,
  );

describe.skipIf(process.platform === 'win32')('RDS IAM sign-in leaks nothing', () => {
  it('a token aws also echoes to stderr, with the typed secret, leaves only sealed', async () => {
    const { provider, lines } = setup({ FAKE_CLOUD_TOKEN: CANARY_TOKEN, FAKE_CLOUD_ECHO: '1' });
    const token = await provider.token(CONFIG, ctx());
    expect(unseal(token.value)).toBe(CANARY_TOKEN);
    const text = leaked(token, lines);
    expect(text).not.toContain(CANARY_SIGNATURE);
    expect(text).not.toContain(CANARY_SECRET);
  });

  it('an answer that isn’t a token, echoed with the secret: the error quotes neither', async () => {
    const { provider, lines } = setup({ FAKE_CLOUD_TOKEN: `${CANARY_TOKEN}\nextra`, FAKE_CLOUD_ECHO: '1' });
    const error = await outcome(provider.token(CONFIG, ctx()));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'badOutput' } });
    const text = leaked(error, lines);
    expect(text).not.toContain(CANARY_SIGNATURE);
    expect(text).not.toContain(CANARY_SECRET);
  });

  it('a failing aws that prints the secret and a token on stderr: the error and the log hold neither', async () => {
    const script = path.join(temp, 'aws');
    writeFileSync(
      script,
      `#!/usr/bin/env node\nprocess.stderr.write("debug: AWS_SECRET_ACCESS_KEY=" + process.env.AWS_SECRET_ACCESS_KEY + " token ${CANARY_TOKEN}\\nUnable to locate credentials\\n");\nprocess.exit(255);\n`,
    );
    chmodSync(script, 0o755);
    const { provider, lines } = setup({}, script);
    const error = await outcome(provider.token(CONFIG, ctx()));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { reason: 'noCredentials' } });
    const text = leaked(error, lines);
    expect(text).not.toContain(CANARY_SIGNATURE);
    expect(text).not.toContain(CANARY_SECRET);
  });
});
