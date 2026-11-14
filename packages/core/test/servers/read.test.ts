import type { SshExecResult, SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import { runRead, runReadOutput } from '#core/servers/read';
import { readOutput, refuseCut, runRemote } from '#core/servers/remote';

// The shared runners and a read the session cut at its cap (SshExecResult.truncated): refused by default, so no frame
// the cut shortened is ever parsed as a whole one; reported, as its whole lines, to a reader that can use them.

const answering = (result: SshExecResult): SshSession => ({
  exec: () => Promise.resolve(result),
  spawn: () => Promise.reject(new Error('no')),
  close: () => Promise.resolve(),
});
const OPTIONS = { name: 'audit', timeoutMs: 5_000, maxOutputBytes: 16 };
/** `port 3306` cut to `port 33`. */
const CUT: SshExecResult = {
  stdout: 'port 22\nport 33',
  stderr: '\n[output truncated]',
  code: 0,
  truncated: true,
};

describe('a read the session cut', () => {
  it('keeps only its whole lines, and leaves a read it didn’t cut as it is', () => {
    expect(readOutput(CUT)).toEqual({ stdout: 'port 22\n', truncated: true });
    expect(readOutput({ ...CUT, stdout: 'port 33' })).toEqual({ stdout: '', truncated: true });
    // A fake's result without the flag reads as whole, as before it.
    expect(readOutput({ stdout: 'port 22\nport 3306', stderr: '', code: 0 })).toEqual({
      stdout: 'port 22\nport 3306',
      truncated: false,
    });
  });

  it('is refused by runRemote and runRead with TOOL_FAILED, naming the read and never what came', async () => {
    const remote = await runRemote(answering(CUT), 'true', 'read the logs').catch(
      (caught: unknown) => caught,
    );
    expect(remote).toMatchObject({
      code: 'TOOL_FAILED',
      message: 'Could not read the logs on the server: the server’s answer was longer than the read takes.',
    });
    const read = await runRead(answering(CUT), 'true', OPTIONS).catch((caught: unknown) => caught);
    expect(read).toMatchObject({
      code: 'TOOL_FAILED',
      message: 'Could not audit the server: the server’s answer was longer than the read takes.',
    });
    for (const error of [remote, read]) expect(JSON.stringify(error)).not.toContain('port');
    await expect(runRemote(answering({ ...CUT, truncated: false }), 'true', 'x')).resolves.toBe(
      'port 22\nport 33',
    );
    expect(() => refuseCut({ truncated: false }, 'Could not x')).not.toThrow();
  });

  it('is reported by runReadOutput as its whole lines, for a reader that reads less or makes do', async () => {
    await expect(runReadOutput(answering(CUT), 'true', OPTIONS)).resolves.toEqual({
      stdout: 'port 22\n',
      truncated: true,
    });
  });
});
