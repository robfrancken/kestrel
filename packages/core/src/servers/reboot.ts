import { MONITOR_UNIT_PATTERN } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { framedLines } from './frame';
import { newMarker, runRemote, withSignal } from './remote';

// Monitor applet design §4.9, MON-33 (WP 16.18): once a reboot's job has scheduled it (deploy's `reboot` area, a minute
// out), wait for the Server to go down and come back, then check it came back as planned: the kernel the plan named,
// and the watched services running. Up to 3 minutes past the shutdown for SSH to drop, then up to 10 for it to return,
// polling every 10 s, each read over a new session the caller opens; the boot id tells a Server that rebooted from one
// that never went down. {applet.monitor} keeps the reboot's state, its event and the alert (WP 16.19).

export const REBOOT_TIMING = {
  pollMs: 10_000,
  /** Past the shutdown, how long SSH has to drop. */
  downMs: 3 * 60_000,
  /** How long the Server has to come back once it went down. */
  backMs: 10 * 60_000,
  /** How long a watched service has to start once the Server is back. */
  settleMs: 60_000,
};

export const BOOT_READ_HEADER = '# boot read (read-only)';

const BOOT_ID = /^[0-9a-f-]{1,64}$/;
/** A kernel release as `uname -r` prints it, and as /boot names its images. */
export const KERNEL_RELEASE = /^[A-Za-z0-9._+~-]{1,128}$/;
/** A unit's state as systemd names it (`active`, `failed`, `not-found`…). */
export const UNIT_STATE = /^[a-z-]{1,32}$/;

/** The Server's boot as a read found it: its id, the kernel running, whether a shutdown is scheduled, each unit's state. */
export interface BootRead {
  bootId: string;
  kernel: string | null;
  scheduled: boolean;
  /** Each watched unit's `systemctl is-active` answer. */
  units: Map<string, string>;
}

/** The boot id, the kernel, a scheduled shutdown and each unit's state, as the SSH user. */
export function bootReadScript(marker: string, units: readonly string[]): string {
  return [
    BOOT_READ_HEADER,
    `K=${shellQuote(marker)}`,
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    `say boot "$(head -c 64 /proc/sys/kernel/random/boot_id 2>/dev/null | tr -dc '0-9a-f-')"`,
    `say kernel "$(uname -r 2>/dev/null | head -c 128 | tr -dc 'A-Za-z0-9._+~-')"`,
    'if [ -e /run/systemd/shutdown/scheduled ]; then say scheduled yes; else say scheduled no; fi',
    `U=(${units.map((unit) => shellQuote(unit)).join(' ')})`,
    'for u in ${U[@]+"${U[@]}"}; do',
    `  say unit "$u" "$(systemctl is-active -- "$u" 2>/dev/null </dev/null | head -n 1 | tr -dc 'a-z-')"`,
    'done',
    'true',
  ].join('\n');
}

/** The Server's boot, read over `session`; TOOL_FAILED (never its stderr) when the read fails. */
export async function readBoot(
  session: SshSession,
  units: readonly string[],
  signal?: AbortSignal,
): Promise<BootRead> {
  for (const unit of units) if (!MONITOR_UNIT_PATTERN.test(unit)) throw new Error(`${unit} is not a unit`);
  const marker = newMarker();
  const rows = framedLines(
    await runRemote(session, bootReadScript(marker, units), 'read the server’s boot', {
      maxOutputBytes: 64 * 1024,
      ...withSignal(signal),
    }),
    marker,
  );
  const value = (key: string) => rows.find(([found]) => found === key)?.[1] ?? '';
  const kernel = value('kernel');
  const read: BootRead = {
    bootId: BOOT_ID.test(value('boot')) ? value('boot') : '',
    kernel: KERNEL_RELEASE.test(kernel) ? kernel : null,
    scheduled: value('scheduled') === 'yes',
    units: new Map(),
  };
  for (const unit of units) {
    const state = rows.find(([key, u]) => key === 'unit' && u === unit)?.[2] ?? '';
    read.units.set(unit, UNIT_STATE.test(state) ? state : 'unknown');
  }
  return read;
}

export interface RebootWait {
  /** Reads the Server over a new session (readBoot); null when it can't be reached. */
  read(): Promise<BootRead | null>;
  /** Resolves after `ms`; rejects once the wait is aborted. */
  sleep(ms: number): Promise<void>;
  now(): number;
  /** Each state the wait reaches, in order. */
  onState(state: 'goingDown' | 'returning' | 'verifying'): void;
}

/** How the reboot ended: `kernel` is the one it came back with, `servicesDown` the watched units not running. */
export interface RebootResult {
  state: 'done' | 'notBack' | 'checkFailed' | 'cancelled';
  kernel: string | null;
  servicesDown: string[];
}

const ended = (state: 'notBack' | 'cancelled'): RebootResult => ({ state, kernel: null, servicesDown: [] });

/**
 * Waits for the reboot scheduled at `at` (this machine's clock, in ms) and checks the Server it comes back as: done,
 * notBack (never down, or not back in time), checkFailed (another kernel than `kernel`, or a watched unit still not
 * running once things settle) or cancelled (the shutdown no longer scheduled before its time).
 */
export async function waitForReboot(
  wait: RebootWait,
  expected: { at: number; kernel: string | null; units: readonly string[] },
  timing = REBOOT_TIMING,
): Promise<RebootResult> {
  const before = await wait.read();
  const rebooted = (read: BootRead | null): read is BootRead =>
    read !== null && (before === null || read.bootId !== before.bootId);
  // Until the shutdown's time the reboot is only scheduled (and can be cancelled); then it is going down.
  let down = false;
  const goingDown = () => {
    if (!down) wait.onState('goingDown');
    down = true;
  };
  let back: BootRead | null = null;
  let read = before;
  // Going down: the boot it goes down from, until SSH drops or it is back on another boot.
  while (read !== null && back === null) {
    // A shutdown no longer scheduled before its time (a poll early, for the clocks' skew) was cancelled on the Server.
    if (!read.scheduled && wait.now() < expected.at - timing.pollMs) return ended('cancelled');
    if (wait.now() >= expected.at) goingDown();
    if (wait.now() >= expected.at + timing.downMs) return ended('notBack');
    await wait.sleep(timing.pollMs);
    read = await wait.read();
    if (read !== null && rebooted(read)) back = read;
  }
  goingDown();
  wait.onState('returning');
  const backBy = wait.now() + timing.backMs;
  while (back === null) {
    if (wait.now() >= backBy) return ended('notBack');
    await wait.sleep(timing.pollMs);
    const now = await wait.read();
    if (rebooted(now)) back = now;
  }
  wait.onState('verifying');
  const settleBy = wait.now() + timing.settleMs;
  let found = back;
  const notRunning = () => expected.units.filter((unit) => found.units.get(unit) !== 'active');
  while (notRunning().length > 0 && wait.now() < settleBy) {
    await wait.sleep(timing.pollMs);
    found = (await wait.read()) ?? found;
  }
  const servicesDown = notRunning();
  const kernelOk = expected.kernel === null || found.kernel === expected.kernel;
  return {
    state: kernelOk && servicesDown.length === 0 ? 'done' : 'checkFailed',
    kernel: found.kernel,
    servicesDown,
  };
}
