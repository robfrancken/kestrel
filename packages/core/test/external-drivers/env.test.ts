import { describe, expect, it } from 'vitest';

import { driverEnvironment } from '#core/external-drivers/env';

// WP 5.1 §3.2.1 (approval change 1): a third-party driver's environment is an allowlist.

describe('driverEnvironment', () => {
  it('keeps PATH, HOME, TMPDIR, LANG, every LC_* and TZ, and nothing else', () => {
    const env = driverEnvironment(
      {
        PATH: '/usr/bin',
        HOME: '/home/me',
        TMPDIR: '/tmp',
        LANG: 'en_GB.UTF-8',
        LC_ALL: 'C',
        LC_CTYPE: 'UTF-8',
        TZ: 'Europe/Amsterdam',
        AWS_SECRET_ACCESS_KEY: 'secret',
        AWS_PROFILE: 'prod',
        GITHUB_TOKEN: 'ghp_x',
        OPENAI_API_KEY: 'sk-x',
        SSH_AUTH_SOCK: '/tmp/agent.sock',
        NODE_OPTIONS: '--require /tmp/x.js',
        ELECTRON_RUN_AS_NODE: '1',
        SUITE_DATA_DIR: '/data',
        PGPASSWORD: 'pw',
        LCX: 'not a locale',
      },
      'darwin',
    );
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/me',
      TMPDIR: '/tmp',
      LANG: 'en_GB.UTF-8',
      LC_ALL: 'C',
      LC_CTYPE: 'UTF-8',
      TZ: 'Europe/Amsterdam',
    });
  });

  it('on POSIX matches names exactly', () => {
    expect(driverEnvironment({ path: '/x', Home: '/y' }, 'linux')).toEqual({});
  });

  it('on Windows matches names without case and keeps their own spelling', () => {
    expect(
      driverEnvironment(
        {
          Path: 'C:\\Windows',
          USERPROFILE: 'C:\\Users\\me',
          TEMP: 'C:\\Temp',
          tmp: 'C:\\Tmp',
          SystemRoot: 'C:\\Windows',
          WINDIR: 'C:\\Windows',
          AppData: 'C:\\Users\\me\\AppData',
          AWS_SECRET_ACCESS_KEY: 'secret',
        },
        'win32',
      ),
    ).toEqual({
      Path: 'C:\\Windows',
      USERPROFILE: 'C:\\Users\\me',
      TEMP: 'C:\\Temp',
      tmp: 'C:\\Tmp',
      SystemRoot: 'C:\\Windows',
      WINDIR: 'C:\\Windows',
    });
  });

  it('skips unset values', () => {
    expect(driverEnvironment({ PATH: undefined, HOME: '/h' }, 'darwin')).toEqual({ HOME: '/h' });
  });
});
