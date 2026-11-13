import { describe, expect, it } from 'vitest';

import { healthSample } from '../health';
import { health } from './fakes';

// Monitor applet design §4.4 "Health": gauges as they are, rates from the change since the last read, none after a
// reboot.

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);

describe('monitor health samples', () => {
  it('has no rates on the first read, and turns counters into rates on the next', () => {
    const first = healthSample(health({ serverTime: T0 }), null);
    expect(first.values.map((v) => v.metric)).not.toContain('cpu.busy');
    expect(first.latest).toEqual({ cpuPct: null, memPct: 50, diskPctMax: 40, load1: 0.4 });

    const next = healthSample(
      health({
        serverTime: T0 + 60_000,
        uptimeSeconds: 1060,
        cpu: { busy: 400, iowait: 31, steal: 10, total: 2000 },
        net: [{ name: 'eth0', rx: 6000, tx: 600 }],
        io: { read: 120, write: 60 },
      }),
      { ...first.counters, net: [{ name: 'eth0', rx: 0, tx: 0 }], io: { read: 0, write: 0 } },
    );
    const value = (metric: string, series: string | null = null) =>
      next.values.find((v) => v.metric === metric && v.series === series)?.value;
    expect(value('cpu.busy')).toBe(30);
    expect(value('cpu.iowait')).toBe(3);
    expect(value('cpu.steal')).toBe(1);
    expect(value('net.rx', 'eth0')).toBe(100);
    expect(value('io.read')).toBe(1024);
    expect(value('disk.used', '/')).toBe(40);
    expect(next.latest.cpuPct).toBe(30);
  });

  it('gives no rates after a reboot (uptime went down), and says so', () => {
    const first = healthSample(health({ serverTime: T0, uptimeSeconds: 5000 }), null);
    const next = healthSample(
      health({
        serverTime: T0 + 60_000,
        uptimeSeconds: 30,
        cpu: { busy: 10, iowait: 0, steal: 0, total: 100 },
      }),
      first.counters,
    );
    expect(next.rebooted).toBe(true);
    expect(next.values.map((v) => v.metric)).not.toContain('cpu.busy');
    expect(next.values.map((v) => v.metric)).toContain('mem.used');
  });
});
