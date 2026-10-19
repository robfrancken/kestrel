import { describe, expect, it } from 'vitest';

import { isSuiteError, type PreConnectCommand, type SuiteError } from '@suite/contracts';

import {
  buildInvocation,
  invocationEnvironment,
  invocationHash,
  preConnectProblems,
  type Invocation,
} from '#core/runtime/pre-connect/command';
import { GUI_EXTRA_DIRS } from '#core/util/which';

// Database 1.x §7.1, §7.4 rows 6–7, §7.5, amendment 2: the pre-connect command, resolved without a shell.

const HOME = '/home/ada';

const fakeFs = (files: string[], dirs: string[] = [HOME], touched: string[] = []) => ({
  isFile: (file: string) => (touched.push(file), files.includes(file)),
  list: () => [],
  isDirectory: (dir: string) => (touched.push(dir), dirs.includes(dir)),
});

const config = {
  engine: 'postgres' as const,
  host: 'db.example.com',
  port: 5432 as number | null,
  user: 'ada',
  database: 'app' as string | null,
};

const command = (patch: Partial<PreConnectCommand> = {}): PreConnectCommand => ({
  command: 'aws',
  args: [],
  env: {},
  cwd: null,
  output: 'password',
  timeoutSeconds: 30,
  ...patch,
});

const posix = (files = ['/usr/bin/aws'], dirs?: string[]) => ({
  platform: 'darwin' as NodeJS.Platform,
  pathEnv: '/usr/bin:/bin' as string | undefined,
  home: HOME,
  fs: fakeFs(files, dirs),
  defaultPort: 5432 as number | null,
});

const windows = (files: string[], dirs = ['C:\\Users\\ada']) => ({
  platform: 'win32' as NodeJS.Platform,
  pathEnv: 'C:\\tools;C:\\bin' as string | undefined,
  home: 'C:\\Users\\ada',
  fs: fakeFs(files, dirs),
  defaultPort: 5432 as number | null,
});

function thrown(run: () => unknown): SuiteError {
  try {
    run();
  } catch (error) {
    if (isSuiteError(error)) return error;
    throw error;
  }
  throw new Error('expected a SuiteError');
}

