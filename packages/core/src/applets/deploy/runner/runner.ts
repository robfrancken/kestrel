import { DEPLOY_ID_PATTERN, DeployPathSchema, DeployReleaseIdSchema, suiteError } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { deployMetaDir, deployRunDir } from './layout';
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

/** Writes the script and its marker into the run folder (mode 700, files 600) over stdin. */
async function upload(session: SshSession, script: StageScript, signal?: AbortSignal): Promise<void> {
  const files = stageFiles(script.runDir, script.stage);
  const command = bash(
    `mkdir -p -- ${shellQuote(script.runDir)} && chmod 700 ${shellQuote(script.runDir)} && umask 077 && ` +
      `printf '%s\\n' ${shellQuote(script.marker)} > ${shellQuote(files.marker)} && cat > ${shellQuote(files.script)}`,
  );
  const remote = await session.spawn(command, signal === undefined ? {} : { signal });
  // The script may still be streaming in when a failed command closes the channel.
  remote.stdin.on('error', () => undefined);
  remote.stdout.resume();
  remote.stderr.resume();
  remote.stdin.end(script.text);
  const { code } = await remote.exited;
  if (code !== 0)
    throw suiteError('TOOL_FAILED', `Could not write the ${script.stage} script on the server.`);
}

/** Starts the stage detached and answers its pid, which the script writes first thing. */
async function launch(session: SshSession, script: StageScript): Promise<number> {
  const files = stageFiles(script.runDir, script.stage);
  const out = await run(
    session,
    `cd -- ${shellQuote(script.path)} && rm -f -- ${shellQuote(files.status)} ${shellQuote(files.pid)} && ` +
      `(setsid nohup bash ${shellQuote(files.script)} </dev/null >>${shellQuote(files.log)} 2>&1 &) && ` +
      `for _ in $(seq ${PID_WAIT_TRIES}); do [ -s ${shellQuote(files.pid)} ] && break; sleep 0.1; done; ` +
      `cat -- ${shellQuote(files.pid)}`,
    `start the ${script.stage} stage`,
  );
  const pid = Number(out.trim());
  if (!Number.isInteger(pid) || pid <= 1)
    throw suiteError('TOOL_FAILED', `The ${script.stage} stage did not start.`);
  return pid;
}

async function readStatus(session: SshSession, status: string): Promise<StageOutcome | null> {
  const result = await session.exec(bash(`cat -- ${shellQuote(status)} 2>/dev/null || true`));
  try {
    return parseStageOutcome(JSON.parse(result.stdout.trim()));
  } catch {
    return null;
  }
}

/** Removes the run's unfinished release (never the live one) and its lock, if the lock is the run's. */
function cleanupScript(path: string, deployId: string, releaseId: string | null): string {
  const meta = deployMetaDir(path);
  const lines = [
    `P=${shellQuote(path)}; M=${shellQuote(meta)}; D=${shellQuote(deployId)}`,
    `h=$(sed -n 's/.*"deployId":"\\([A-Za-z0-9_-]*\\)".*/\\1/p' -- "$M/lock/owner.json" 2>/dev/null | head -n 1)`,
    `if [ -n "$h" ] && [ "$h" = "$D" ]; then rm -rf -- "$M/lock"; fi`,
  ];
  if (releaseId !== null)
    lines.push(
      `R=${shellQuote(releaseId)}`,
      `if [ "$(readlink -- "$P/current" 2>/dev/null)" != "releases/$R" ]; then rm -rf -- "$P/releases/$R" "$M/releases/$R.json"; fi`,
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
) {
  const files = stageFiles(runDir, stage);
  const parser = new StageStreamParser(marker, fromOffset);
  let cancelling: Promise<void> | null = null;

  async function* events(): AsyncGenerator<StageEvent> {
    const tail = await session.spawn(
      bash(
        `exec tail -c +${shellQuote(String(fromOffset + 1))} -s 0.5 -F --pid=${shellQuote(String(pid))} -- ${shellQuote(files.log)}`,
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
      const group = shellQuote(`-${pid}`);
      await session.exec(bash(`kill -TERM -- ${group} 2>/dev/null; true`));
      for (let waited = 0; waited < CANCEL_GRACE_MS; waited += STATUS_POLL_MS) {
        if ((await readStatus(session, files.status)) !== null) return;
        await sleep(STATUS_POLL_MS);
      }
      await session.exec(bash(`kill -KILL -- ${group} 2>/dev/null; true`));
      if ((await readStatus(session, files.status)) !== null) return;
      await run(session, cleanupScript(path, deployId, releaseId()), 'clean up the cancelled deploy');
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
    path: string;
    deployId: string;
  },
): StageHandle {
  const followed = follow(session, input.runDir, input.stage, input.pid, input.marker, input.fromOffset);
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

/** The run folder's deploy id and environment path: `<path>/.<exe>/runs/<deployId>`. */
function parseRunDir(runDir: string): { path: string; deployId: string } {
  const match = /^(\/.+)\/\.[a-z0-9-]+\/runs\/([^/]+)$/.exec(runDir);
  const path = match?.[1] ?? '';
  const deployId = match?.[2] ?? '';
  if (
    !DeployPathSchema.safeParse(path).success ||
    !DEPLOY_ID_PATTERN.test(deployId) ||
    runDir !== deployRunDir(path, deployId)
  )
    throw new Error('Not a run folder');
  return { path, deployId };
}

export function createDeployRunner(): DeployRunner {
  return {
    async start({ session, script, signal }) {
      await upload(session, script, signal);
      if (signal?.aborted) throw suiteError('CANCELLED', 'The deploy was cancelled before it started.');
      const pid = await launch(session, script);
      return handle(session, {
        runDir: script.runDir,
        stage: script.stage,
        pid,
        marker: script.marker,
        fromOffset: 0,
        path: script.path,
        deployId: script.deployId,
      });
    },

    async attach({ session, runDir, stage, fromOffset }) {
      const { path, deployId } = parseRunDir(runDir);
      const files = stageFiles(runDir, stage);
      const out = await run(
        session,
        `cat -- ${shellQuote(files.marker)}; cat -- ${shellQuote(files.pid)}`,
        'read the deploy on the server',
      );
      const [marker = '', pid = ''] = out.split('\n').map((line) => line.trim());
      if (!/^[0-9a-f]{32}$/.test(marker) || !/^\d+$/.test(pid))
        throw suiteError('NOT_FOUND', 'The server has no record of this deploy stage.');
      return handle(session, { runDir, stage, pid: Number(pid), marker, fromOffset, path, deployId });
    },

    async read({ session, path }) {
      if (!DeployPathSchema.safeParse(path).success) throw new Error('A deploy path is absolute and plain');
      const marker = newReadMarker();
      return parseRead(await run(session, readScript(path, marker), 'read the deploy folder'), marker);
    },

    async cleanup({ session, path, deployId, releaseId }) {
      if (!DeployPathSchema.safeParse(path).success) throw new Error('A deploy path is absolute and plain');
      if (!DEPLOY_ID_PATTERN.test(deployId)) throw new Error('A deploy id is one path segment');
      if (releaseId !== null && !DeployReleaseIdSchema.safeParse(releaseId).success)
        throw new Error('Not a release id');
      await run(session, cleanupScript(path, deployId, releaseId), 'clean up the deploy');
    },
  };
}
