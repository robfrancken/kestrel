import { MONITOR_DISKS_MAX, MONITOR_TOP_PROCESSES_MAX, type MonitorDisk } from '@suite/contracts';

import { count, decimal, type Framed } from './frame';
import type { HealthRead } from './types';

// The cycle's health sample (monitor applet design §4.4 "Health"): what /proc, df and ps say, as numbers. Rates (CPU %,
// bytes a second) need the previous sample, so they are the service's (16.5); this keeps the raw counters. Process
// names only, never their arguments: a command line can hold a secret.

const NETWORK_MAX = 16;
const DISK_IO_MAX = 32;
const SKIPPED_IFACE = /^(?:lo|docker\d*|veth.*|br-.*)$/;
const WHOLE_DISK = /^(?:sd[a-z]{1,3}|vd[a-z]{1,3}|xvd[a-z]{1,3}|nvme\d{1,3}n\d{1,3})$/;

/** `cpu  user nice system idle iowait irq softirq steal …` */
function cpu(line: string | undefined): number[] | null {
  const fields = line?.trim().split(/\s+/) ?? [];
  if (fields[0] !== 'cpu') return null;
  const values = fields.slice(1, 9).map((value) => count(value));
  return values.length === 8 && values.every((value) => value !== null) ? (values) : null;
}

/** `/proc/meminfo`'s four lines, in kB. */
function memory(lines: string[]): HealthRead['memory'] {
  const kb = new Map<string, number>();
  for (const line of lines) {
    const found = /^(MemTotal|MemAvailable|SwapTotal|SwapFree):\s+(\d{1,16}) kB$/.exec(line.trim());
    if (found) kb.set(found[1]!, Number(found[2]));
  }
  const total = kb.get('MemTotal');
  const available = kb.get('MemAvailable');
  if (total === undefined || available === undefined) return null;
  return {
    totalKb: total,
    availableKb: available,
    swapTotalKb: kb.get('SwapTotal') ?? 0,
    swapFreeKb: kb.get('SwapFree') ?? 0,
  };
}

/** df -PkT's rows (and -i's): device, type, total, used, available, capacity, then the mount point (it may hold spaces). */
function dfRows(lines: string[]): Map<string, { type: string; total: number; used: number }> {
  const rows = new Map<string, { type: string; total: number; used: number }>();
  for (const line of lines.slice(1)) {
    const found = /^(\S+)\s+(\S+)\s+(\d+|-)\s+(\d+|-)\s+(\d+|-)\s+(\S+)\s+(\/.*)$/.exec(line);
    if (!found) continue;
    const mount = found[7]!.trimEnd();
    if (rows.has(mount)) continue;
    rows.set(mount, { type: found[2]!, total: count(found[3]) ?? -1, used: count(found[4]) ?? -1 });
  }
  return rows;
}

function disks(blocks: string[], inodes: string[]): MonitorDisk[] {
  const space = dfRows(blocks);
  const nodes = dfRows(inodes);
  const out: MonitorDisk[] = [];
  for (const [mount, row] of space) {
    if (row.total < 0 || row.used < 0) continue;
    const node = nodes.get(mount);
    out.push({
      mount,
      type: row.type,
      sizeBytes: row.total * 1024,
      usedBytes: row.used * 1024,
      inodesPct:
        node && node.total > 0 && node.used >= 0 ? Math.round((node.used / node.total) * 1000) / 10 : null,
    });
    if (out.length === MONITOR_DISKS_MAX) break;
  }
  return out;
}

/** /proc/net/dev: `iface: rx_bytes … (8 fields) tx_bytes …`. */
function network(lines: string[]): HealthRead['network'] {
  const out: HealthRead['network'] = [];
  for (const line of lines) {
    const found = /^\s*([A-Za-z0-9._@-]{1,32}):\s*(.*)$/.exec(line);
    if (!found || SKIPPED_IFACE.test(found[1]!)) continue;
    const values = found[2]!.trim().split(/\s+/);
    const rx = count(values[0]);
    const tx = count(values[8]);
    if (rx === null || tx === null) continue;
    out.push({ iface: found[1]!, rxBytes: rx, txBytes: tx });
    if (out.length === NETWORK_MAX) break;
  }
  return out;
}