describe('preConnectProblems', () => {
  it('accepts an absolute path or a bare program name', () => {
    expect(preConnectProblems(command({ command: '/opt/homebrew/bin/aws' }), 'darwin')).toEqual([]);
    expect(preConnectProblems(command({ command: 'aws' }), 'linux')).toEqual([]);
    expect(preConnectProblems(command({ command: 'C:\\tools\\aws.exe' }), 'win32')).toEqual([]);
    expect(preConnectProblems(command({ command: 'C:/tools/aws.exe' }), 'win32')).toEqual([]);
    expect(preConnectProblems(command({ command: 'az' }), 'win32')).toEqual([]);
  });

  it('refuses a relative path with separators', () => {
    const notAbsolute = [{ field: 'preConnect.command', reason: 'notAbsolute' }];
    expect(preConnectProblems(command({ command: 'bin/aws' }), 'darwin')).toEqual(notAbsolute);
    expect(preConnectProblems(command({ command: './aws' }), 'linux')).toEqual(notAbsolute);
    expect(preConnectProblems(command({ command: '~/bin/aws' }), 'linux')).toEqual(notAbsolute);
    expect(preConnectProblems(command({ command: 'bin\\aws.exe' }), 'win32')).toEqual(notAbsolute);
    expect(preConnectProblems(command({ command: 'bin/aws.exe' }), 'win32')).toEqual(notAbsolute);
    // Rooted without a drive, or drive-relative: neither is absolute.
    expect(preConnectProblems(command({ command: '\\tools\\aws.exe' }), 'win32')).toEqual(notAbsolute);
    expect(preConnectProblems(command({ command: 'C:aws.exe' }), 'win32')).toEqual(notAbsolute);
    // A POSIX path means nothing on Windows.
    expect(preConnectProblems(command({ command: '/usr/bin/aws' }), 'win32')).toEqual(notAbsolute);
  });

  it('refuses Windows network and device paths', () => {
    const paths = [
      '\\\\server\\share\\aws.exe',
      '//server/share/aws.exe',
      '\\\\?\\C:\\tools\\aws.exe',
      '\\\\.\\C:\\tools\\aws.exe',
      '\\\\?\\UNC\\server\\share\\aws.exe',
    ];
    for (const file of paths) {
      expect(preConnectProblems(command({ command: file }), 'win32'), file).toEqual([
        { field: 'preConnect.command', reason: 'networkPath' },
      ]);
      expect(preConnectProblems(command({ cwd: file }), 'win32'), file).toEqual([
        { field: 'preConnect.cwd', reason: 'networkPath' },
      ]);
    }
    // Off Windows, a leading // is just an absolute path.
    expect(preConnectProblems(command({ command: '//usr/bin/aws', cwd: '//srv' }), 'linux')).toEqual([]);
  });

  it('treats a backslash as an ordinary character off Windows', () => {
    expect(preConnectProblems(command({ command: 'a\\b' }), 'linux')).toEqual([]);
  });

  it('refuses Windows batch files, whatever their case', () => {
    for (const name of ['x.cmd', 'X.BAT', 'C:\\tools\\az.Cmd', 'run.bat.', 'run.cmd '])
      expect(preConnectProblems(command({ command: name }), 'win32'), name).toEqual([
        { field: 'preConnect.command', reason: 'batchFile' },
      ]);
    expect(preConnectProblems(command({ command: 'x.cmd' }), 'linux')).toEqual([]);
  });

  it('needs an absolute folder', () => {
    expect(preConnectProblems(command({ cwd: '/srv' }), 'linux')).toEqual([]);
    expect(preConnectProblems(command({ cwd: 'D:\\work' }), 'win32')).toEqual([]);
    for (const [cwd, platform] of [
      ['srv', 'linux'],
      ['~/work', 'darwin'],
      ['work\\x', 'win32'],
      ['\\work', 'win32'],
    ] as const)
      expect(preConnectProblems(command({ cwd }), platform), cwd).toEqual([
        { field: 'preConnect.cwd', reason: 'notAbsolute' },
      ]);
  });

  it('refuses secret-looking and malformed variable names', () => {
    const env = { AWS_PROFILE: 'dev', VAULT_TOKEN: 'x', DB_PASSWORD: 'y', '9LIVES': 'z', 'A-B': 'w' };
    expect(preConnectProblems(command({ env }), 'linux')).toEqual([
      { field: 'preConnect.env.VAULT_TOKEN', reason: 'secretName' },
      { field: 'preConnect.env.DB_PASSWORD', reason: 'secretName' },
      { field: 'preConnect.env.9LIVES', reason: 'invalidName' },
      { field: 'preConnect.env.A-B', reason: 'invalidName' },
    ]);
    // SUITE_DB_* are the connection's own values, which win: a variable of that name would show but never run.
    expect(
      preConnectProblems(
        command({ env: { SUITE_DB_HOST: 'x', suite_db_password: 'y', SUITE_DBX: 'z' } }),
        'linux',
      ),
    ).toEqual([
      { field: 'preConnect.env.SUITE_DB_HOST', reason: 'reservedName' },
      { field: 'preConnect.env.suite_db_password', reason: 'reservedName' },
    ]);
    const proto = Object.fromEntries([['__proto__', 'x']]) as Record<string, string>;
    expect(preConnectProblems(command({ env: proto }), 'linux')).toEqual([
      { field: 'preConnect.env.__proto__', reason: 'invalidName' },
    ]);
  });

  it('re-checks the schema limits for callers that skip it', () => {
    expect(preConnectProblems(command({ command: '' }), 'linux')).toEqual([
      { field: 'preConnect.command', reason: 'required' },
    ]);
    expect(preConnectProblems(command({ command: 'aws\nrm' }), 'linux')).toEqual([
      { field: 'preConnect.command', reason: 'invalidCharacters' },
    ]);
    expect(preConnectProblems(command({ command: 'a'.repeat(1_025) }), 'linux')).toEqual([
      { field: 'preConnect.command', reason: 'tooLong' },
    ]);
    expect(preConnectProblems(command({ args: ['ok', 'a\0b', 'x'.repeat(4_097)] }), 'linux')).toEqual([
      { field: 'preConnect.args.1', reason: 'invalidCharacters' },
      { field: 'preConnect.args.2', reason: 'tooLong' },
    ]);
    expect(preConnectProblems(command({ args: Array.from({ length: 65 }, () => 'a') }), 'linux')).toEqual([
      { field: 'preConnect.args', reason: 'tooMany' },
    ]);
    const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`V${i}`, '1']));
    expect(preConnectProblems(command({ env: many }), 'linux')).toEqual([
      { field: 'preConnect.env', reason: 'tooMany' },
    ]);
    expect(preConnectProblems(command({ env: { A: 'a\0', B: 'b'.repeat(4_097) } }), 'linux')).toEqual([
      { field: 'preConnect.env.A', reason: 'invalidCharacters' },
      { field: 'preConnect.env.B', reason: 'tooLong' },
    ]);
    expect(preConnectProblems(command({ cwd: '/a\0b' }), 'linux')).toEqual([
      { field: 'preConnect.cwd', reason: 'invalidCharacters' },
    ]);
    for (const timeoutSeconds of [0, 301, 1.5, Number.NaN])
      expect(preConnectProblems(command({ timeoutSeconds }), 'linux'), String(timeoutSeconds)).toEqual([
        { field: 'preConnect.timeoutSeconds', reason: 'outOfRange' },
      ]);
  });
});

