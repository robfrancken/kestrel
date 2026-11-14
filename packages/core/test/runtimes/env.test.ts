import { describe, expect, it } from 'vitest';

import { childEnv, withRuntimePath } from '#core/runtimes/env';

// Local sites design §5.1: a child's environment, with the site's PHP and Node first on PATH.

describe('childEnv', () => {
  it("drops the app's own variables", () => {
    expect(childEnv({ PATH: '/bin', ELECTRON_RUN_AS_NODE: '1', SUITE_DATA: 'x', HOME: '/h' })).toEqual({
      PATH: '/bin',
      HOME: '/h',
    });
  });

  it('drops the database secrets a child must never inherit, whatever their case', () => {
    expect(
      childEnv({ PATH: '/bin', PGPASSWORD: 'p', PGPASSFILE: '/f', MYSQL_PWD: 'm', pgpassword: 'q' }),
    ).toEqual({
      PATH: '/bin',
    });
  });
});

describe('withRuntimePath', () => {
  it("puts the binaries' folders first on PATH, each once", () => {
    const env = { PATH: '/usr/bin:/opt/homebrew/bin:/bin', HOME: '/Users/ada' };
    const binaries = [
      '/opt/homebrew/opt/php@8.3/bin/php',
      '/Users/ada/.nvm/versions/node/v20.11.0/bin/node',
      '/opt/homebrew/opt/php@8.3/bin/php',
    ];
    expect(withRuntimePath(env, binaries, 'darwin')).toEqual({
      PATH: '/opt/homebrew/opt/php@8.3/bin:/Users/ada/.nvm/versions/node/v20.11.0/bin:/usr/bin:/opt/homebrew/bin:/bin',
      HOME: '/Users/ada',
    });
    expect(withRuntimePath(env, ['/opt/homebrew/bin/php'], 'linux')).toEqual({
      PATH: '/opt/homebrew/bin:/usr/bin:/bin',
      HOME: '/Users/ada',
    });
    expect(env.PATH).toBe('/usr/bin:/opt/homebrew/bin:/bin');
  });

  it("keeps Windows' Path key and separator, and compares folders without case", () => {
    const env = { Path: 'C:\\Windows;c:\\PHP;C:\\Tools', Other: '1' };
    expect(
      withRuntimePath(env, ['C:\\php\\php.exe', 'C:\\Program Files\\nodejs\\node.exe'], 'win32'),
    ).toEqual({
      Path: 'C:\\php;C:\\Program Files\\nodejs;C:\\Windows;C:\\Tools',
      Other: '1',
    });
  });

  it('starts a PATH when there is none', () => {
    expect(withRuntimePath({}, ['/usr/bin/php'], 'linux')).toEqual({ PATH: '/usr/bin' });
    expect(withRuntimePath({}, ['C:\\php\\php.exe'], 'win32')).toEqual({ Path: 'C:\\php' });
    expect(withRuntimePath({ PATH: '/bin' }, [], 'linux')).toEqual({ PATH: '/bin' });
  });
});
