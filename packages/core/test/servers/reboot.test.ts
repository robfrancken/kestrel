import type { SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import {
  BOOT_READ_HEADER,
  readBoot,
  REBOOT_TIMING,
  waitForReboot,
  type BootRead,
} from '#core/servers/reboot';

// Monitor applet design §4.9, MON-33 (WP 16.18): once a reboot's job scheduled it, wait for the Server to go down and
// come back, then check the kernel the plan named and the watched services. A fake clock and a scripted Server: each
// read answers what the Server would say at that moment.

const AT = 60_000; // the shutdown fires a minute after the wait starts
const OLD = 'boot-1';
const NEW = 'boot-2';
const UNITS = ['nginx.service', 'php8.3-fpm.service'];

const up = (
  bootId: string,
  kernel: string,
  states: string[] = ['active', 'active'],
  scheduled = false,
): BootRead => ({
  bootId,
  kernel,
  scheduled,
  units: new Map(UNITS.map((unit, i) => [unit, states[i] ?? 'active'])),
});

/** A wait on a fake clock; `server(t)` is what a read at time t gets (null: unreachable). */
function run(server: (t: number) => BootRead | null, kernel: string | null = '6.8.0-50-generic') {
  let t = 0;
  const states: string[] = [];
  const reads: number[] = [];
  const result = waitForReboot(
    {
      read: () => {
        reads.push(t);
        return Promise.resolve(server(t));
      },
      sleep: (ms) => {
        t += ms;
        return Promise.resolve();
      },
      now: () => t,
      onState: (state) => states.push(state),
    },
    { at: AT, kernel, units: UNITS },
  );
  return { result, states, reads, elapsed: () => t };
}

describe('waiting for a reboot', () => {
  it('follows the Server down and back, then finds the kernel it named and the services running', async () => {
    const r = run((t) =>
      t < AT + 5_000
        ? up(OLD, '6.8.0-49-generic', undefined, t < AT)
        : t < AT + 90_000
          ? null
          : up(NEW, '6.8.0-50-generic'),
    );
    expect(await r.result).toEqual({ state: 'done', kernel: '6.8.0-50-generic', servicesDown: [] });
    expect(r.states).toEqual(['goingDown', 'returning', 'verifying']);
    // It polls every 10 s.
    expect(r.reads.slice(0, 3)).toEqual([0, REBOOT_TIMING.pollMs, 2 * REBOOT_TIMING.pollMs]);
  });

  it('counts a Server back on another boot even when no poll saw it down', async () => {
    const r = run((t) =>
      t < AT + 15_000 ? up(OLD, '6.8.0-49-generic', undefined, t < AT) : up(NEW, '6.8.0-50-generic'),
    );
    expect(await r.result).toMatchObject({ state: 'done' });
    expect(r.states).toEqual(['goingDown', 'returning', 'verifying']);
  });

  it('says it didn’t come back after 10 minutes down', async () => {
    const r = run((t) => (t < AT + 5_000 ? up(OLD, '6.8.0-49-generic', undefined, t < AT) : null));
    expect(await r.result).toEqual({ state: 'notBack', kernel: null, servicesDown: [] });
    expect(r.elapsed()).toBeGreaterThanOrEqual(AT + REBOOT_TIMING.backMs);
    expect(r.elapsed()).toBeLessThan(AT + REBOOT_TIMING.backMs + 2 * REBOOT_TIMING.pollMs);
  });

  it('says it didn’t come back when it never went down within 3 minutes of the shutdown', async () => {
    // Past the minute the scheduled file is gone (the shutdown began), so this is no cancel.
    const r = run((t) => up(OLD, '6.8.0-49-generic', undefined, t < AT));
    expect(await r.result).toEqual({ state: 'notBack', kernel: null, servicesDown: [] });
    expect(r.elapsed()).toBeGreaterThanOrEqual(AT + REBOOT_TIMING.downMs);
    expect(r.states).toEqual(['goingDown']);
  });

  it('says it was cancelled when the shutdown is no longer scheduled within its minute', async () => {
    const r = run((t) => up(OLD, '6.8.0-49-generic', undefined, t < 20_000));
    expect(await r.result).toEqual({ state: 'cancelled', kernel: null, servicesDown: [] });
    // It never went down: within its minute it stays scheduled.
    expect(r.states).toEqual([]);
  });

  it('says the check failed for another kernel, or a watched service still down once things settle', async () => {
    const kernel = run((t) =>
      t < AT + 5_000 ? up(OLD, '6.8.0-49-generic', undefined, t < AT) : up(NEW, '6.8.0-49-generic'),
    );
    expect(await kernel.result).toEqual({
      state: 'checkFailed',
      kernel: '6.8.0-49-generic',
      servicesDown: [],
    });

    const service = run((t) =>
      t < AT + 5_000
        ? up(OLD, '6.8.0-49-generic', undefined, t < AT)
        : up(NEW, '6.8.0-50-generic', ['active', 'failed']),
    );
    expect(await service.result).toEqual({
      state: 'checkFailed',
      kernel: '6.8.0-50-generic',
      servicesDown: ['php8.3-fpm.service'],
    });

    // A service still starting just after the boot gets up to a minute.
    let back = 0;
    const slow = run((t) => {
      if (t < AT + 5_000) return up(OLD, '6.8.0-49-generic', undefined, t < AT);
      back ||= t;
      return up(NEW, '6.8.0-50-generic', ['active', t - back < 30_000 ? 'activating' : 'active']);
    });
    expect(await slow.result).toMatchObject({ state: 'done' });
  });
});

describe('reading the boot', () => {
  it('reads the boot id, the kernel, a scheduled shutdown and each unit’s state, as the SSH user', async () => {
    let script = '';
    const session = {
      exec: (command: string) => {
        script = command.slice("bash -c '".length, -1).replace(/'\\''/g, "'");
        const marker = /K='([0-9a-f]{32})'/.exec(script)?.[1] ?? '';
        const say = (...fields: string[]) => `\u001e${marker}\u001f${fields.join('\u001f')}\n`;
        return Promise.resolve({
          stdout: [
            say('boot', '0f6a4f0e-3c4e-4b0f-9d55-1d3f6b2a9e10'),
            say('kernel', '6.8.0-50-generic'),
            say('scheduled', 'no'),
            say('unit', 'nginx.service', 'active'),
            say('unit', 'php8.3-fpm.service', 'failed'),
          ].join(''),
          stderr: '',
          code: 0,
        });
      },
    } as unknown as SshSession;
    expect(await readBoot(session, UNITS)).toEqual({
      bootId: '0f6a4f0e-3c4e-4b0f-9d55-1d3f6b2a9e10',
      kernel: '6.8.0-50-generic',
      scheduled: false,
      units: new Map([
        ['nginx.service', 'active'],
        ['php8.3-fpm.service', 'failed'],
      ]),
    });
    expect(script.startsWith(BOOT_READ_HEADER)).toBe(true);
    expect(script).toContain("U=('nginx.service' 'php8.3-fpm.service')");
    expect(script).not.toContain('sudo');
    await expect(readBoot(session, ['-x.service'])).rejects.toThrow();
  });
});