describe('buildInvocation: arguments', () => {
  it('replaces placeholders inside any argument, with the configured values', () => {
    const invocation = buildInvocation(
      config,
      command({
        args: [
          '--hostname',
          '{host}',
          '--port={port}',
          '{user}@{host}:{port}/{database}',
          '{database}{database}',
        ],
      }),
      posix(),
    );
    expect(invocation.args).toEqual([
      '--hostname',
      'db.example.com',
      '--port=5432',
      'ada@db.example.com:5432/app',
      'appapp',
    ]);
  });

  it('leaves unknown braces and every shell metacharacter byte-identical', () => {
    const args = [
      '{foo}',
      '{HOST}',
      '{ host }',
      '"quoted"',
      '100%',
      '%PATH%',
      'hi!',
      'a^b',
      'a&b',
      'a|b',
      '<in',
      '>out',
      '(x)',
      'two words',
      '$HOME',
      '${HOME}',
      '~',
      '~/x',
      '*.sql',
      '`id`',
      "it's",
      '',
    ];
    expect(buildInvocation(config, command({ args }), posix()).args).toEqual(args);
  });

  it('expands nothing in the values it substitutes', () => {
    const odd = { ...config, user: '$& {port} $1', host: '$`' };
    expect(buildInvocation(odd, command({ args: ['{user}', '{host}'] }), posix()).args).toEqual([
      '$& {port} $1',
      '$`',
    ]);
  });

  it("fails before running when a placeholder's value is missing, naming it", () => {
    const error = thrown(() =>
      buildInvocation({ ...config, database: null }, command({ args: ['--db', '{database}'] }), posix()),
    );
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      message: 'The pre-connect command uses {database}, but the connection has no database',
      data: { phase: 'preConnect', placeholder: 'database' },
    });
    expect(
      thrown(() => buildInvocation({ ...config, user: null }, command({ args: ['-u={user}'] }), posix())),
    ).toMatchObject({ code: 'INVALID_INPUT', data: { phase: 'preConnect', placeholder: 'user' } });
    // A missing value is fine when no argument uses it.
    expect(() =>
      buildInvocation({ ...config, database: null }, command({ args: ['{host}'] }), posix()),
    ).not.toThrow();
  });

  it("falls back to the driver's default port", () => {
    const invocation = buildInvocation(
      { ...config, port: null },
      command({ args: ['--port', '{port}'] }),
      posix(),
    );
    expect(invocation.args).toEqual(['--port', '5432']);
    expect(invocation.dbEnv.SUITE_DB_PORT).toBe('5432');
    const error = thrown(() =>
      buildInvocation({ ...config, port: null }, command({ args: ['{port}'] }), {
        ...posix(),
        defaultPort: null,
      }),
    );
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      data: { phase: 'preConnect', placeholder: 'port' },
    });
  });

  it('expands nothing outside the arguments', () => {
    const invocation = buildInvocation(config, command({ env: { TARGET: '{host}' } }), posix());
    expect(invocation.env).toEqual({ TARGET: '{host}' });
  });
});

