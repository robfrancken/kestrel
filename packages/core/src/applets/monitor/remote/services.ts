import type { MonitorServiceState } from '@suite/contracts';

import { count, type Framed } from './frame';
import type { ServicesRead, UnitRead } from './types';
import { CONTAINER_PATTERN, UNIT_PATTERN } from './values';

// The cycle's services (monitor applet design §4.4 "Services"): systemd's units and timers, the watched ones' details,
// Supervisor's programs and Docker's containers as root. systemd prints times in the Server's zone: they are read with
// the offset the cycle's `date` gave.

const UNITS_MAX = 1000;
const SUPERVISOR = /^(\S{1,200})\s+(RUNNING|STARTING|BACKOFF|STOPPING|STOPPED|EXITED|FATAL|UNKNOWN)\s*(.*)$/;
const TIMESTAMP = /\b\w{3} (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?: [A-Za-z0-9+:-]{1,8})?/g;

/** `2026-11-12 08:14:03` in the Server's zone, as ISO 8601 in UTC; null when it isn't a time. */
export function serverTime(date: string, time: string, offsetMinutes: number): string | null {
  const at = Date.parse(`${date}T${time}Z`);
  return Number.isNaN(at) ? null : new Date(at - offsetMinutes * 60_000).toISOString();
}

/** systemd's ActiveState and SubState as one of the contract's states. */
export function unitState(active: string, sub: string): MonitorServiceState {
  if (active === 'failed') return 'failed';
  if (active === 'active') return 'running';
  if (active === 'activating' && sub === 'auto-restart') return 'restarting';
  if (active === 'activating' || active === 'reloading') return 'running';
  if (active === 'inactive' || active === 'deactivating') return 'stopped';
  return 'unknown';
}

const SUPERVISOR_STATES: Record<string, MonitorServiceState> = {
  RUNNING: 'running',
  STARTING: 'restarting',
  BACKOFF: 'restarting',
  STOPPING: 'stopped',
  STOPPED: 'stopped',
  EXITED: 'stopped',
  FATAL: 'failed',
  UNKNOWN: 'unknown',
};

function dockerState(state: string, status: string): MonitorServiceState {
  if (state === 'running') return 'running';
  if (state === 'restarting') return 'restarting';
  if (state === 'exited') return /^Exited \(0\)/.test(status) ? 'stopped' : 'failed';
  if (state === 'dead') return 'failed';
  if (state === 'paused' || state === 'created') return 'stopped';
  return 'unknown';
}

/** `systemctl show` blocks, split by blank lines, as maps of their properties. */
function showBlocks(lines: string[]): Map<string, Map<string, string>> {
  const units = new Map<string, Map<string, string>>();
  let block = new Map<string, string>();
  const close = () => {
    const id = block.get('Id');
    if (id && UNIT_PATTERN.test(id)) units.set(id, block);
    block = new Map();
  };
  for (const line of lines) {
    if (line.trim() === '') {
      close();
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) block.set(line.slice(0, eq), line.slice(eq + 1));
  }
  close();
  return units;
}

/** MemoryCurrent: bytes, or nothing for `[not set]` and systemd's "infinity" (2^64 - 1). */
function memory(text: string | undefined): number | null {
  const bytes = count(text);
  return bytes === null || bytes >= Number.MAX_SAFE_INTEGER ? null : bytes;
}

function timers(
  lines: string[],
  offsetMinutes: number,
): Map<string, { next: string | null; last: string | null }> {
  const out = new Map<string, { next: string | null; last: string | null }>();
  for (const line of lines) {
    const unit = /(\S{1,240}\.timer)\s+\S+\s*$/.exec(line)?.[1];
    if (!unit || !UNIT_PATTERN.test(unit)) continue;
    const times = [...line.matchAll(TIMESTAMP)].map((m) => serverTime(m[1]!, m[2]!, offsetMinutes));
    // systemd 249 writes `n/a` where 252 and later write `-` for a timer with no next run.
    const noNext = /^\s*(?:-|n\/a)\s/.test(line);
    out.set(unit, { next: noNext ? null : (times[0] ?? null), last: (noNext ? times[0] : times[1]) ?? null });
  }
  return out;
}

export function parseServices(framed: Framed, offsetMinutes: number): ServicesRead {
  const listed = !framed.rows('units').some(([value]) => value === 'none');
  const details = showBlocks(framed.lines('show'));
  const timed = timers(framed.lines('timer'), offsetMinutes);
  const units: UnitRead[] = [];
  const seen = new Set<string>();
  const add = (unit: UnitRead) => {
    if (seen.has(unit.unit) || units.length >= UNITS_MAX) return;
    seen.add(unit.unit);
    units.push(unit);
  };
  for (const line of framed.lines('unit')) {
    const [unit = '', load = '', active = '', sub = ''] = line.trim().split(/\s+/);
    if (!UNIT_PATTERN.test(unit)) continue;
    const show = details.get(unit);
    const at = /^\w{3} (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/.exec(show?.get('ActiveEnterTimestamp') ?? '');
    const timer = unit.endsWith('.timer') ? timed.get(unit) : undefined;
    add({
      unit,
      kind: unit.endsWith('.timer') ? 'timer' : 'systemd',
      state: unitState(show?.get('ActiveState') ?? active, show?.get('SubState') ?? sub),
      load: load || null,
      sub: show?.get('SubState') ?? (sub || null),
      since: at ? serverTime(at[1]!, at[2]!, offsetMinutes) : null,
      restarts: show ? count(show.get('NRestarts')) : null,
      memoryBytes: show ? memory(show.get('MemoryCurrent')) : null,
      lastRunAt: timer?.last ?? null,
      nextRunAt: timer?.next ?? null,
      lastResult: null,
    });
  }
  // Without systemd's list, each known service's is-active answer.
  for (const [name = '', state = ''] of framed.rows('active')) {
    const unit = name.includes('.') ? name : `${name}.service`;
    if (!UNIT_PATTERN.test(unit) || state === '' || state === 'unknown') continue;
    add({
      unit,
      kind: 'systemd',
      state: unitState(state, ''),
      load: null,
      sub: null,
      since: null,
      restarts: null,
      memoryBytes: null,
      lastRunAt: null,
      nextRunAt: null,
      lastResult: null,
    });
  }
  // A timer's last result is how the unit it activates ended.
  for (const unit of units) {
    if (unit.kind !== 'timer' || unit.lastRunAt === null) continue;
    const service = units.find((u) => u.unit === unit.unit.replace(/\.timer$/, '.service'));
    if (service) unit.lastResult = service.state === 'failed' ? 'failed' : 'success';
  }

  const supervisorLines = framed.lines('sup');
  const supervisor = framed.has('sup')
    ? supervisorLines.flatMap((line) => {
        const found = SUPERVISOR.exec(line);
        return found
          ? [
              {
                name: found[1]!,
                state: SUPERVISOR_STATES[found[2]!] ?? 'unknown',
                detail: found[3]!.slice(0, 256),
              },
            ]
          : [];
      })
    : null;
  const docker = framed.has('docker')
    ? framed.lines('docker').flatMap((line) => {
        const [name = '', image = '', state = '', status = ''] = line.split('\t');
        return CONTAINER_PATTERN.test(name)
          ? [
              {
                name,
                image: image.slice(0, 256),
                state: dockerState(state, status),
                status: status.slice(0, 256),
              },
            ]
          : [];
      })
    : null;
  return { listed, units, supervisor, docker };
}
