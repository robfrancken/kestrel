import type { MonitoredServer, MonitorSampleValue } from '@suite/contracts';

import type { HealthRead } from './seams';

// Monitor applet design §4.4 "Health": a read's gauges become samples as they are, and its counters (CPU jiffies,
// network bytes, disk sectors) become rates from the change since the last read. The first read has no rates, and
// neither has one after a reboot (uptime went down): the charts mark it instead.

/** The counters a rate needs from the read before. */
export interface HealthCounters {
  serverTime: number;
  uptimeSeconds: number | null;
  cpu: HealthRead['cpu'];
  net: HealthRead['net'];
  io: HealthRead['io'];
}

const pct = (part: number, whole: number): number => Math.min(100, Math.max(0, (part / whole) * 100));
const SECTOR = 512;

export function healthSample(
  read: HealthRead,
  previous: HealthCounters | null,
): {
  values: MonitorSampleValue[];
  counters: HealthCounters;
  rebooted: boolean;
  latest: MonitoredServer['latest'];
} {
  const values: MonitorSampleValue[] = [];
  const add = (
    metric: MonitorSampleValue['metric'],
    value: number | null,
    series: string | null = null,
  ): void => {
    if (value !== null && Number.isFinite(value)) values.push({ metric, series, value });
  };
  const rebooted =
    previous !== null &&
    previous.uptimeSeconds !== null &&
    read.uptimeSeconds !== null &&
    read.uptimeSeconds < previous.uptimeSeconds;
  const seconds = previous === null ? 0 : (read.serverTime - previous.serverTime) / 1000;
  const rates = previous !== null && !rebooted && seconds > 0;

  let cpuBusy: number | null = null;
  if (rates && read.cpu && previous.cpu) {
    const total = read.cpu.total - previous.cpu.total;
    if (total > 0) {
      cpuBusy = pct(read.cpu.busy - previous.cpu.busy, total);
      add('cpu.busy', cpuBusy);
      add('cpu.iowait', pct(read.cpu.iowait - previous.cpu.iowait, total));
      add('cpu.steal', pct(read.cpu.steal - previous.cpu.steal, total));
    }
  }
  add('load.1', read.load1);
  const memPct =
    read.memoryBytes !== null && read.memAvailableBytes !== null && read.memoryBytes > 0
      ? pct(read.memoryBytes - read.memAvailableBytes, read.memoryBytes)
      : null;
  add('mem.used', memPct);
  if (read.swapTotalBytes !== null && read.swapFreeBytes !== null && read.swapTotalBytes > 0)
    add('swap.used', pct(read.swapTotalBytes - read.swapFreeBytes, read.swapTotalBytes));
  let diskPctMax: number | null = null;
  for (const disk of read.disks) {
    if (disk.sizeBytes > 0) {
      const used = pct(disk.usedBytes, disk.sizeBytes);
      diskPctMax = Math.max(diskPctMax ?? 0, used);
      add('disk.used', used, disk.mount);
    }
    add('disk.inodes', disk.inodesPct, disk.mount);
  }
  if (rates) {
    const before = new Map(previous.net.map((n) => [n.name, n]));
    for (const net of read.net) {
      const was = before.get(net.name);
      // A counter that went down (the interface came back) gives no rate.
      if (was && net.rx >= was.rx && net.tx >= was.tx) {
        add('net.rx', (net.rx - was.rx) / seconds, net.name);
        add('net.tx', (net.tx - was.tx) / seconds, net.name);
      }
    }
    if (read.io && previous.io && read.io.read >= previous.io.read && read.io.write >= previous.io.write) {
      add('io.read', ((read.io.read - previous.io.read) * SECTOR) / seconds);
      add('io.write', ((read.io.write - previous.io.write) * SECTOR) / seconds);
    }
  }
  add('psi.cpu', read.pressure.cpu);
  add('psi.memory', read.pressure.memory);
  add('psi.io', read.pressure.io);
  add('procs', read.procs);
  return {
    values,
    counters: {
      serverTime: read.serverTime,
      uptimeSeconds: read.uptimeSeconds,
      cpu: read.cpu,
      net: read.net,
      io: read.io,
    },
    rebooted,
    latest: { cpuPct: cpuBusy, memPct, diskPctMax, load1: read.load1 },
  };
}