describe('buildInvocation: the program', () => {
  it('uses an absolute path as is', () => {
    expect(buildInvocation(config, command({ command: '/usr/bin/aws' }), posix()).program).toBe(
      '/usr/bin/aws',
    );
  });

  it('refuses a missing absolute path', () => {
    const error = thrown(() => buildInvocation(config, command({ command: '/nope/aws' }), posix()));
    expect(error).toMatchObject({
      code: 'TOOL_NOT_FOUND',
      message: '/nope/aws could not be found',
      data: { phase: 'preConnect' },
    });
    expect(error.hint).toBeTruthy();
  });

  it('finds a bare name on PATH, then in the extra folders', () => {
    expect(buildInvocation(config, command(), posix(['/bin/aws', '/opt/homebrew/bin/aws'])).program).toBe(
      '/bin/aws',
    );
    expect(buildInvocation(config, command(), posix(['/opt/homebrew/bin/aws'])).program).toBe(
      '/opt/homebrew/bin/aws',
    );
    expect(buildInvocation(config, command(), posix([`${HOME}/.local/bin/aws`])).program).toBe(
      `${HOME}/.local/bin/aws`,
    );
    expect(
      buildInvocation(config, command(), { ...posix(['/usr/local/bin/aws']), pathEnv: undefined }).program,
    ).toBe('/usr/local/bin/aws');
  });

  it('says a bare name could not be found, with a hint to enter the full path', () => {
    const error = thrown(() => buildInvocation(config, command(), posix([])));
    expect(error).toMatchObject({
      code: 'TOOL_NOT_FOUND',
      message: 'aws could not be found',
      hint: 'Enter the full path to the program.',
      data: { phase: 'preConnect' },
    });
  });

  it('never takes a program from a relative PATH entry', () => {
    const deps = { ...posix(['aws', 'bin/aws', '/usr/bin/aws']), pathEnv: '.:bin:/usr/bin' };
    expect(buildInvocation(config, command(), deps).program).toBe('/usr/bin/aws');
    const relativeOnly = { ...posix(['aws', 'bin/aws', '~/bin/aws']), pathEnv: '.:bin:~/bin' };
    expect(thrown(() => buildInvocation(config, command(), relativeOnly))).toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { phase: 'preConnect' },
    });
  });

  it('refuses what save refuses, for callers that skip it', () => {
    const error = thrown(() =>
      buildInvocation(config, command({ command: 'bin/aws' }), posix(['/usr/bin/bin/aws'])),
    );
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      data: { phase: 'preConnect', field: 'preConnect.command' },
    });
  });
});

