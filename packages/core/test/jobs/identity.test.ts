import { describe, expect, it } from 'vitest';

import {
  parsePs,
  parseTasklist,
  processIdentity,
  processIdentityNow,
  sameProcess,
} from '#core/jobs/identity';

// Local sites design §5.3: a recorded pid is re-adopted (or stopped) only while it is the same program, started within
// 2 s of the recorded time; anything else is someone else's process now.

describe('parsePs', () => {
  it("reads macOS's full program path and Linux's short name", () => {
    expect(parsePs('Wed Oct 21 14:03:11 2026     /opt/homebrew/Cellar/php/8.4.3/bin/php\n')).toEqual({
      program: '/opt/homebrew/Cellar/php/8.4.3/bin/php',
      startedAt: new Date(2026, 9, 21, 14, 3, 11),
    });
    expect(parsePs('Mon Feb  2 09:00:05 2026 node')).toEqual({
      program: 'node',
      startedAt: new Date(2026, 1, 2, 9, 0, 5),
    });
  });

  it('gives null for no output or output it cannot read', () => {
    expect(parsePs('')).toBeNull();
    expect(parsePs('garbage')).toBeNull();
  });
});

describe('parseTasklist', () => {
  it('reads the image name, and null when no task has the pid', () => {
    expect(parseTasklist('"php.exe","4242","Console","1","25,012 K"\r\n')).toBe('php.exe');
    expect(parseTasklist('INFO: No tasks are running which match the specified criteria.\r\n')).toBeNull();
  });
});

describe('sameProcess', () => {
  const recorded = { program: '/usr/local/bin/php', startedAt: '2026-10-21T12:00:00.000Z' };
  const at = (iso: string) => new Date(iso);

  it('matches the same program started within 2 s', () => {
    expect(
      sameProcess(recorded, { program: '/usr/local/bin/php', startedAt: at('2026-10-21T12:00:01.500Z') }),
    ).toBe(true);
  });

  it('refuses another program, a start more than 2 s away, a gone process and an unread program', () => {
    expect(sameProcess(recorded, { program: '/usr/bin/vim', startedAt: at('2026-10-21T12:00:00Z') })).toBe(
      false,
    );
    expect(
      sameProcess(recorded, { program: '/usr/local/bin/php', startedAt: at('2026-10-21T12:00:03Z') }),
    ).toBe(false);
    expect(sameProcess(recorded, null)).toBe(false);
    expect(
      sameProcess({ ...recorded, program: '' }, { program: '', startedAt: at('2026-10-21T12:00:00Z') }),
    ).toBe(false);
  });

  it('compares Windows image names without case or .exe', () => {
    expect(
      sameProcess(
        { program: 'PHP.EXE', startedAt: '2026-10-21T12:00:00.000Z' },
        { program: 'php.exe', startedAt: at('2026-10-21T12:00:00Z') },
      ),
    ).toBe(true);
  });
});

describe('processIdentity', () => {
  it('asks ps on macOS and Linux', async () => {
    const calls: string[][] = [];
    const identity = await processIdentity(4242, 'darwin', (command, args) => {
      calls.push([command, ...args]);
      return Promise.resolve('Wed Oct 21 14:03:11 2026 /usr/bin/php');
    });
    expect(calls).toEqual([['ps', '-o', 'lstart=,comm=', '-p', '4242']]);
    expect(identity?.program).toBe('/usr/bin/php');
  });

  it('asks tasklist, then PowerShell for the start time, on Windows', async () => {
    const calls: string[] = [];
    const identity = await processIdentity(4242, 'win32', (command) => {
      calls.push(command);
      return Promise.resolve(
        command.endsWith('tasklist.exe')
          ? '"php.exe","4242","Console","1","1 K"'
          : '2026-10-21T12:00:00.0000000Z\r\n',
      );
    });
    expect(calls).toEqual([
      expect.stringMatching(/\\System32\\tasklist\.exe$/),
      expect.stringMatching(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/),
    ]);
    expect(identity).toEqual({ program: 'php.exe', startedAt: new Date('2026-10-21T12:00:00Z') });
  });

  it('asks nothing for a pid that is not a positive integer', async () => {
    const asked: string[] = [];
    const run = (command: string) => {
      asked.push(command);
      return Promise.resolve(null);
    };
    expect(await processIdentity(1.5, 'win32', run)).toBeNull();
    expect(await processIdentity(-1, 'linux', run)).toBeNull();
    expect(asked).toEqual([]);
  });

  it('gives null when the process is gone', async () => {
    expect(await processIdentity(4242, 'linux', () => Promise.resolve(null))).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('reads this process', async () => {
    const identity = await processIdentity(process.pid, process.platform);
    expect(identity?.program).toMatch(/node/i);
    expect(identity!.startedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

// Quitting with sites.stopOnQuit (sites design §5.3): the core exits right after its close hooks, so a re-adopted
// process's identity is read before close returns.
describe('processIdentityNow', () => {
  it('asks the same commands as processIdentity, and waits for each', () => {
    const calls: string[] = [];
    const identity = processIdentityNow(4242, 'win32', (command) => {
      calls.push(command);
      return command.endsWith('tasklist.exe')
        ? '"php.exe","4242","Console","1","1 K"'
        : '2026-10-21T12:00:00.0000000Z\r\n';
    });
    expect(calls).toEqual([
      expect.stringMatching(/\\System32\\tasklist\.exe$/),
      expect.stringMatching(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/),
    ]);
    expect(identity).toEqual({ program: 'php.exe', startedAt: new Date('2026-10-21T12:00:00Z') });
    expect(processIdentityNow(4242, 'linux', () => null)).toBeNull();
    expect(processIdentityNow(-1, 'linux', () => 'Wed Oct 21 14:03:11 2026 /usr/bin/php')).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('reads this process', () => {
    const identity = processIdentityNow(process.pid, process.platform);
    expect(identity?.program).toMatch(/node/i);
    expect(identity!.startedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
