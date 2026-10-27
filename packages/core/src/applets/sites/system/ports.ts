import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import { suiteError, type SystemProblem, type SystemStep } from '@suite/contracts';

import type { SystemChangeRow } from '#core/store/types';
import type { ChangePlan, Files } from './changes';

// Ports 80 and 443 (sites Phase 3 plan §3.2.4, WP 13.16d, Q8). Linux lets only root bind ports below
// ip_unprivileged_port_start (1024 by default): a sysctl drop-in lowers it to 80, which lets every program on the
// computer bind ports 80 and up, as the preview says. The value before is read from /proc and recorded, so Undo
// restores it exactly. macOS and Windows need no system change: {brand} binds 80 and 443 as the user, so the change
// only probes both ports and moves the router's two settings.

export const PORT_START = '/proc/sys/net/ipv4/ip_unprivileged_port_start';
const KEY = 'net.ipv4.ip_unprivileged_port_start';
const LOW = 80;
/** The router's ports while the change is on, and the defaults it goes back to. */
export const LOW_PORTS = { router: 80, https: 443 } as const;
export const DEFAULT_PORTS = { router: 8180, https: 8443 } as const;

export const sysctlDropIn = (): string => `/etc/sysctl.d/60-${brand.executableName}-sites-ports.conf`;

/** The only system file a ports change may write. */
export const portsPaths = (): string[] => [sysctlDropIn()];

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const COMMENT = `# Added by ${brand.name} so its local sites can use ports 80 and 443. This lets every program on this computer bind ports 80 and up. Undo it in ${brand.name}: System integration.`;
const DROP_IN_TEXT = `${COMMENT}\n${KEY} = ${LOW}\n`;

const setValue = (value: number): SystemStep => ({
  action: 'run',
  argv: ['sysctl', '-w', `${KEY}=${value}`],
  admin: true,
});

/** The value /proc shows, or null when it can't be read as one. */
export function portStart(files: Files): number | null {
  const text = files.get(PORT_START)?.trim() ?? '';
  const value = /^\d{1,5}$/.test(text) ? Number(text) : NaN;
  return Number.isInteger(value) && value <= 65_535 ? value : null;
}

export interface PortsEnv {
  /** The drop-in and /proc's value, as they are now. */
  files: Files;
  recorded: SystemChangeRow | null;
}

function planApply(env: PortsEnv): ChangePlan {
  const previous = portStart(env.files);
  if (previous === null)
    throw suiteError('IO_ERROR', `${brand.name} can’t read ${PORT_START}, so it changes nothing.`);
  const base = { kind: 'lowPorts' as const, undo: false, mechanism: 'sysctl' as const, details: { previous } };
  const file = sysctlDropIn();
  const holds = (files: Files) => (portStart(files) ?? Infinity) <= LOW;
  // Ports 80 and up are open already (some distributions, containers): nothing to change, nothing to restore.
  if (previous <= LOW) return { ...base, steps: [], targets: [PORT_START], verify: holds };
  if ((env.files.get(file) ?? null) !== null)
    throw suiteError('INVALID_INPUT', `Another tool owns ${file}, so ${brand.name} leaves it alone.`, {
      data: { reason: 'ownedByAnotherTool', path: file },
    });
  return {
    ...base,
    steps: [{ action: 'writeFile', path: file, content: DROP_IN_TEXT, admin: true }, setValue(LOW)],
    targets: [file, PORT_START],
    verify: (files) => files.get(file) === DROP_IN_TEXT && holds(files),
  };
}

function planUndo(env: PortsEnv): ChangePlan {
  const base = { kind: 'lowPorts' as const, undo: true, mechanism: 'sysctl' as const, details: {} };
  const recorded = env.recorded;
  if (recorded === null) return { ...base, steps: [], targets: [], verify: () => true };
  const previous = recorded.details.previous;
  const file = sysctlDropIn();
  const written = recorded.steps.find((step) => step.action === 'writeFile' && step.path === file)?.sha256;
  if (written === undefined || previous === undefined || previous <= LOW)
    return { ...base, steps: [], targets: [], verify: () => true };
  const current = env.files.get(file) ?? null;
  // The drop-in goes while it is still the one written; the value goes back to the recorded one either way.
  const remove: SystemStep[] =
    current !== null && sha256(current) === written
      ? [{ action: 'removeFile', path: file, expectSha256: written, admin: true }]
      : [];
  return {
    ...base,
    steps: [...remove, setValue(previous)],
    targets: [file, PORT_START],
    verify: (files) => (remove.length === 0 || (files.get(file) ?? null) === null) && portStart(files) === previous,
  };
}

/** Linux's ports change; null elsewhere, where the change is the two settings alone. */
export function portsPlan(undo: boolean, platform: NodeJS.Platform, env: PortsEnv): ChangePlan | null {
  if (platform !== 'linux') return null;
  return undo ? planUndo(env) : planApply(env);
}

/** Whether the drop-in {brand} wrote is no longer there as written. */
export function portsDrifted(recorded: SystemChangeRow, files: Files): boolean {
  return recorded.steps.some((step) => {
    if (step.action !== 'writeFile') return false;
    const current = files.get(step.path) ?? null;
    return current === null || sha256(current) !== step.sha256;
  });
}

export interface LowPortsDeps {
  /** Whether {brand} could listen on a loopback port now. */
  portFree(port: number): Promise<boolean>;
  setPorts(router: number, https: number): void;
}

/**
 * The settings toggle (§3.2.4): on moves the router to 80 and 443 once both are free, else `portBusy` (often Herd,
 * Valet or a web server holds them) and nothing changes; off restores 8180 and 8443.
 */
export async function setLowPorts(on: boolean, deps: LowPortsDeps): Promise<SystemProblem | null> {
  if (!on) {
    deps.setPorts(DEFAULT_PORTS.router, DEFAULT_PORTS.https);
    return null;
  }
  const [router, https] = await Promise.all([deps.portFree(LOW_PORTS.router), deps.portFree(LOW_PORTS.https)]);
  if (!router || !https) return 'portBusy';
  deps.setPorts(LOW_PORTS.router, LOW_PORTS.https);
  return null;
}