describe('buildInvocation: Windows', () => {
  it('prefers .exe over .com', () => {
    const fs = ['C:\\tools\\az.com', 'C:\\tools\\az.exe'];
    expect(buildInvocation(config, command({ command: 'az' }), windows(fs)).program).toBe(
      'C:\\tools\\az.exe',
    );
    expect(buildInvocation(config, command({ command: 'az' }), windows(['C:\\bin\\az.com'])).program).toBe(
      'C:\\bin\\az.com',
    );
  });

  it('never takes a program from a relative or drive-relative PATH entry', () => {
    const files = ['az.exe', 'C:az.exe', 'bin\\az.exe', 'C:\\bin\\az.exe'];
    const deps = { ...windows(files), pathEnv: '.;C:;bin;C:\\bin' };
    expect(buildInvocation(config, command({ command: 'az' }), deps).program).toBe('C:\\bin\\az.exe');
    const relativeOnly = { ...windows(['az.exe', 'C:az.exe', 'bin\\az.exe']), pathEnv: '.;C:;bin' };
    expect(thrown(() => buildInvocation(config, command({ command: 'az' }), relativeOnly))).toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { phase: 'preConnect' },
    });
  });

  it('refuses a network path before touching the file system', () => {
    for (const patch of [
      { command: '\\\\attacker\\share\\az.exe' },
      { command: 'az', cwd: '\\\\attacker\\share' },
      { command: '\\\\?\\C:\\tools\\az.exe' },
    ]) {
      const touched: string[] = [];
      const deps = { ...windows([]), fs: fakeFs(['C:\\tools\\az.exe'], ['C:\\Users\\ada'], touched) };
      expect(
        thrown(() => buildInvocation(config, command(patch), deps)),
        JSON.stringify(patch),
      ).toMatchObject({
        code: 'INVALID_INPUT',
        data: { phase: 'preConnect' },
      });
      expect(touched, JSON.stringify(patch)).toEqual([]);
    }
  });

  it('never searches the macOS and Linux extra folders', () => {
    const extra = ['\\opt\\homebrew\\bin\\az.exe', 'C:\\Users\\ada\\.local\\bin\\az.exe'];
    const error = thrown(() => buildInvocation(config, command({ command: 'az' }), windows(extra)));
    expect(error).toMatchObject({ code: 'TOOL_NOT_FOUND' });
  });

  it('refuses a bare name that only resolves to a batch file', () => {
    const error = thrown(() =>
      buildInvocation(config, command({ command: 'az' }), windows(['C:\\bin\\az.cmd'])),
    );
    expect(error).toMatchObject({
      code: 'UNSUPPORTED',
      message:
        "az resolves to az.cmd, a batch file, which can't run safely without a shell; point Command at the program it starts",
      data: { phase: 'preConnect', reason: 'batchFile' },
    });
    expect(
      thrown(() => buildInvocation(config, command({ command: 'run' }), windows(['C:\\tools\\run.bat']))),
    ).toMatchObject({ code: 'UNSUPPORTED', data: { phase: 'preConnect', reason: 'batchFile' } });
  });

  it('refuses a batch file named directly, whatever its case', () => {
    for (const name of ['x.cmd', 'X.BAT', 'C:\\tools\\x.Cmd', 'C:\\tools\\x.bat.'])
      expect(
        thrown(() =>
          buildInvocation(config, command({ command: name }), windows(['C:\\tools\\x.cmd', name])),
        ),
        name,
      ).toMatchObject({ code: 'UNSUPPORTED', data: { phase: 'preConnect', reason: 'batchFile' } });
  });

  it('points a PowerShell script at powershell.exe -File', () => {
    const bare = thrown(() =>
      buildInvocation(config, command({ command: 'login' }), windows(['C:\\tools\\login.ps1'])),
    );
    expect(bare).toMatchObject({ code: 'TOOL_NOT_FOUND', data: { phase: 'preConnect' } });
    expect(bare.hint).toContain('powershell.exe -File C:\\tools\\login.ps1');
    const direct = thrown(() =>
      buildInvocation(
        config,
        command({ command: 'C:\\tools\\login.ps1' }),
        windows(['C:\\tools\\login.ps1']),
      ),
    );
    expect(direct).toMatchObject({ code: 'TOOL_NOT_FOUND', data: { phase: 'preConnect' } });
    expect(direct.hint).toContain('powershell.exe -File C:\\tools\\login.ps1');
  });

  it('runs only .exe and .com files named directly', () => {
    expect(
      buildInvocation(config, command({ command: 'C:\\tools\\az.EXE' }), windows(['C:\\tools\\az.EXE']))
        .program,
    ).toBe('C:\\tools\\az.EXE');
    expect(
      thrown(() =>
        buildInvocation(config, command({ command: 'C:\\tools\\az' }), windows(['C:\\tools\\az'])),
      ),
    ).toMatchObject({ code: 'TOOL_NOT_FOUND', data: { phase: 'preConnect' } });
  });
});

