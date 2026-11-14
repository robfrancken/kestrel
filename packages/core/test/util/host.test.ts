import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import {
  cancelSignal,
  coreTempDir,
  createHostProcesses,
  detectSandbox,
  FLATPAK_SPAWN,
  flatpakAppId,
  hostCommand,
  hostPathFrom,
  LINUX_DEFAULT_PATH,
  sandboxView,
  type Sandbox,
} from '#core/util/host';

// WP 5.21: from a Flatpak, every program the core starts runs on the host through `flatpak-spawn --host`, with the
// same arguments, its variables through a pipe and never argv. Natively nothing changes.

const FLATPAK_ENV = { FLATPAK_ID: 'io.github.acme.Tools', XDG_RUNTIME_DIR: '/run/user/1000' };

describe('detectSandbox', () => {
  const info = (file: string) => file === '/.flatpak-info';

  it('is a Flatpak only with FLATPAK_ID and /.flatpak-info, on Linux', () => {
    expect(detectSandbox(FLATPAK_ENV, info, 'linux')).toBe('flatpak');
    expect(detectSandbox({}, info, 'linux')).toBe('none');
    expect(detectSandbox(FLATPAK_ENV, () => false, 'linux')).toBe('none');
    expect(detectSandbox(FLATPAK_ENV, info, 'darwin')).toBe('none');
  });

  it('ignores a FLATPAK_ID that is not an app id', () => {
    expect(detectSandbox({ FLATPAK_ID: '../../etc' }, info, 'linux')).toBe('none');
    expect(flatpakAppId({ FLATPAK_ID: 'org.example' })).toBeNull();
    expect(flatpakAppId({ FLATPAK_ID: 'org.example.App' })).toBe('org.example.App');
  });
});

describe('hostCommand', () => {
  const base = {
    PATH: '/usr/bin:/bin',
    HOME: '/home/u',
    DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus',
  };

  it('runs the program on the host with its arguments unchanged, after flatpak-spawn’s own options', () => {
    const host = hostCommand(
      '/usr/bin/pg_dump',
      ['-Fc', '--file=/home/u/out.dump'],
      { cwd: '/home/u' },
      3,
      base,
    );
    expect(host.command).toBe(FLATPAK_SPAWN);
    expect(host.args.slice(0, 3)).toEqual(['--host', '--watch-bus', '--directory=/home/u']);
    expect(host.args.slice(-3)).toEqual(['/usr/bin/pg_dump', '-Fc', '--file=/home/u/out.dump']);
    expect(host.envPayload).toBeNull();
    expect(host.args).not.toContain('--env-fd=3');
  });

  it('sends the variables it sets through the pipe, never as an argument', () => {
    const host = hostCommand(
      '/usr/bin/pg_dump',
      [],
      { env: { ...base, PGPASSWORD: 's3cret', LC_ALL: 'C' } },
      3,
      base,
    );
    expect(host.args.some((arg) => arg.includes('s3cret'))).toBe(false);
    expect(host.args).toContain('--env-fd=3');
    expect(host.envPayload).toBe('PGPASSWORD=s3cret\0LC_ALL=C\0');
  });

  it('removes the inherited secrets on the host, unless the program is given one', () => {
    const plain = hostCommand('/usr/bin/mysqldump', [], { env: { ...base } }, 3, base);
    expect(plain.args).toEqual(
      expect.arrayContaining(['--unset-env=PGPASSWORD', '--unset-env=PGPASSFILE', '--unset-env=MYSQL_PWD']),
    );
    const given = hostCommand('/usr/bin/mysqldump', [], { env: { ...base, MYSQL_PWD: 'x' } }, 3, base);
    expect(given.args).not.toContain('--unset-env=MYSQL_PWD');
    expect(given.args).toContain('--unset-env=PGPASSWORD');
  });

  it('unsets what the program’s environment drops from the core’s', () => {
    const host = hostCommand('/usr/bin/git', [], { env: { ...base, HOME: undefined } }, 3, base);
    expect(host.args).toContain('--unset-env=HOME');
    expect(host.envPayload).toBeNull();
  });

  it('never takes a program that would read as one of flatpak-spawn’s options', () => {
    expect(() => hostCommand('--sandbox', [], {}, 3, base)).toThrow();
    expect(() => hostCommand('-v', [], {}, 3, base)).toThrow();
    expect(() => hostCommand('', [], {}, 3, base)).toThrow();
  });

  it('refuses a variable flatpak-spawn would misread', () => {
    expect(() => hostCommand('/usr/bin/env', [], { env: { ...base, A: 'x\0B=y' } }, 3, base)).toThrow();
  });

  it('passes an argument that looks like an option through to the program', () => {
    const host = hostCommand('git', ['--host', '--sandbox'], {}, 3, base);
    expect(host.args.slice(-3)).toEqual(['git', '--host', '--sandbox']);
  });
});

describe('sandboxView', () => {
  it('finds the host’s own folders under /run/host, and the home folder where it is', () => {
    expect(sandboxView('/usr/bin/pg_dump', 'flatpak')).toBe('/run/host/usr/bin/pg_dump');
    expect(sandboxView('/bin/sh', 'flatpak')).toBe('/run/host/bin/sh');
    expect(sandboxView('/usr/local/bin/php', 'flatpak')).toBe('/run/host/usr/local/bin/php');
    expect(sandboxView('/home/u/.local/bin/aws', 'flatpak')).toBe('/home/u/.local/bin/aws');
    expect(sandboxView('/usrx/bin/a', 'flatpak')).toBe('/usrx/bin/a');
    expect(sandboxView('/usr/bin/../../etc/x', 'flatpak')).toBe('/usr/bin/../../etc/x');
  });

  it('changes nothing outside a sandbox', () => {
    expect(sandboxView('/usr/bin/pg_dump', 'none')).toBe('/usr/bin/pg_dump');
  });
});

