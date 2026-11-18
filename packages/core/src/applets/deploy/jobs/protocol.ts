import { brand } from '@suite/brand';
import {
  DEPLOY_ID_PATTERN,
  SERVER_JOB_STEP_IDS,
  ServerProbeSchema,
  suiteError,
  type ServerJobStepId,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import {
  attachDetached,
  detachedFiles,
  followDetached,
  launchDetached,
  uploadDetached,
  type DetachedFiles,
  type DetachedProtocol,
} from '../runner/detached';
import { shellQuote } from '#core/util/shell-quote';
import { MarkedStreamParser, type OutputEvent } from '../runner/stream';
import type { StageStepState } from '../runner/types';

// A Server change job on the Server (deploy Phase 2 plan §2 choices 6–8, §3.1): one detached script, `job.sh`, in the
// job's run folder `<home>/.<exe>/jobs/<jobId>/` (mode 700) in the SSH user's home. Its contract with the core, which
// the change-set engine's script builder (changes/script.ts) keeps:
// - it writes its pid to `job.pid` first thing;
// - each step is a `step` event, `\x1e<marker>\x1f{"type":"step","id":<SERVER_JOB_STEP_IDS>,"state":…,"at":…,
//   "exitCode":…}`, and any other line is that step's output;
// - a firewall change arms its timed revert with a `guard` event, `{"type":"guard","deadline":<epoch seconds>,
//   "seconds":…,"pid":<the revert's>}`, before its first ufw argv; its `guard` step waits for the core's new connection
//   (jobs/guard.ts);
// - it ends with a `job` event, `{"type":"job","outcome":<JobOutcome>}`, and writes the same outcome to `job.status`,
//   from its EXIT trap, so a follower that lost the log still learns how it ended;
// - on TERM (deploy.jobs.cancel) its trap restores the files it backed up, reloads, unlocks and ends `cancelled`.

/** The script's name in its run folder: `job.sh`, `job.pid`, `job.status`, `job.marker`. */
const JOB_SCRIPT = 'job';
/** The upload's exit code when the folders above the job's aren't safe to run a script from (jobFolderGuard). */
const UNSAFE_FOLDER = 4;
/** A job's TERM trap restores files, validates and reloads: it gets longer than a deploy stage before KILL. */
export const JOB_CANCEL_GRACE_MS = 60_000;

/**
 * How a revert went (review of #284): `restored`, every file and link put back, checked and reloaded again as needed;
 * `checkFailed`, put back but the validators failed, so nothing was reloaded; `reloadFailed`, put back and checked,
 * but reloading failed; `restoreFailed`, some file or link couldn't be put back.
 */
export const REVERT_STATES = ['restored', 'checkFailed', 'reloadFailed', 'restoreFailed'] as const;
export type RevertState = (typeof REVERT_STATES)[number];

/**
 * How a job ended. `reverted`: the job put back every file it had written (a failed validate, command or reload, or a
 * cancel past `files`), or ufw's rule files. `revert`: how its revert went, null when none ran (nothing had been
 * written). `reason`: a refusal (`serverLocked`; `changedSincePlan`, before anything was written unless a revert ran),
 * `firewallReverted` or `sshReverted` when no new connection confirmed a firewall or sshd change before its timed
 * revert, `sshdOverridden` when sshd wouldn't use the settings an sshd change wrote (nothing was reloaded), or `killed`
 * when the core had to KILL a job whose trap didn't end it in time.
 */
export interface JobOutcome {
  result: 'ok' | 'failed' | 'cancelled' | 'timeout';
  failedStep: ServerJobStepId | null;
  exitCode: number | null;
  reverted: boolean;
  reason:
    | 'serverLocked'
    | 'changedSincePlan'
    | 'firewallReverted'
    | 'sshReverted'
    | 'sshdOverridden'
    | 'killed'
    | null;
  revert: RevertState | null;
}

/** A firewall or sshd change's timed revert, armed: its pid, and when it fires on the Server's clock and from arming. */
export interface JobGuardEvent {
  type: 'guard';
  deadline: number;
  seconds: number;
  pid: number;
}

export type JobEvent =
  | { type: 'step'; id: ServerJobStepId; state: StageStepState; at: string; exitCode: number | null }
  | JobGuardEvent
  | { type: 'job'; outcome: JobOutcome };

const RESULTS: readonly JobOutcome['result'][] = ['ok', 'failed', 'cancelled', 'timeout'];
const REASONS: readonly NonNullable<JobOutcome['reason']>[] = [
  'serverLocked',
  'changedSincePlan',
  'firewallReverted',
  'sshReverted',
  'sshdOverridden',
  'killed',
];
const STEP_STATES: readonly StageStepState[] = ['running', 'ok', 'failed', 'skipped', 'cancelled'];

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isExitCode = (value: unknown): value is number | null => value === null || Number.isInteger(value);

export const isJobStep = (value: unknown): value is ServerJobStepId =>
  SERVER_JOB_STEP_IDS.includes(value as ServerJobStepId);

/** A `job` event's outcome, or `job.status`'s: null when it isn't one. */
export function parseJobOutcome(value: unknown): JobOutcome | null {
  if (!isObject(value)) return null;
  // A job.status from before PR 9b has no `revert`: read as none.
  const { result, failedStep, exitCode, reverted, reason, revert = null } = value;
  if (!RESULTS.includes(result as JobOutcome['result'])) return null;
  if (failedStep !== null && !isJobStep(failedStep)) return null;
  if (!isExitCode(exitCode) || typeof reverted !== 'boolean') return null;
  if (reason !== null && !REASONS.includes(reason as NonNullable<JobOutcome['reason']>)) return null;
  if (revert !== null && !REVERT_STATES.includes(revert as RevertState)) return null;
  return {
    result: result as JobOutcome['result'],
    failedStep,
    exitCode,
    reverted,
    reason: reason as JobOutcome['reason'],
    revert: revert as RevertState | null,
  };
}

/** A line's event, or null when it isn't one of the job's. */
export function toJobEvent(value: unknown): JobEvent | null {
  if (!isObject(value)) return null;
  if (value['type'] === 'job') {
    const outcome = parseJobOutcome(value['outcome']);
    return outcome === null ? null : { type: 'job', outcome };
  }
  if (value['type'] === 'guard') {
    // The Server's own numbers, bounded: a deadline before 2106, a revert within the hour (changes/script.ts), a pid.
    const { deadline, seconds, pid } = value;
    const within = (n: unknown, min: number, max: number): n is number =>
      Number.isInteger(n) && (n as number) >= min && (n as number) <= max;
    return within(deadline, 1, 2 ** 32) && within(seconds, 1, 3600) && within(pid, 2, 2 ** 31)
      ? { type: 'guard', deadline, seconds, pid }
      : null;
  }
  if (value['type'] !== 'step') return null;
  const { id, state, at, exitCode } = value;
  if (!isJobStep(id) || !STEP_STATES.includes(state as StageStepState) || typeof at !== 'string') return null;
  if (!isExitCode(exitCode)) return null;
  return { type: 'step', id, state: state as StageStepState, at, exitCode };
}

const JOB_PROTOCOL: DetachedProtocol<JobEvent, JobOutcome> = {
  parser: (marker, fromOffset) => new MarkedStreamParser(marker, fromOffset, toJobEvent),
  outcomeOf: (event) => (event.type === 'job' ? event.outcome : null),
  parseStatus: parseJobOutcome,
  end: (outcome) => ({ type: 'job', outcome }),
  lost: (step) => ({
    result: 'failed',
    failedStep: isJobStep(step) ? step : null,
    exitCode: null,
    reverted: false,
    reason: null,
    revert: null,
  }),
  what: 'job',
};

/** The job's run folder in the SSH user's home (`home` comes from the probe, already a plain absolute path). */
export function jobRunDir(home: string, jobId: string): string {
  return `${home}/.${brand.executableName}/jobs/${jobId}`;
}

/** The files a job script writes and reads in its run folder. */
export const jobFiles = (runDir: string): DetachedFiles => detachedFiles(runDir, JOB_SCRIPT);

export interface JobHandle {
  pid: number;
  /** Ends after the `job` event, read from `job.status` when the log lacks it (a hard kill). */
  events: AsyncIterable<JobEvent | OutputEvent>;
  /** Log bytes consumed so far: attach's fromOffset after a dropped connection. */
  offset(): number;
  /** TERM, KILL after JOB_CANCEL_GRACE_MS, then the core records a `killed` cancel if the trap never ran. */
  cancel(): Promise<void>;
}

/** Starts, and re-attaches to, job scripts on a Server. */
export interface JobRunner {
  start(input: {
    session: SshSession;
    runDir: string;
    marker: string;
    text: string;
    signal?: AbortSignal;
  }): Promise<JobHandle>;
  attach(input: { session: SshSession; runDir: string; fromOffset: number }): Promise<JobHandle>;
}

function handle(
  session: SshSession,
  input: { runDir: string; pid: number; marker: string; fromOffset: number; live: boolean },
): JobHandle {
  const followed = followDetached(session, {
    files: jobFiles(input.runDir),
    pid: input.pid,
    marker: input.marker,
    fromOffset: input.fromOffset,
    live: input.live,
    protocol: JOB_PROTOCOL,
    graceMs: JOB_CANCEL_GRACE_MS,
  });
  return {
    pid: input.pid,
    events: followed.events(),
    offset: () => followed.offset(),
    cancel: () =>
      followed.cancel(() =>
        Promise.resolve({
          result: 'cancelled',
          failedStep: null,
          exitCode: null,
          reverted: false,
          reason: 'killed',
          revert: null,
        }),
      ),
  };
}

/** The SSH user's home in a run folder the core built, `<plain absolute home>/.<exe>/jobs/<job id>`; throws otherwise. */
export function checkRunDir(runDir: string): string {
  const jobId = runDir.slice(runDir.lastIndexOf('/') + 1);
  const home = runDir.slice(0, runDir.length - jobRunDir('', jobId).length);
  if (
    !DEPLOY_ID_PATTERN.test(jobId) ||
    !ServerProbeSchema.shape.home.safeParse(home).success ||
    jobRunDir(home, jobId) !== runDir
  )
    throw new Error('Not a job run folder');
  return home;
}

/**
 * Bash that runs before a job's upload (review of #273, B1). The job runs as a user who may have passwordless sudo, so
 * no other user may be able to swap its script, or the files it installs as root, on the way there:
 * - nothing it creates is readable or writable by others (`umask 077` first);
 * - the home can't be written by its group or others (who could rename the folders below; sshd's StrictModes refuses
 *   such a home for keys too), counting a link to the home as the folder it points to;
 * - `~/.<exe>` and `~/.<exe>/jobs` are refused when they are a link, not a folder, or another user's; an existing one
 *   loses group and other write, a missing one is created 700;
 * - the job's own folder is new: created 700 without `-p`, so one that is already there is refused.
 * Each refusal exits UNSAFE_FOLDER.
 */
export function jobFolderGuard(runDir: string): string {
  const home = checkRunDir(runDir);
  return [
    'umask 077',
    `H=${shellQuote(home)}; X=${shellQuote(`${home}/.${brand.executableName}`)}; J="$X/jobs"; R=${shellQuote(runDir)}`,
    `[ -d "$H" ] && [ -z "$(find -H "$H" -maxdepth 0 \\( -perm -020 -o -perm -002 \\) 2>/dev/null)" ] || exit ${UNSAFE_FOLDER}`,
    `for d in "$X" "$J"; do if [ -L "$d" ]; then exit ${UNSAFE_FOLDER}; elif [ -e "$d" ]; then` +
      ` { [ -d "$d" ] && [ -O "$d" ] && chmod go-w "$d"; } || exit ${UNSAFE_FOLDER};` +
      ` else mkdir -m 700 -- "$d" || exit ${UNSAFE_FOLDER}; fi; done`,
    `mkdir -m 700 -- "$R" || exit ${UNSAFE_FOLDER}`,
    '',
  ].join('\n');
}

export function createJobRunner(): JobRunner {
  return {
    async start({ session, runDir, marker, text, signal }) {
      const files = jobFiles(runDir);
      const code = await uploadDetached(session, {
        files,
        marker,
        text,
        precondition: jobFolderGuard(runDir),
        ...(signal === undefined ? {} : { signal }),
      });
      if (code === UNSAFE_FOLDER)
        throw suiteError(
          'TOOL_FAILED',
          `The job’s folder on the server isn’t safe to run from: ~/.${brand.executableName} or its jobs folder is a link, belongs to another user, or others can write to the home folder.`,
          { hint: 'Fix the folder’s owner and permissions on the server (or remove it), then apply again.' },
        );
      if (code !== 0) throw suiteError('TOOL_FAILED', 'Could not write the job script on the server.');
      if (signal?.aborted) throw suiteError('CANCELLED', 'The job was cancelled before it started.');
      const { pid, offset } = await launchDetached(session, files, runDir, 'job');
      return handle(session, { runDir, pid, marker, fromOffset: offset, live: true });
    },

    async attach({ session, runDir, fromOffset }) {
      checkRunDir(runDir);
      const { marker, pid, live } = await attachDetached(session, jobFiles(runDir), 'job');
      return handle(session, { runDir, pid, marker, fromOffset, live });
    },
  };
}
