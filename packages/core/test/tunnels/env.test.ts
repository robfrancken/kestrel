import { describe, expect, it } from 'vitest';

import { awsEnvironment, azEnvironment, kubectlEnvironment, toolCwd } from '#core/tunnels/env';

// WP 5.19 plan §3.2 and §3.3: what each cloud tool's child inherits. The core's own secrets and app variables never
// reach it; the tools find what they look up by name where a terminal would, the plugin first.

const BASE: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:relative/bin:/bin',
  HOME: '/Users/ada',
  PGPASSWORD: 'inherited-pg-secret',
  MYSQL_PWD: 'inherited-mysql-secret',
  ELECTRON_RUN_AS_NODE: '1',
  SUITE_CORE_TOKEN: 'core-token',
  AWS_PROFILE: 'env-profile',
  AWS_DEFAULT_PROFILE: 'env-default-profile',
  AWS_SESSION_TOKEN: 'env-session-token',
  AWS_REGION: 'eu-west-1',
  KUBECONFIG: '/Users/ada/.kube/other',
};
const opts = { env: BASE, platform: 'darwin' as const, home: '/Users/ada' };

describe('awsEnvironment', () => {
  it("puts the plugin's folder first on PATH, then PATH's absolute folders and the GUI folders", () => {
    const env = awsEnvironment({
      ...opts,
      pluginPath: '/usr/local/sessionmanagerplugin/bin/session-manager-plugin',
    });
    expect(env.PATH?.split(':')).toEqual([
      '/usr/local/sessionmanagerplugin/bin',
      '/usr/bin',
      '/bin',
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/Users/ada/.local/bin',
    ]);
  });

  it("turns off the pager and the auto-prompt, and keeps the user's own profile", () => {
    const env = awsEnvironment(opts);
    expect(env).toMatchObject({ AWS_PAGER: '', AWS_CLI_AUTO_PROMPT: 'off', AWS_PROFILE: 'env-profile' });
    expect(env.AWS_REGION).toBe('eu-west-1');
  });

  it('typed keys set the key pair and remove the profile and session token', () => {
    const env = awsEnvironment({
      ...opts,
      keys: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'typed-secret-key' },
    });
    expect(env).toMatchObject({
      AWS_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'typed-secret-key',
    });
    for (const name of ['AWS_PROFILE', 'AWS_DEFAULT_PROFILE', 'AWS_SESSION_TOKEN'])
      expect(env).not.toHaveProperty(name);
  });

  it('on Windows, removes the profile variables whatever their case and keeps Path', () => {
    const env = awsEnvironment({
      env: { Path: 'C:\\Windows;C:\\Tools', aws_profile: 'x', Aws_Session_Token: 'y', PgPassword: 'z' },
      platform: 'win32',
      home: 'C:\\Users\\ada',
      pluginPath: 'C:\\Program Files\\Amazon\\SessionManagerPlugin\\bin\\session-manager-plugin.exe',
      keys: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 's' },
    });
    expect(Object.keys(env).sort()).toEqual([
      'AWS_ACCESS_KEY_ID',
      'AWS_CLI_AUTO_PROMPT',
      'AWS_PAGER',
      'AWS_SECRET_ACCESS_KEY',
      'Path',
    ]);
    expect(env.Path).toBe('C:\\Program Files\\Amazon\\SessionManagerPlugin\\bin;C:\\Windows;C:\\Tools');
  });
});

describe('every tool', () => {
  it.each([
    ['aws', awsEnvironment],
    ['kubectl', kubectlEnvironment],
    ['az', azEnvironment],
  ])("%s gets neither the core's secrets nor its app variables", (_tool, build) => {
    const env = build(opts);
    for (const name of ['PGPASSWORD', 'MYSQL_PWD', 'ELECTRON_RUN_AS_NODE', 'SUITE_CORE_TOKEN'])
      expect(env).not.toHaveProperty(name);
    expect(env.HOME).toBe('/Users/ada');
    expect(env.PATH).toBe('/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/ada/.local/bin');
  });

  it('KUBECONFIG passes to kubectl', () => {
    expect(kubectlEnvironment(opts).KUBECONFIG).toBe('/Users/ada/.kube/other');
  });
});

describe('toolCwd', () => {
  it("is the tool's own folder on Windows, where aws.exe finds the plugin in the current folder too", () => {
    expect(toolCwd({ program: 'C:\\Program Files\\Amazon\\AWSCLIV2\\aws.exe' }, 'win32')).toBe(
      'C:\\Program Files\\Amazon\\AWSCLIV2',
    );
  });

  it('is left to the caller elsewhere', () => {
    expect(toolCwd({ program: '/usr/local/bin/aws' }, 'darwin')).toBeUndefined();
  });
});