describe('buildInvocation: folder and environment', () => {
  it('runs in the home folder by default, or in an existing absolute folder', () => {
    expect(buildInvocation(config, command(), posix()).cwd).toBe(HOME);
    expect(buildInvocation(config, command({ cwd: '/srv/app' }), posix(undefined, ['/srv/app'])).cwd).toBe(
      '/srv/app',
    );
  });

  it('refuses a folder that does not exist, naming it', () => {
    const error = thrown(() => buildInvocation(config, command({ cwd: '/srv/gone' }), posix()));
    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      data: { phase: 'preConnect', field: 'preConnect.cwd' },
    });
    expect(error.message).toContain('/srv/gone');
  });

  it("keeps the user's variables as configured and adds SUITE_DB_* from the configured values", () => {
    const invocation = buildInvocation(
      config,
      command({ env: { AWS_PROFILE: 'dev', AWS_REGION: 'eu-west-1' } }),
      posix(),
    );
    expect(invocation.env).toEqual({ AWS_PROFILE: 'dev', AWS_REGION: 'eu-west-1' });
    expect(invocation.dbEnv).toEqual({
      SUITE_DB_ENGINE: 'postgres',
      SUITE_DB_HOST: 'db.example.com',
      SUITE_DB_PORT: '5432',
      SUITE_DB_USER: 'ada',
      SUITE_DB_NAME: 'app',
    });
  });

  it('omits SUITE_DB_* variables that have no value', () => {
    const sqlite = { engine: 'sqlite' as const, host: null, port: null, user: null, database: null };
    expect(buildInvocation(sqlite, command(), { ...posix(), defaultPort: null }).dbEnv).toEqual({
      SUITE_DB_ENGINE: 'sqlite',
    });
  });

  it('appends the extra folders to the PATH on macOS and Linux, once each', () => {
    const extra = GUI_EXTRA_DIRS(HOME);
    expect(extra).toEqual(['/opt/homebrew/bin', '/usr/local/bin', `${HOME}/.local/bin`]);
    expect(buildInvocation(config, command(), posix()).pathEnv).toBe(
      ['/usr/bin', '/bin', ...extra].join(':'),
    );
    const linux = { ...posix(), platform: 'linux' as NodeJS.Platform, pathEnv: '/usr/local/bin::/usr/bin' };
    expect(buildInvocation(config, command(), linux).pathEnv).toBe(
      ['/usr/local/bin', '/usr/bin', '/opt/homebrew/bin', `${HOME}/.local/bin`].join(':'),
    );
    const noPath = { ...posix(['/opt/homebrew/bin/aws']), pathEnv: undefined };
    expect(buildInvocation(config, command(), noPath).pathEnv).toBe(extra.join(':'));
  });

  it("drops PATH entries that aren't absolute, so helpers never resolve against the folder", () => {
    const deps = { ...posix(), platform: 'linux' as NodeJS.Platform, pathEnv: '.:bin:/usr/bin::~/bin:/bin' };
    expect(buildInvocation(config, command(), deps).pathEnv).toBe(
      ['/usr/bin', '/bin', ...GUI_EXTRA_DIRS(HOME)].join(':'),
    );
    const win = {
      ...windows(['C:\\bin\\az.exe']),
      pathEnv: '.;C:;bin;\\x;C:\\bin;D:/tools;\\\\srv\\share\\bin;"C:\\Program Files\\x"',
    };
    expect(buildInvocation(config, command({ command: 'az' }), win).pathEnv).toBe(
      'C:\\bin;D:/tools;C:\\Program Files\\x',
    );
  });

  it('leaves the Windows PATH without the extra folders', () => {
    const invocation = buildInvocation(config, command({ command: 'az' }), windows(['C:\\tools\\az.exe']));
    expect(invocation.pathEnv).toBe('C:\\tools;C:\\bin');
  });

  it('turns the timeout into milliseconds and keeps the output mode', () => {
    const invocation = buildInvocation(
      config,
      command({ timeoutSeconds: 120, output: 'credentials' }),
      posix(),
    );
    expect(invocation.timeoutMs).toBe(120_000);
    expect(invocation.output).toBe('credentials');
  });
});

describe('invocationEnvironment', () => {
  const invocation = (env: Record<string, string>): Invocation => ({
    program: '/usr/bin/aws',
    args: [],
    env,
    dbEnv: { SUITE_DB_HOST: 'db.example.com', SUITE_DB_PORT: '5432' },
    pathEnv: '/usr/bin',
    cwd: HOME,
    output: 'none',
    timeoutMs: 30_000,
  });

  it("is the user's variables with SUITE_DB_* winning", () => {
    expect(
      invocationEnvironment(invocation({ AWS_PROFILE: 'dev', SUITE_DB_HOST: 'spoofed' }), 'linux'),
    ).toEqual({
      AWS_PROFILE: 'dev',
      SUITE_DB_HOST: 'db.example.com',
      SUITE_DB_PORT: '5432',
    });
  });

  it('replaces a user variable equal ignoring case on Windows only', () => {
    const cased = invocation({ suite_db_host: 'spoofed', Suite_Db_Port: '1', AWS_PROFILE: 'dev' });
    expect(invocationEnvironment(cased, 'win32')).toEqual({
      AWS_PROFILE: 'dev',
      SUITE_DB_HOST: 'db.example.com',
      SUITE_DB_PORT: '5432',
    });
    expect(invocationEnvironment(cased, 'darwin')).toEqual({
      suite_db_host: 'spoofed',
      Suite_Db_Port: '1',
      AWS_PROFILE: 'dev',
      SUITE_DB_HOST: 'db.example.com',
      SUITE_DB_PORT: '5432',
    });
  });
});

