import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ssmTunnelSpec, type SsmContext, type SsmTunnelConfig } from '#core/tunnels/aws-ssm';
import { startCloudTunnel } from '#core/tunnels/supervisor';

// WP 5.19 review focus 4: each way the AWS CLI fails a tunnel (§3.9's `aws` rows) gets its reason and a hint that names
// the next step, through the fake CLI; review focus 2: stderr that carries the typed secret comes out redacted.

const posix = process.platform !== 'win32';
const BIN = path.join(import.meta.dirname, 'fixtures', 'bin');
const SECRET = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';
const CONFIG: SsmTunnelConfig = {
  kind: 'awsSsm',
  target: 'i-0123456789abcdef0',
  remoteHost: 'db.internal',
  remotePort: 5432,
  accessKeyId: null,
  profile: 'dev',
  region: 'eu-west-1',
};

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-ssm-errors-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

function contextFor(env: Record<string, string>, secret: string | null = null): SsmContext {
  return {
    launch: {
      aws: { tool: 'aws', program: path.join(BIN, 'aws'), prefixArgs: [], configured: false },
      plugin: {
        tool: 'sessionManagerPlugin',
        program: path.join(BIN, 'session-manager-plugin'),
        prefixArgs: [],
        configured: false,
      },
    },
    secret,
    region: 'eu-west-1',
    connectionId: 'c1',
    socket: () => new net.Socket(),
    env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: temp, ...env },
    home: temp,
  };
}

const failure = (config: SsmTunnelConfig, ctx: SsmContext) =>
  startCloudTunnel(ssmTunnelSpec(config, ctx), {
    tracked: { add: () => undefined, remove: () => undefined, list: () => [], clear: () => undefined },
    logger: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    socket: () => new net.Socket(),
    waitMs: 5_000,
    onEvent: () => undefined,
    signal: new AbortController().signal,
    readyTimeoutMs: 15_000,
  }).then(
    () => {
      throw new Error('expected the tunnel to fail');
    },
    (error: unknown) =>
      error as {
        code: string;
        message: string;
        hint?: string;
        detail?: string;
        retryable?: boolean;
        data?: object;
      },
  );

describe.skipIf(!posix)('SSM failures through the fake AWS CLI', () => {
  it.each<[string, RegExp]>([
    ['signInExpired', /aws sso login --profile dev/],
    ['noCredentials', /aws configure|access key/i],
    ['profileMissing', /list-profiles/],
    ['regionMissing', /region/i],
    ['denied', /ssm:StartSession/],
    ['targetUnreachable', /SSM agent/],
    ['targetNotFound', /instance id/i],
    ['toolMissing', /Session Manager plugin/],
  ])('%s gets its reason and a hint naming the next step', async (reason, hint) => {
    const error = await failure(CONFIG, contextFor({ FAKE_CLOUD_FAIL: reason }));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { phase: 'tunnel', tool: 'aws', reason } });
    expect(error.hint).toMatch(hint);
  });

  // Review of #494, L1: a region with no endpoint, and wrong or expired keys, are final: no retry can fix them.
  it.each<[string, string, RegExp]>([
    ['unknownRegion', 'regionMissing', /region|network/i],
    ['badKey', 'denied', /access key/i],
    ['badSignature', 'denied', /access key/i],
    ['signatureMismatch', 'denied', /access key/i],
    ['expiredToken', 'signInExpired', /expired/i],
  ])('%s is %s, with a hint, and isn’t retried', async (fake, reason, hint) => {
    const error = await failure(CONFIG, contextFor({ FAKE_CLOUD_FAIL: fake }));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', retryable: false, data: { tool: 'aws', reason } });
    expect(error.hint).toMatch(hint);
  });

  it('redacts the typed secret from the error when the CLI echoes it', async () => {
    const error = await failure(
      { ...CONFIG, accessKeyId: 'AKIAIOSFODNN7EXAMPLE' },
      contextFor({ FAKE_CLOUD_FAIL: 'denied', FAKE_CLOUD_ECHO: '1' }, SECRET),
    );
    expect(error.data).toMatchObject({ reason: 'denied' });
    expect(JSON.stringify(error)).not.toContain(SECRET);
  });
});
