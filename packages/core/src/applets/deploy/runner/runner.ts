import {
  DEPLOY_ID_PATTERN,
  DeployLockStateSchema,
  DeployPathSchema,
  DeployReleaseIdSchema,
  suiteError,
  type DeployLockedData,
  type DeployStrategy,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { deployGitDir, deployMetaDir, deployRunDir, SCRIPT_NEEDS_A_CLONE, stageStrategy } from './layout';
import { newReadMarker, parseRead, readScript } from './read';
import { parseStageOutcome, StageStreamParser } from './stream';
import type { DeployRunner, StageEvent, StageHandle, StageName, StageOutcome, StageScript } from './types';

// Start, follow, cancel and re-attach (deploy applet design §3.4 and §3.7, D2). The core uploads a stage script over
// the session's stdin (no SFTP), starts it detached under setsid nohup bash with its output appended to the run's log,
// and follows the log with tail --pid, counting bytes so a dropped connection resumes where it stopped. The stage's
// process group id is its pid. Every remote command is built here from shellQuote'd values, the run's validated ids
// and integers, and runs under bash (`bash -c`), whatever the account's login shell is.

/** How long a cancel waits for the stage's own TERM trap before it sends KILL (§3.7). */
export const CANCEL_GRACE_MS = 10_000;
const STATUS_POLL_MS = 500;
const PID_WAIT_TRIES = 50; // × 0.1 s on the server
/** The upload's exit code when a script stage's path has no `.git` folder of its own to hold the metadata folder. */
const NOT_A_CHECKOUT = 3;

const bash = (script: string): string => `bash -c ${shellQuote(script)}`;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function run(session: SshSession, script: string, what: string): Promise<string> {
  const result = await session.exec(bash(script));
  // The server's stderr stays out of the error: remote output can echo what it shouldn't (reviewing-for-security #9).
  if (result.code !== 0)
    throw suiteError('TOOL_FAILED', `Could not ${what} on the server (exit ${result.code ?? 'signal'}).`);
  return result.stdout;
}

function stageFiles(runDir: string, stage: StageName) {
  return {
    script: `${runDir}/${stage}.sh`,
    marker: `${runDir}/${stage}.marker`,
    pid: `${runDir}/${stage}.pid`,
    status: `${runDir}/${stage}.status`,
    log: `${runDir}/log`,
  };
}

/**
 * Writes the script and its marker into the run folder (mode 700, files 600) over stdin. A script stage's run folder
 * is in the checkout's .git (layout.ts), which must already be a folder and not a link: `mkdir -p` never creates a
 * .git, and never follows one out of the checkout.
 */
async function upload(session: SshSession, script: StageScript, signal?: AbortSignal): Promise<void> {
  const files = stageFiles(script.runDir, script.stage);
  const git = shellQuote(deployGitDir(script.path));
  const checkout =
    stageStrategy(script.stage) === 'script'
      ? `[ -d ${git} ] && [ ! -L ${git} ] || exit ${NOT_A_CHECKOUT}; `
      : '';
  const command = bash(
    `${checkout}mkdir -p -- ${shellQuote(script.runDir)} && chmod 700 ${shellQuote(script.runDir)} && umask 077 && ` +
      `printf '%s\\n' ${shellQuote(script.marker)} > ${shellQuote(files.marker)} && cat > ${shellQuote(files.script)}`,
  );
  const remote = await session.spawn(command, signal === undefined ? {} : { signal });
  // The script may still be streaming in when a failed command closes the channel.
  remote.stdin.on('error', () => undefined);
  remote.stdout.resume();
  remote.stderr.resume();
  remote.stdin.end(script.text);
  const { code } = await remote.exited;
  if (checkout !== '' && code === NOT_A_CHECKOUT)
    throw suiteError('TOOL_FAILED', `${script.path} is not a git checkout. ${SCRIPT_NEEDS_A_CLONE}.`);
  if (code !== 0)
    throw suiteError('TOOL_FAILED', `Could not write the ${script.stage} script on the server.`);
}

/** Starts the stage detached and answers its pid, which the script writes first thing. */
/**
 * Starts the stage detached and answers its pid, which the script writes first thing, and the log's size before it
 * started: an activate stage follows the run's log from there, so prepare's lines aren't read again.
 */
async function launch(session: SshSession, script: StageScript): Promise<{ pid: number; offset: number }> {
  const files = stageFiles(script.runDir, script.stage);
  const log = shellQuote(files.log);
  const out = await run(
    session,
    `cd -- ${shellQuote(script.path)} && rm -f -- ${shellQuote(files.status)} ${shellQuote(files.pid)} && ` +
      `if [ -f ${log} ]; then wc -c < ${log}; else echo 0; fi && ` +
      `(setsid nohup bash ${shellQuote(files.script)} </dev/null >>${log} 2>&1 &) && ` +
      `for _ in $(seq ${PID_WAIT_TRIES}); do [ -s ${shellQuote(files.pid)} ] && break; sleep 0.1; done; ` +
      `cat -- ${shellQuote(files.pid)}`,
    `start the ${script.stage} stage`,
  );
  const [offset = '', pid = ''] = out.split('\n').map((line) => line.trim());
  if (!/^\d+$/.test(offset) || !/^\d+$/.test(pid) || Number(pid) <= 1)
    throw suiteError('TOOL_FAILED', `The ${script.stage} stage did not start.`);
  return { pid: Number(pid), offset: Number(offset) };
}

/**
 * Bash that runs `command` only while the process `pidWord` names is still this stage's script (`ps` shows its path):
 * a pid can be reused. `pidWord` is a shell word: a quoted number, or "$p".
 */
function ifOurs(pidWord: string, scriptPath: string, command: string): string {
  return `S=${shellQuote(scriptPath)}; case "$(ps -o args= -p ${pidWord} 2>/dev/null)" in *"$S"*) ${command} ;; esac; true`;
}

async function readStatus(session: SshSession, status: string): Promise<StageOutcome | null> {
  const result = await session.exec(bash(`cat -- ${shellQuote(status)} 2>/dev/null || true`));
  try {
    return parseStageOutcome(JSON.parse(result.stdout.trim()));
  } catch {
    return null;
  }
}

/** What cleanupScript prints when the lock it was told to expect is no longer exactly that one. */
const LOCK_CHANGED = 'lock-changed';

/**
 * Removes the run's unfinished release (never the live one) and its lock, if the lock is the run's. `unfinished` also
 * removes every release this run prepared and never activated, by its metadata: a prepare killed before its trap ran,
 * when the release id never reached this follower (it re-attached after the `release` event). With `lock`, nothing
 * is removed unless the lock is still that deploy's in that state since that time (an activate rewrites both), and the
 * script prints LOCK_CHANGED instead.
 */
function cleanupScript(
  path: string,
  strategy: DeployStrategy,
  deployId: string,
  releaseId: string | null,
  options: { unfinished?: boolean; lock?: Pick<DeployLockedData, 'state' | 'since'> } = {},
): string {
  const meta = deployMetaDir(path, strategy);
  /** `name=<the lock owner's string field key>`. */
  const field = (name: string, key: string) =>
    `${name}=$(sed -n 's/.*"${key}":"\\([^"]*\\)".*/\\1/p' -- "$M/lock/owner.json" 2>/dev/null | head -n 1)`;
  const lines = [
    `P=${shellQuote(path)}; M=${shellQuote(meta)}; D=${shellQuote(deployId)}`,
    `h=$(sed -n 's/.*"deployId":"\\([A-Za-z0-9_-]*\\)".*/\\1/p' -- "$M/lock/owner.json" 2>/dev/null | head -n 1)`,
  ];
  if (options.lock)
    lines.push(
      `S=${shellQuote(options.lock.state)}; T=${shellQuote(options.lock.since)}`,
      field('s', 'state'),
      field('t', 'since'),
      `if [ "$h" != "$D" ] || [ "$s" != "$S" ] || [ "$t" != "$T" ]; then echo ${LOCK_CHANGED}; exit 0; fi`,
    );
  lines.push(`if [ -n "$h" ] && [ "$h" = "$D" ]; then rm -rf -- "$M/lock"; fi`);
  if (releaseId !== null)
    lines.push(
      `R=${shellQuote(releaseId)}`,
      `if [ "$(readlink -- "$P/current" 2>/dev/null)" != "releases/$R" ]; then rm -rf -- "$P/releases/$R" "$M/releases/$R.json"; fi`,
    );
  if (options.unfinished)
    lines.push(
      'shopt -s nullglob',
      `for f in "$M"/releases/*.json; do r=$(basename -- "$f" .json);` +
        ` [[ "$r" =~ ^[0-9]{8}-[0-9]{6}-[0-9a-f]{7,40}$ ]] || continue;` +
        ` grep -qF -- "\\"deployId\\":\\"$D\\"" "$f" && grep -qF -- '"activatedAt":null' "$f" || continue;` +
        ` [ "$(readlink -- "$P/current" 2>/dev/null)" != "releases/$r" ] && rm -rf -- "$P/releases/$r" "$f"; done`,
    );
  return lines.join('\n');
}

function follow(
  session: SshSession,
  runDir: string,
  stage: StageName,
  pid: number,
  marker: string,
  fromOffset: number,
  live: boolean,
) {
  const files = stageFiles(runDir, stage);
  const parser = new StageStreamParser(marker, fromOffset);
  let cancelling: Promise<void> | null = null;

  async function* events(): AsyncGenerator<StageEvent> {
    // A stage that is still running is followed until its process ends; one that has ended is read to the end.
    const from = `-c +${shellQuote(String(fromOffset + 1))}`;
    const tail = await session.spawn(
      bash(
        live
          ? `exec tail ${from} -s 0.5 -F --pid=${shellQuote(String(pid))} -- ${shellQuote(files.log)}`
          : `exec tail ${from} -- ${shellQuote(files.log)}`,
      ),
    );
    tail.stderr.resume();
    let ended = false;
    try {
      for await (const chunk of tail.stdout as AsyncIterable<Buffer>) {
        for (const event of parser.push(chunk)) {
          yield event;
          if (event.type === 'stage') ended = true;
        }
        if (ended) break;
      }
      if (!ended) yield* parser.end();
    } finally {
      tail.kill();
    }
    if (ended) return;
    const { code } = await tail.exited;
    // tail exits 0 once the stage's process is gone; anything else is a dropped connection: attach at offset().
    if (code !== 0 && cancelling === null)
      throw suiteError('CONNECTION_LOST', 'Lost the connection while following the deploy.', {
        retryable: true,
      });
    if (cancelling !== null) await cancelling;
    const outcome = (await readStatus(session, files.status)) ?? {
      // Killed before its trap ran, and not by a cancel: nothing says how it ended.
      result: 'failed',
      failedStep: parser.currentStep(),
      exitCode: null,
      revertedTo: null,
      live: false,
    };
    yield { type: 'stage', outcome };
  }

  const cancel = (path: string, deployId: string, releaseId: () => string | null): Promise<void> =>
    (cancelling ??= (async () => {
      // Signals go to the stage's process group only while its pid is still the stage's script.
      const signal = (name: 'TERM' | 'KILL') =>
        session.exec(
          bash(
            ifOurs(
              shellQuote(String(pid)),
              files.script,
              `kill -${name} -- ${shellQuote(`-${pid}`)} 2>/dev/null`,
            ),
          ),
        );
      await signal('TERM');
      for (let waited = 0; waited < CANCEL_GRACE_MS; waited += STATUS_POLL_MS) {
        if ((await readStatus(session, files.status)) !== null) return;
        await sleep(STATUS_POLL_MS);
      }
      await signal('KILL');
      if ((await readStatus(session, files.status)) !== null) return;
      await run(
        session,
        cleanupScript(path, stageStrategy(stage), deployId, releaseId(), { unfinished: stage === 'prepare' }),
        'clean up the cancelled deploy',
      );
      const outcome: StageOutcome = {
        result: 'cancelled',
        failedStep: null,
        exitCode: null,
        revertedTo: null,
        live: false,
      };
      await run(
        session,
        `printf '%s\\n' ${shellQuote(JSON.stringify(outcome))} > ${shellQuote(files.status)}`,
        'record the cancel',
      );
    })());

  return { events, parser, cancel };
}

function handle(
  session: SshSession,
  input: {
    runDir: string;
    stage: StageName;
    pid: number;
    marker: string;
    fromOffset: number;
    live: boolean;
    path: string;
    deployId: string;
  },
): StageHandle {
  const followed = follow(
    session,
    input.runDir,
    input.stage,
    input.pid,
    input.marker,
    input.fromOffset,
    input.live,
  );
  let releaseId: string | null = null;
  const events = (async function* () {
    for await (const event of followed.events()) {
      if (event.type === 'release') releaseId = event.releaseId;
      yield event;
    }
  })();
  return {
    pid: input.pid,
    events,
    offset: () => followed.parser.offset(),
    cancel: () =>
      followed.cancel(input.path, input.deployId, () => (input.stage === 'prepare' ? releaseId : null)),
  };
}

/**
 * The run folder's environment path and deploy id, in the layout of the stage's strategy: `<path>/.<exe>/runs/<id>`,
 * or `<path>/.git/.<exe>/runs/<id>` for a script stage.
 */
function parseRunDir(runDir: string, stage: StageName): { path: string; deployId: string } {
  const strategy = stageStrategy(stage);
  const deployId = runDir.slice(runDir.lastIndexOf('/') + 1);
  const below = deployRunDir('', strategy, deployId); // the run folder below the environment's path
  const path = runDir.endsWith(below) ? runDir.slice(0, -below.length) : '';
  if (
    !DeployPathSchema.safeParse(path).success ||
    !DEPLOY_ID_PATTERN.test(deployId) ||
    runDir !== deployRunDir(path, strategy, deployId)
  )
    throw new Error('Not a run folder');
  return { path, deployId };
}

export function createDeployRunner(): DeployRunner {
  return {
    async start({ session, script, signal }) {
      await upload(session, script, signal);
      if (signal?.aborted) throw suiteError('CANCELLED', 'The deploy was cancelled before it started.');
      const { pid, offset } = await launch(session, script);
      return handle(session, {
        runDir: script.runDir,
        stage: script.stage,
        pid,
        marker: script.marker,
        fromOffset: offset,
        live: true,
        path: script.path,
        deployId: script.deployId,
      });
    },

    async attach({ session, runDir, stage, fromOffset }) {
      const { path, deployId } = parseRunDir(runDir, stage);
      const files = stageFiles(runDir, stage);
      // The marker, the pid, and whether that pid is still this stage's script (a pid can be reused).
      const out = await run(
        session,
        `cat -- ${shellQuote(files.marker)}; cat -- ${shellQuote(files.pid)}; ` +
          `p=$(head -n 1 -- ${shellQuote(files.pid)} 2>/dev/null); ` +
          `if [[ "$p" =~ ^[0-9]+$ ]]; then ${ifOurs('"$p"', files.script, 'echo ours')}; fi`,
        'read the deploy on the server',
      );
      const [marker = '', pid = '', ours = ''] = out.split('\n').map((line) => line.trim());
      if (!/^[0-9a-f]{32}$/.test(marker) || !/^\d+$/.test(pid) || Number(pid) <= 1)
        throw suiteError('NOT_FOUND', 'The server has no record of this deploy stage.');
      return handle(session, {
        runDir,
        stage,
        pid: Number(pid),
        marker,
        fromOffset,
        live: ours === 'ours',
        path,
        deployId,
      });
    },

    async read({ session, path, strategy }) {
      if (!DeployPathSchema.safeParse(path).success) throw new Error('A deploy path is absolute and plain');
      const marker = newReadMarker();
      return parseRead(
        await run(session, readScript(path, strategy, marker), 'read the deploy folder'),
        marker,
      );
    },

    async cleanup({ session, path, strategy, deployId, releaseId, lock }) {
      if (!DeployPathSchema.safeParse(path).success) throw new Error('A deploy path is absolute and plain');
      if (!DEPLOY_ID_PATTERN.test(deployId)) throw new Error('A deploy id is one path segment');
      if (releaseId !== null && !DeployReleaseIdSchema.safeParse(releaseId).success)
        throw new Error('Not a release id');
      if (lock && !DeployLockStateSchema.safeParse(lock.state).success) throw new Error('Not a lock state');
      const output = await run(
        session,
        cleanupScript(path, strategy, deployId, releaseId, lock ? { lock } : {}),
        'clean up the deploy',
      );
      return !output.split('\n').includes(LOCK_CHANGED);
    },
  };
}