describe('invocationHash', () => {
  const base: Invocation = {
    program: '/usr/bin/aws',
    args: ['rds', 'generate-db-auth-token'],
    env: { AWS_PROFILE: 'dev' },
    dbEnv: { SUITE_DB_HOST: 'db.example.com' },
    pathEnv: '/usr/bin',
    cwd: HOME,
    output: 'password',
    timeoutMs: 30_000,
  };
  const hash = invocationHash(base);

  it('is a SHA-256 hex digest, stable for the same invocation', () => {
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(invocationHash({ ...base, args: [...base.args], env: { ...base.env } })).toBe(hash);
  });

  it('changes with the program, any argument, any variable, the folder or the output mode', () => {
    const variants: Partial<Invocation>[] = [
      { program: '/opt/homebrew/bin/aws' },
      { args: ['rds', 'generate-db-auth-token', '--debug'] },
      { args: ['rds generate-db-auth-token'] },
      { args: ['generate-db-auth-token', 'rds'] },
      { env: { AWS_PROFILE: 'prod' } },
      { env: { AWS_PROFILE: 'dev', AWS_REGION: 'eu-west-1' } },
      { env: {} },
      { dbEnv: { SUITE_DB_HOST: 'other.example.com' } },
      { cwd: '/srv' },
      { output: 'credentials' },
      { output: 'none' },
    ];
    for (const variant of variants)
      expect(invocationHash({ ...base, ...variant }), JSON.stringify(variant)).not.toBe(hash);
  });

  it('ignores the timeout, the PATH and the order of variables', () => {
    expect(invocationHash({ ...base, timeoutMs: 300_000 })).toBe(hash);
    expect(invocationHash({ ...base, pathEnv: '/usr/bin:/opt/homebrew/bin' })).toBe(hash);
    const two = { ...base, env: { B: '2', A: '1' } };
    expect(invocationHash(two)).toBe(invocationHash({ ...base, env: { A: '1', B: '2' } }));
  });

  it('hashes what runs: a SUITE_DB_* variable wins over a same-named user variable', () => {
    const shadowed = { ...base, env: { ...base.env, SUITE_DB_HOST: 'spoofed' } };
    expect(invocationHash(shadowed, 'linux')).toBe(invocationHash(base, 'linux'));
    // Windows names ignore case, so a differently cased user variable is shadowed there too.
    const cased = { ...base, env: { ...base.env, suite_db_host: 'spoofed' } };
    expect(invocationHash(cased, 'win32')).toBe(invocationHash(base, 'win32'));
    expect(invocationHash(cased, 'linux')).not.toBe(invocationHash(base, 'linux'));
  });

  it('changes when the configured destination or the timeout-free command changes, through buildInvocation', () => {
    const build = (patch: Partial<PreConnectCommand>, cfg = config) =>
      invocationHash(
        buildInvocation(
          cfg,
          command(patch),
          posix(['/usr/bin/aws', '/opt/homebrew/bin/aws'], [HOME, '/srv']),
        ),
      );
    const original = build({ args: ['--port', '{port}'] });
    expect(build({ args: ['--port', '{port}'], timeoutSeconds: 300 })).toBe(original);
    expect(build({ args: ['--port', '{port}'] }, { ...config, port: 6543 })).not.toBe(original);
    expect(build({ args: ['--port', '{port}'] }, { ...config, host: 'other' })).not.toBe(original);
    expect(build({ args: ['--port', '{port}'], cwd: '/srv' })).not.toBe(original);
    expect(build({ args: ['--port', '{port}'], command: '/opt/homebrew/bin/aws' })).not.toBe(original);
  });
});
