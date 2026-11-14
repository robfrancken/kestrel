import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { awsProfiles, awsRegion } from '#core/tunnels/aws-ssm';
import { ensureCloudTool, type CloudToolSearch } from '#core/tunnels/tools';

// WP 5.19 §3.6: the profile picker lists what `aws configure list-profiles` names, never a name that fails the profile
// rule; and the region comes from the connection, the profile, then the environment.

const posix = process.platform !== 'win32';
const AWS = {
  tool: 'aws' as const,
  program: path.join(import.meta.dirname, 'fixtures', 'bin', 'aws'),
  prefixArgs: [],
  configured: false,
};

let temp = '';
beforeEach(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'suite-aws-profiles-'));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

const deps = (env: Record<string, string> = {}) => ({
  signal: new AbortController().signal,
  env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'), HOME: temp, ...env },
  home: temp,
});

describe.skipIf(!posix)('awsProfiles', () => {
  it('lists the profiles, without names that fail the profile rule', async () => {
    expect(
      await awsProfiles(AWS, deps({ FAKE_CLOUD_PROFILES: 'default,dev,-x,prod sso,team@corp' })),
    ).toEqual(['default', 'dev', 'team@corp']);
  });
});

describe.skipIf(!posix)('awsRegion', () => {
  it("takes the connection's region, else the profile's, else the environment's", async () => {
    expect(await awsRegion({ region: 'us-east-1', profile: null }, AWS, deps())).toBe('us-east-1');
    expect(
      await awsRegion({ region: null, profile: 'dev' }, AWS, deps({ FAKE_CLOUD_REGION: 'eu-central-1' })),
    ).toBe('eu-central-1');
    expect(
      await awsRegion(
        { region: null, profile: null },
        AWS,
        deps({ FAKE_CLOUD_REGION: '', AWS_REGION: 'ap-south-1' }),
      ),
    ).toBe('ap-south-1');
    expect(await awsRegion({ region: null, profile: null }, AWS, deps({ FAKE_CLOUD_REGION: '' }))).toBeNull();
  });
});

// Review of #494, L4: the pickers' one-shot calls read up to 4 MiB of output (Q11), not the pre-connect default.
describe('the one-shot calls', () => {
  it('pass outputCap 4 MiB to the runner', async () => {
    const caps: (number | undefined)[] = [];
    const run: NonNullable<Parameters<typeof awsProfiles>[1]['run']> = (_invocation, deps) => {
      caps.push(deps.outputCap);
      return Promise.resolve({ stdout: 'default\neu-west-1\n', exitCode: 0, durationMs: 1 });
    };
    const signal = new AbortController().signal;
    await awsProfiles(AWS, { signal, run });
    await awsRegion({ region: null, profile: 'dev' }, AWS, { signal, run, env: {} });
    expect(caps).toEqual([4 * 1024 * 1024, 4 * 1024 * 1024]);
  });
});

describe('a missing aws', () => {
  it('is TOOL_NOT_FOUND with its phase and tool', async () => {
    const search: CloudToolSearch = {
      settings: {
        'connections.awsCliPath': '',
        'connections.ssmPluginPath': '',
        'connections.kubectlPath': '',
        'connections.azCliPath': '',
        'connections.cloudSqlProxyPath': '',
      },
      pathEnv: temp,
      platform: 'linux',
      fs: { isFile: () => false, list: () => [] },
      home: temp,
      programFiles: [],
    };
    await expect(
      ensureCloudTool('aws', { search, approve: () => Promise.resolve(), phase: 'tunnel' }),
    ).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND', data: { phase: 'tunnel', tool: 'aws' } });
  });
});