/** /proc/diskstats: major, minor, name, then reads … sectors read (3rd) … writes … sectors written (7th). */
function diskIo(lines: string[]): HealthRead['diskIo'] {
  const out: HealthRead['diskIo'] = [];
  for (const line of lines) {
    const fields = line.trim().split(/\s+/);
    const device = fields[2] ?? '';
    if (!WHOLE_DISK.test(device)) continue;
    const read = count(fields[5]);
    const written = count(fields[9]);
    if (read === null || written === null) continue;
    out.push({ device, readSectors: read, writeSectors: written });
    if (out.length === DISK_IO_MAX) break;
  }
  return out;
}

/** `some avg10=0.00 avg60=1.23 avg300=… total=…`: avg60. */
function pressure(lines: string[]): number | null {
  const some = lines.find((line) => line.startsWith('some '));
  return decimal(/\bavg60=(\d{1,3}\.\d{1,2})\b/.exec(some ?? '')?.[1]);
}

/** `date +%s%z`: `1794124800+0100`. */
function clock(text: string | null): HealthRead['clock'] {
  const found = /^(\d{1,12})([+-])(\d{2})(\d{2})$/.exec(text ?? '');
  if (!found) return null;
  const minutes = Number(found[3]) * 60 + Number(found[4]);
  return { epochSeconds: Number(found[1]), offsetMinutes: found[2] === '-' ? -minutes : minutes };
}

/** `ps -eo comm=,pcpu=,pmem=,rss=`: comm may hold spaces, so the three numbers are read from the end. */
function processes(lines: string[]): HealthRead['topProcesses'] {
  const out: HealthRead['topProcesses'] = [];
  for (const line of lines) {
    const found = /^\s*(.{1,64}?)\s+(\d{1,4}(?:\.\d{1,2})?)\s+(\d{1,3}(?:\.\d{1,2})?)\s+\d{1,16}\s*$/.exec(
      line,
    );
    if (!found) continue;
    out.push({ name: found[1]!.trim(), cpuPct: Number(found[2]), memPct: Number(found[3]) });
    if (out.length === MONITOR_TOP_PROCESSES_MAX) break;
  }
  return out;
}

export function parseHealth(framed: Framed): HealthRead {
  const load = framed.lines('load')[0]?.trim().split(/\s+/) ?? [];
  const loads = load.slice(0, 3).map((value) => decimal(value));
  const procs = /^(\d{1,9})\/(\d{1,9})$/.exec(load[3] ?? '');
  const uptime = decimal(framed.value('uptime'));
  const kernel = framed.value('kernel');
  return {
    cpu: cpu(framed.lines('cpu')[0]),
    load:
      loads.length === 3 && loads.every((value) => value !== null)
        ? (loads as [number, number, number])
        : null,
    processes: procs ? { running: Number(procs[1]), total: Number(procs[2]) } : null,
    cores: count(framed.value('cores'), 4096),
    memory: memory(framed.lines('mem')),
    disks: disks(framed.lines('df'), framed.lines('dfi')),
    network: network(framed.lines('net')),
    diskIo: diskIo(framed.lines('io')),
    pressure: {
      cpu: pressure(framed.lines('psi.cpu')),
      memory: pressure(framed.lines('psi.memory')),
      io: pressure(framed.lines('psi.io')),
    },
    uptimeSeconds: uptime === null ? null : Math.floor(uptime),
    clock: clock(framed.value('date')),
    topProcesses: processes(framed.lines('ps')),
    kernel: kernel && /^[A-Za-z0-9._+~-]{1,128}$/.test(kernel) ? kernel : null,
  };
}
