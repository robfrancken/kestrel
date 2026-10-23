import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { sleep } from '../active';
import { bashCommand, framedLines, newMarker } from '../remote';
import { checkRunDir } from './protocol';

// The firewall guard's other half (deploy Phase 2 plan §3.5, DEPLOY-28): once a firewall job has run its ufw argv and
// waits in its `guard` step, the core proves this machine still reaches the Server. Each try opens a NEW connection
// (servers.open makes new TCP connections all the way through the jump hosts; the job's own session would survive the
// change through conntrack) and only over it settles the guard: it makes `guard.settled` in the job's run folder and
// writes `confirmed` there, then stops the revert, after checking with `ps` that its pid is still that job's revert.sh.
// The revert makes the same folder before it changes anything, so a confirm after it fired changes nothing and answers
// `reverted`. With no new connection, the revert fires: the safe default, as when the core dies. Nothing here runs over
// a session opened before the change.

/** How often the core tries a new connection while a firewall change waits for it. */
export const GUARD_RETRY_MS = 5000;

/**
 * The confirm script for the job in `runDir` whose revert is `pid`: it answers `confirmed` (now or on an earlier try)
 * or `reverted`, framed with `marker`.
 */
export function confirmScript(marker: string, runDir: string, pid: number): string {
  checkRunDir(runDir);
  if (!Number.isInteger(pid) || pid <= 1) throw new Error('A revert’s pid is a process id');
  return [
    `K=${shellQuote(marker)}; R=${shellQuote(runDir)}; P=${shellQuote(String(pid))}`,
    `say() { printf '\\036%s\\037%s\\n' "$K" "$1"; }`,
    `if mkdir -- "$R/guard.settled" 2>/dev/null; then printf 'confirmed\\n' > "$R/guard.settled/confirmed"; fi`,
    'if [ ! -e "$R/guard.settled/confirmed" ]; then say reverted; exit 0; fi',
    // Only a process that is still this job's revert (a pid can be reused), with its sleep: its session's group.
    'case "$(ps -o args= -p "$P" 2>/dev/null)" in',
    '  *"$R/revert.sh"*)',
    '    if [ "$(id -u)" = 0 ]; then kill -TERM -- "-$P" 2>/dev/null; else sudo -n -- kill -TERM -- "-$P" 2>/dev/null; fi ;;',
    'esac',
    'say confirmed',
  ].join('\n');
}

export type GuardProof = 'confirmed' | 'reverted' | 'gaveUp';

export interface ProveInput {
  /** A new connection to the Server, which the prover closes. */
  open(): Promise<SshSession>;
  runDir: string;
  /** The revert's pid, from the job's `guard` event. */
  pid: number;
  /** True once the job no longer waits for its guard (it ended, or the core is closing). */
  stopped(): boolean;
  /** The last moment worth a try, on this machine's clock. */
  until: number;
  now?: () => number;
  retryMs?: number;
}

/** Tries new connections until one settles the guard, the job stops waiting, or `until` passes. Never throws. */
export async function proveReachable(input: ProveInput): Promise<GuardProof> {
  const now = input.now ?? Date.now;
  for (;;) {
    if (input.stopped() || now() > input.until) return 'gaveUp';
    try {
      const session = await input.open();
      try {
        if (input.stopped()) return 'gaveUp';
        const marker = newMarker();
        const result = await session.exec(bashCommand(confirmScript(marker, input.runDir, input.pid)));
        const answer = framedLines(result.stdout, marker)[0]?.[0];
        if (answer === 'confirmed' || answer === 'reverted') return answer;
      } finally {
        await session.close().catch(() => undefined);
      }
    } catch {
      // No new connection yet: the rules may drop it, or the network is slow. Try again until the revert fires.
    }
    await sleep(input.retryMs ?? GUARD_RETRY_MS);
  }
}
