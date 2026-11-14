import { appendFileSync, chmodSync, rmSync } from 'node:fs';

import { fakeSql } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { verifyBinary } from '#core/external-drivers/launch';
import { alive, connect, hostedFake, hostedScripted, params, run, until } from './harness';

// WP 5.1 PR 6 (plan §3.2, acceptance 2; approval change 9): the host spawns the fake driver as a real process, shares
// it between sessions, survives every way the process can fail, and stops it. POSIX only: Windows goes through the
// same code with its own process group handling, checked by the dev run.

const posix = process.platform !== 'win32';
const lostWith = (reason: string): unknown =>
  expect.objectContaining({ code: 'CONNECTION_LOST', data: expect.objectContaining({ reason }) as unknown });

describe.runIf(posix)('the external driver host', () => {
  it('spawns nothing until the first connect, then shares one process between sessions', async () => {
    const hosted = await hostedFake();
    expect(hosted.host.pid()).toBeNull();
    expect(hosted.descriptor.info.engine).toBe('fake');
    expect(hosted.spawns()).toBe(0);
    const first = await connect(hosted);
    const pid = hosted.host.pid();
    expect(pid).not.toBeNull();
    await connect(hosted);
    expect(hosted.host.pid()).toBe(pid);
    expect(hosted.spawns()).toBe(1);
    expect(await run(first, 'SELECT 1')).toBeDefined();
  });

  it('a kill -9 mid-statement fails it with CONNECTION_LOST (crashed), and the next connect starts a new process', async () => {
    const hosted = await hostedFake();
    const session = await connect(hosted);
    const pid = hosted.host.pid()!;
    const running = run(session, fakeSql.sleep(30));
    await new Promise((resolve) => setTimeout(resolve, 100));
    process.kill(pid, 'SIGKILL');
    await expect(running).rejects.toEqual(lostWith('crashed'));
    expect(session.isAlive()).toBe(false);
    await connect(hosted);
    expect(hosted.host.pid()).not.toBe(pid);
    expect(hosted.spawns()).toBe(2);
  });

  // The back-off reads the host's clock, held still here: the three crashes and the refused start are one instant,
  // however long a busy machine takes over them, and the start goes ahead once the clock moves on (dev run
  // 2026-11-14). Scripted children crash as a SIGKILL ends a process; the kill -9 test crashes a real one.
  it('after 3 crashes within 60 s, the next start waits, and a connect says how long', async () => {
    let clock = 1_000_000;
    const hosted = hostedScripted({ now: () => clock }, (child) =>
      child.driver.on('session.execute', () => {
        child.crash();
        return undefined;
      }),
    );
    for (let i = 0; i < 3; i++) {
      const session = await connect(hosted);
      await expect(run(session, 'SELECT boom')).rejects.toEqual(lostWith('crashed'));
    }
    await expect(connect(hosted)).rejects.toMatchObject({
      code: 'CONNECTION_REFUSED',
      message: expect.stringMatching(/stopped unexpectedly\. It can start again in 1 s\./) as unknown,
    });
    expect(hosted.children).toHaveLength(3);
    clock += 1_000;
    await connect(hosted);
    expect(hosted.children).toHaveLength(4);
  });

  it('a handshake past its limit lists the driver unavailable (handshake)', async () => {
    const hosted = await hostedFake({ args: ['--slow-handshake'] }, { handshakeMs: 300 });
    await expect(connect(hosted)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { reason: 'handshake' },
    });
    expect(hosted.descriptor.info.unavailable).toMatchObject({ reason: 'handshake' });
    await until(() => hosted.host.pid() === null);
  });

  it('a line that isn’t protocol ends the process with CONNECTION_LOST (protocol)', async () => {
    const hosted = await hostedFake({ args: ['--garbage-after=1'] });
    const failed = await connect(hosted).catch((error: unknown) => error);
    expect(failed).toEqual(lostWith('protocol'));
    expect(hosted.logger.lines.some((line) => line.message.includes('broke the protocol'))).toBe(true);
    expect(hosted.host.pid()).toBeNull();
  });

  it('a binary changed after discovery never runs, and the driver is listed unavailable (integrity)', async () => {
    const hosted = await hostedFake();
    appendFileSync(hosted.binary, '\n// changed\n');
    await expect(connect(hosted)).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      data: { reason: 'integrity' },
    });
    expect(hosted.spawns()).toBe(0);
    expect(hosted.descriptor.info.unavailable).toMatchObject({ reason: 'integrity' });
  });

  it('stops the process once it has been idle', async () => {
    const hosted = await hostedFake({}, { idleMs: 200 });
    const session = await connect(hosted);
    const pid = hosted.host.pid()!;
    await session.close();
    await until(() => !alive(pid));
    expect(hosted.host.pid()).toBeNull();
  });

  it('stop() kills a driver that ignores stdin’s end within 4 s', async () => {
    const hosted = await hostedFake({ args: ['--ignore-stdin-end'] });
    await connect(hosted);
    const pid = hosted.host.pid()!;
    const started = Date.now();
    await hosted.host.stop();
    await until(() => !alive(pid), 4000);
    expect(Date.now() - started).toBeLessThan(4500);
  });

  // Review of #493, H2: killAll() is synchronous, for a core about to exit: no driver outlives it.
  it('killAll() kills a driver that ignores stdin’s end, without awaiting anything', async () => {
    const hosted = await hostedFake({ args: ['--ignore-stdin-end'] });
    await connect(hosted);
    const pid = hosted.host.pid()!;
    hosted.host.killAll();
    await until(() => !alive(pid), 1000);
  });

  // Review of #493, M1: each process keeps its own count of sessions and calls, so a crashed process's calls ending
  // late can't make the next process look idle. On scripted children and the test's own timers, so no slow start or
  // sleep races the idle limit (dev run 2026-11-14).
  it('a crashed process’s calls ending late don’t stop the next process as idle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const idleMs = 300;
      const hosted = hostedScripted({ idleMs });
      const first = await connect(hosted);
      // Unanswered, so in flight when its process crashes: waits for the driver to have it, not for a clock.
      const held = run(first, 'SELECT 1');
      const firstDriver = hosted.children[0]!.driver;
      while (!firstDriver.received.some((message) => message.method === 'session.execute'))
        await new Promise((resolve) => setImmediate(resolve));
      hosted.children[0]!.crash();
      await expect(held).rejects.toEqual(lostWith('crashed'));
      const second = await connect(hosted);
      const pid = hosted.host.pid();
      // Three times past the limit with its session open: the second process keeps running.
      await vi.advanceTimersByTimeAsync(idleMs * 3);
      expect(hosted.host.pid()).toBe(pid);
      expect(hosted.children).toHaveLength(2);
      // Once its session closes, the limit does stop it: the check above wasn't a timer that never runs.
      await second.close();
      await vi.advanceTimersByTimeAsync(idleMs);
      expect(hosted.host.pid()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  describe('robustness (approval change 9)', () => {
    it('a binary deleted, or made non-executable, after the check fails the start, and the core goes on', async () => {
      for (const spoil of [(file: string) => rmSync(file), (file: string) => chmodSync(file, 0o644)]) {
        let hosted: Awaited<ReturnType<typeof hostedFake>> | null = null;
        hosted = await hostedFake(
          {},
          {
            verify: async (launch) => {
              await verifyBinary(launch);
              spoil(hosted!.binary);
            },
          },
        );
        await expect(connect(hosted)).rejects.toEqual(lostWith('crashed'));
        expect(hosted.host.pid()).toBeNull();
      }
    });

    it('a kill -9 while the host writes a large statement is a crash, never an uncaught EPIPE', async () => {
      const hosted = await hostedFake();
      const session = await connect(hosted);
      const pid = hosted.host.pid()!;
      const big = `SELECT '${'x'.repeat(8 * 1024 * 1024)}'`;
      const writes = [run(session, big), run(session, big)];
      process.kill(pid, 'SIGKILL');
      for (const write of writes) await expect(write).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    });

    it('a driver that stops reading is a protocol violation once 32 MiB wait, and is stopped', async () => {
      const hosted = await hostedFake({ args: ['--stop-reading'] });
      const session = await connect(hosted);
      await new Promise((resolve) => setTimeout(resolve, 100));
      const big = `SELECT '${'x'.repeat(10 * 1024 * 1024)}'`;
      const results = await Promise.allSettled(Array.from({ length: 5 }, () => run(session, big)));
      // The write that passed the limit ends the connection; the session is then lost for the rest.
      expect(results.map((result) => result.status)).toEqual(Array(5).fill('rejected'));
      const reasons = results.map(
        (result) => (result as PromiseRejectedResult).reason as Record<string, unknown>,
      );
      expect(reasons.every((reason) => reason['code'] === 'CONNECTION_LOST')).toBe(true);
      expect(reasons.some((reason) => (reason['data'] as { reason?: string })?.reason === 'protocol')).toBe(
        true,
      );
      expect(hosted.logger.lines.some((line) => JSON.stringify(line).includes('stopped reading'))).toBe(true);
      await until(() => hosted.host.pid() === null);
    });

    it('session.open times out after connectTimeoutMs + 5 s; session.close gives up after 5 s', async () => {
      const slowOpen = await hostedFake({ args: ['--slow-open'] });
      const started = Date.now();
      await expect(
        slowOpen.descriptor.connect(params({ connectTimeoutMs: 100 }), new AbortController().signal),
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(5000);

      const slowClose = await hostedFake({ args: ['--slow-close'] });
      const session = await connect(slowClose);
      const closing = Date.now();
      await session.close();
      expect(Date.now() - closing).toBeGreaterThanOrEqual(4900);
      expect(Date.now() - closing).toBeLessThan(8000);
    }, 20_000);

    it('__proto__ keys in the driver’s answers leave Object.prototype alone, a record included', async () => {
      const before = Object.getOwnPropertyNames(Object.prototype).sort();
      const hosted = await hostedFake({ args: ['--proto-keys'] });
      await connect(hosted).catch(() => undefined);
      expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(before);
      expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    });

    it('a session claiming a feature its manifest doesn’t is a violation', async () => {
      const hosted = await hostedFake({ args: ['--extra-feature=processList'] });
      await expect(connect(hosted)).rejects.toEqual(lostWith('protocol'));
    });

    it('a driver answering a newer protocol minor fails the handshake; one answering 1.0 connects', async () => {
      const newer = await hostedFake({ args: ['--protocol=1.1'] });
      await expect(connect(newer)).rejects.toMatchObject({
        code: 'UNSUPPORTED',
        data: { reason: 'protocol' },
      });
      expect(newer.descriptor.info.unavailable).toMatchObject({ reason: 'protocol' });
      const same = await hostedFake({ args: ['--protocol=1.0'] });
      await expect(connect(same)).resolves.toBeDefined();
    });
  });
});