describe('cancelSignal', () => {
  it('is SIGINT in a Flatpak, which flatpak-spawn passes to the host program’s whole group', () => {
    expect(cancelSignal('flatpak')).toBe('SIGINT');
    expect(cancelSignal('none')).toBe('SIGTERM');
  });
});

describe('coreTempDir', () => {
  it('is the app’s runtime folder in a Flatpak, which the host sees at the same path', () => {
    expect(coreTempDir({ sandbox: 'flatpak', env: FLATPAK_ENV, tmpdir: '/tmp', pid: 42 })).toBe(
      '/run/user/1000/app/io.github.acme.Tools/suite-42',
    );
  });

  it('is the temp folder otherwise, or without a runtime folder', () => {
    expect(coreTempDir({ sandbox: 'none', env: FLATPAK_ENV, tmpdir: '/tmp', pid: 42 })).toBe('/tmp/suite-42');
    expect(
      coreTempDir({
        sandbox: 'flatpak',
        env: { FLATPAK_ID: 'io.github.acme.Tools' },
        tmpdir: '/tmp',
        pid: 42,
      }),
    ).toBe('/tmp/suite-42');
  });
});

describe('hostPathFrom', () => {
  it('keeps the absolute folders, each once', () => {
    expect(hostPathFrom('/home/u/.cargo/bin:/usr/bin:relative:/usr/bin\n')).toBe(
      '/home/u/.cargo/bin:/usr/bin',
    );
  });

  it('falls back to the Linux default', () => {
    expect(hostPathFrom(null)).toBe(LINUX_DEFAULT_PATH);
    expect(hostPathFrom('')).toBe(LINUX_DEFAULT_PATH);
  });
});

function fakeChild(extraPipes = 0) {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdio: [
      new PassThrough(),
      new PassThrough(),
      new PassThrough(),
      ...Array.from({ length: extraPipes }, () => new PassThrough()),
    ],
  });
  return child;
}

const read = async (stream: PassThrough): Promise<string> => {
  let text = '';
  for await (const chunk of stream) text += String(chunk);
  return text;
};

describe('createHostProcesses', () => {
  const base = { PATH: '/usr/bin', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/bus', PGPASSWORD: 'inherited' };
  const make = (sandbox: Sandbox) => {
    const child = fakeChild(1);
    const spawn = vi.fn(() => child);
    const execFile = vi.fn(() => child);
    const processes = createHostProcesses({
      sandbox: () => sandbox,
      spawn: spawn as never,
      execFile: execFile as never,
      base: () => base,
    });
    return { processes, spawn, execFile, child };
  };

  it('is node’s own spawn outside a sandbox', () => {
    const { processes, spawn } = make('none');
    processes.spawn('/usr/bin/pg_dump', ['-Fc'], { cwd: '/home/u' });
    expect(spawn).toHaveBeenCalledWith('/usr/bin/pg_dump', ['-Fc'], { cwd: '/home/u' });
  });

  it('writes the variables to the extra pipe it adds after the caller’s stdio', async () => {
    const { processes, spawn, child } = make('flatpak');
    processes.spawn('/usr/bin/pg_restore', ['-d', 'shop'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...base, PGPASSWORD: 's3cret' },
      detached: true,
    });
    const [command, args, options] = spawn.mock.calls[0] as unknown as [
      string,
      string[],
      Record<string, unknown>,
    ];
    expect(command).toBe(FLATPAK_SPAWN);
    expect(args).toContain('--env-fd=3');
    expect(args.join(' ')).not.toContain('s3cret');
    expect(options['stdio']).toEqual(['pipe', 'pipe', 'ignore', 'pipe']);
    expect(options['detached']).toBe(true);
    // flatpak-spawn's own environment carries no secret.
    expect((options['env'] as Record<string, string>)['PGPASSWORD']).toBeUndefined();
    expect(await read(child.stdio[3]!)).toBe('PGPASSWORD=s3cret\0');
  });

  it('adds no pipe when the program needs no variable', () => {
    const { processes, spawn } = make('flatpak');
    processes.spawn('/usr/bin/git', ['status'], { stdio: 'ignore' });
    const options = (spawn.mock.calls[0] as unknown as [string, string[], Record<string, unknown>])[2];
    expect(options['stdio']).toBe('ignore');
  });

  it('never runs a host program through a shell', () => {
    const { processes } = make('flatpak');
    expect(() => processes.spawn('/usr/bin/git', [], { shell: true })).toThrow();
  });

  it('gives execFile’s variables on stdin, then closes it', async () => {
    const { processes, execFile, child } = make('flatpak');
    const callback = vi.fn();
    processes.execFile(
      '/usr/bin/ps',
      ['-p', '1'],
      { env: { ...base, LC_ALL: 'C' }, timeout: 5000 },
      callback,
    );
    const [command, args, options] = execFile.mock.calls[0] as unknown as [
      string,
      string[],
      Record<string, unknown>,
    ];
    expect(command).toBe(FLATPAK_SPAWN);
    expect(args).toContain('--env-fd=0');
    expect(options['timeout']).toBe(5000);
    expect(await read(child.stdin)).toBe('LC_ALL=C\0');
  });
});
