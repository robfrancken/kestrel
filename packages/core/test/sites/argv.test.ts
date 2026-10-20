import { describe, expect, it } from 'vitest';

import { commandFor, fillArgv, fillEnv } from '#core/applets/sites/argv';

// Local sites design §3.1 and §5.6: placeholders, and `.cmd`/`.bat` shims through cmd.exe with quoted arguments.

describe('fillArgv', () => {
  const argv = ['{php}', '-S', '127.0.0.1:{port}', '-t', 'public'];

  it('fills {php} and {pm}, and {port} only when given', () => {
    expect(fillArgv(argv, { php: '/opt/homebrew/bin/php', pm: 'npm' })).toEqual([
      '/opt/homebrew/bin/php',
      '-S',
      '127.0.0.1:{port}',
      '-t',
      'public',
    ]);
    expect(fillArgv(argv, { php: 'php', pm: 'npm', port: 8201 })).toEqual([
      'php',
      '-S',
      '127.0.0.1:8201',
      '-t',
      'public',
    ]);
    expect(fillArgv(['{pm}', 'run', 'dev', '--port={port}'], { php: 'php', pm: 'pnpm', port: 8202 })).toEqual(
      ['pnpm', 'run', 'dev', '--port=8202'],
    );
  });

  it('fills {port} in the environment, and leaves other values as they are', () => {
    expect(fillEnv({ PORT: '{port}', PHP_CLI_SERVER_WORKERS: '4' }, 8203)).toEqual({
      PORT: '8203',
      PHP_CLI_SERVER_WORKERS: '4',
    });
  });
});

describe('commandFor', () => {
  it('runs a program directly on macOS and Linux, and an .exe directly on Windows', () => {
    expect(commandFor('/usr/bin/php', ['-S', '127.0.0.1:8200'], 'linux')).toEqual({
      command: '/usr/bin/php',
      args: ['-S', '127.0.0.1:8200'],
      verbatim: false,
    });
    expect(commandFor('C:\\php\\php.exe', ['artisan', 'serve'], 'win32')).toEqual({
      command: 'C:\\php\\php.exe',
      args: ['artisan', 'serve'],
      verbatim: false,
    });
  });

  it('runs a .cmd or .bat shim through cmd.exe /d /s /c, quoting each argument for cmd.exe', () => {
    const shim = commandFor(
      'C:\\Program Files\\nodejs\\npm.cmd',
      ['run', 'dev', '--', '--port', '8201', '--strictPort'],
      'win32',
    );
    // System32's own cmd.exe, by its full path.
    expect(shim.command).toMatch(/\\System32\\cmd\.exe$/);
    expect(shim).toMatchObject({
      args: ['/d', '/s', '/c', '""C:\\Program Files\\nodejs\\npm.cmd" run dev -- --port 8201 --strictPort"'],
      verbatim: true,
    });
    expect(commandFor('C:\\tools\\yarn.BAT', ['run', 'my script'], 'win32').args[3]).toBe(
      '""C:\\tools\\yarn.BAT" run "my script""',
    );
  });

  it.each(['a&b', 'a|b', 'a<b', 'a>b', 'a^b', '%PATH%', 'a!b', 'say "hi"', 'one\ntwo'])(
    'refuses %j as an argument to a shim (unsafeArgument)',
    (arg) => {
      expect(() => commandFor('C:\\nodejs\\npm.cmd', ['run', arg], 'win32')).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unsafeArgument' } }),
      );
    },
  );

  it('refuses a shim whose path cmd.exe would expand', () => {
    expect(() => commandFor('C:\\%USERPROFILE%\\npm.cmd', ['run'], 'win32')).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeArgument' } }),
    );
  });

  it('passes the same metacharacters straight to a program that is not a shim', () => {
    expect(commandFor('/usr/bin/php', ['-r', 'echo "a&b";'], 'darwin').args).toEqual(['-r', 'echo "a&b";']);
  });
});
