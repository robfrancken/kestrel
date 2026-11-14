import { suiteError, type ServerChangeRequest } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { ServerLogin } from '#core/servers/service';
import { shellQuote } from '#core/util/shell-quote';
import { sleep } from '../active';
import { framedLines } from '#core/servers/frame';
import { bashCommand, newMarker } from '#core/servers/remote';
import { UNIX_NAME } from '../changes/templates';
import { checkRunDir } from './protocol';

// The firewall guard's other half (deploy Phase 2 plan §3.5, DEPLOY-28): once a firewall job has run its ufw argv and
// waits in its `guard` step, the core proves this machine still reaches the Server. Each try opens a NEW connection
// (servers.open makes new TCP connections all the way through the jump hosts; the job's own session would survive the
// change through conntrack) and only over it settles the guard: it creates the file `guard.settled` in the job's run
// folder, in one exclusive create (bash's noclobber), so a confirm is never half made, then stops the revert, after
// checking with `ps` that its pid is still that job's revert.sh. The revert makes a folder of that name before it
// changes anything, so a confirm after it fired changes nothing and answers `reverted`. With no new connection, the
// revert fires: the safe default, as when the core dies. Nothing here runs over a session opened before the change.
// Tries are spaced 6 s and more apart (review of #294): ufw's `limit` drops a sixth connection from one address within
// 30 s, so tries every 5 s would keep a `limit` SSH rule closed.

/**
 * The users a guard proves besides the Server record's own (deploy Phase 3 plan §3.5): the deploy user, for the
 * provisioning steps that change sshd. Read from the job's change set, never from the Server's output.
 */
export function extraLogins(request: ServerChangeRequest): string[] {
  return request.area === 'provision' && (request.step === 'user' || request.step === 'ssh')
    ? [request.user]
    : [];
}

/**
 * The logins an sshd guard proves must be exactly the Server's own, as `id -un` says over `session`, then the users
 * extraLogins names (review of #320): a guard that left one out could confirm a change that locks it out.
 */
export async function checkSshdLogins(
  session: SshSession,
  logins: readonly string[],
  request: ServerChangeRequest,
  signal?: AbortSignal,
): Promise<void> {
  const result = await session.exec(bashCommand('id -un'), signal === undefined ? {} : { signal });
  const own = result.stdout.trim();
  const expected = [own, ...extraLogins(request)];
  if (
    result.code !== 0 ||
    !UNIX_NAME.test(own) ||
    logins.length !== expected.length ||
    logins.some((login, index) => login !== expected[index])
  )
    throw suiteError('INTERNAL', 'An sshd change proves exactly the Server’s own login and the deploy user');
}

/**
 * A new connection for every login that stays: each extra user's, opened and closed, then the record's own, which
 * the confirm runs over (only it may stop the root revert). One that fails fails the try.
 */
export async function openEveryLogin(
  open: (login?: ServerLogin) => Promise<SshSession>,
  users: readonly string[],
): Promise<SshSession> {
  for (const user of users) await (await open({ user, keysOnly: true })).close();
  return open();
}

/** The first wait between tries. */
export const GUARD_RETRY_MS = 6000;
const GUARD_RETRY_MAX_MS = 20_000;

/** The wait after a try that followed a wait of `last` (0 for the first try): half as long again each time, capped. */
export const guardRetryAfter = (last: number, first = GUARD_RETRY_MS): number =>
  last === 0 ? first : Math.min(Math.round(last * 1.5), Math.max(first, GUARD_RETRY_MAX_MS));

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
    // A file the revert's folder can't become, created only if nothing is there; an earlier try's is this machine's own.
    'if ! ( set -C; : > "$R/guard.settled" ) 2>/dev/null && [ ! -f "$R/guard.settled" ]; then say reverted; exit 0; fi',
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
  /** The first wait between tries (guardRetryAfter). */
  retryMs?: number;
  /** Tests only: how to wait. */
  sleep?: (ms: number) => Promise<void>;
}

/** Tries new connections until one settles the guard, the job stops waiting, or `until` passes. Never throws. */
export async function proveReachable(input: ProveInput): Promise<GuardProof> {
  const now = input.now ?? Date.now;
  const wait = input.sleep ?? sleep;
  let waited = 0;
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
    waited = guardRetryAfter(waited, input.retryMs);
    await wait(waited);
  }
}
