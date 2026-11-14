import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import {
  DEPLOY_ID_PATTERN,
  DeployLockStateSchema,
  isSuiteError,
  DeployPathSchema,
  DeployReleaseIdSchema,
  suiteError,
  type DeployLockedData,
  type DeployStrategy,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { bashCommand, runRemote } from '#core/servers/remote';
import {
  attachDetached,
  detachedFiles,
  followDetached,
  launchDetached,
  uploadDetached,
  type DetachedProtocol,
} from './detached';
import { deployGitDir, deployMetaDir, deployRunDir, SCRIPT_NEEDS_A_CLONE, stageStrategy } from './layout';
import { newReadMarker, parseRead, readScript } from './read';
import { parseStageOutcome, StageStreamParser } from './stream';
import type { DeployRunner, StageEvent, StageHandle, StageName, StageOutcome, StageScript } from './types';

// Start, follow, cancel and re-attach a deploy's stages (deploy applet design §3.4 and §3.7, D2), each a detached
// script in the run folder (detached.ts), named after its stage. A stage's log is read as StageEvents, ending with its
// `stage` event. The runner's own commands (reads and clean-ups) are bash scripts of shellQuote'd values, the run's
// validated ids and integers.

export { CANCEL_GRACE_MS } from './detached';

/** The upload's exit code when a script stage's path has no `.git` folder of its own to hold the metadata folder. */
const NOT_A_CHECKOUT = 3;

/** A stage's log: StageEvents, ending with its `stage` event, or its status file after a hard kill. */
const STAGE_PROTOCOL: DetachedProtocol<Exclude<StageEvent, { type: 'output' }>, StageOutcome> = {
  parser: (marker, fromOffset) => new StageStreamParser(marker, fromOffset),
  outcomeOf: (event) => (event.type === 'stage' ? event.outcome : null),
  parseStatus: parseStageOutcome,
  end: (outcome) => ({ type: 'stage', outcome }),
  lost: (step) => ({ result: 'failed', failedStep: step, exitCode: null, revertedTo: null, live: false }),
  what: 'deploy',
};

/**
 * Writes the script and its marker into the run folder over stdin. A script stage's run folder is in the checkout's
 * .git (layout.ts), which must already be a folder and not a link: `mkdir -p` never creates a .git, and never follows
 * one out of the checkout.
 */
async function upload(session: SshSession, script: StageScript, signal?: AbortSignal): Promise<void> {
  const git = shellQuote(deployGitDir(script.path));
  const checkout =
    stageStrategy(script.stage) === 'script'
      ? `[ -d ${git} ] && [ ! -L ${git} ] || exit ${NOT_A_CHECKOUT}; `
      : '';
  const code = await uploadDetached(session, {
    files: detachedFiles(script.runDir, script.stage),
    marker: script.marker,
    text: script.text,
    precondition: checkout,
    ...(signal === undefined ? {} : { signal }),
  });
  if (checkout !== '' && code === NOT_A_CHECKOUT)
    throw suiteError('TOOL_FAILED', `${script.path} is not a git checkout. ${SCRIPT_NEEDS_A_CLONE}.`);
  if (code !== 0)
    throw suiteError('TOOL_FAILED', `Could not write the ${script.stage} script on the server.`);
}

/**
 * The upload source (deploy Phase 2 plan PR 18): streams the archive into `<runDir>/release.tar` over stdin, the run
 * folder made as uploadDetached makes it (700, files 600). An upload that fails, on the Server or because the archive
 * was refused as it streamed, takes the run folder with it: nothing ran there yet.
 */
async function uploadArchive(
  session: SshSession,
  runDir: string,
  archive: Readable,
  signal?: AbortSignal,
): Promise<void> {
  parseRunDir(runDir, 'prepare');
  const dir = shellQuote(runDir);
  const remote = await session.spawn(
    bashCommand(
      `umask 077 && mkdir -p -- ${dir} && chmod 700 ${dir} && cat > ${shellQuote(`${runDir}/release.tar`)}`,
    ),
    signal === undefined ? {} : { signal },
  );
  remote.stdout.resume();
  remote.stderr.resume();
  try {
    await pipeline(archive, remote.stdin);
    if ((await remote.exited).code !== 0) throw new Error('cat failed');
  } catch (error) {
    remote.kill();
    await runRemote(session, `rm -rf -- ${dir}`, 'remove the unfinished upload').catch(() => undefined);
    if (signal?.aborted) throw suiteError('CANCELLED', 'The upload was cancelled');
    throw isSuiteError(error) || archive.errored === error
      ? error
      : suiteError('TOOL_FAILED', 'Could not write the release on the server.');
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
  const followed = followDetached(session, {
    files: detachedFiles(input.runDir, input.stage),
    pid: input.pid,
    marker: input.marker,
    fromOffset: input.fromOffset,
    live: input.live,
    protocol: STAGE_PROTOCOL,
  });
  let releaseId: string | null = null;
  const events = (async function* (): AsyncGenerator<StageEvent> {
    for await (const event of followed.events()) {
      if (event.type === 'release') releaseId = event.releaseId;
      yield event;
    }
  })();
  return {
    pid: input.pid,
    events,
    offset: () => followed.offset(),
    cancel: () =>
      followed.cancel(async () => {
        // Killed before its trap ran: remove what it left, then record the cancel itself.
        const prepared = input.stage === 'prepare' ? releaseId : null;
        await runRemote(
          session,
          cleanupScript(input.path, stageStrategy(input.stage), input.deployId, prepared, {
            unfinished: input.stage === 'prepare',
          }),
          'clean up the cancelled deploy',
        );
        return { result: 'cancelled', failedStep: null, exitCode: null, revertedTo: null, live: false };
      }),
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
    upload: ({ session, script, signal }) => upload(session, script, signal),

    uploadArchive: ({ session, runDir, archive, signal }) => uploadArchive(session, runDir, archive, signal),

    async start({ session, script, signal, uploaded = false }) {
      if (!uploaded) await upload(session, script, signal);
      if (signal?.aborted) throw suiteError('CANCELLED', 'The deploy was cancelled before it started.');
      const { pid, offset } = await launchDetached(
        session,
        detachedFiles(script.runDir, script.stage),
        script.path,
        `${script.stage} stage`,
      );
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
      // The marker, the pid, and whether that pid is still this stage's script (a pid can be reused).
      const { marker, pid, live } = await attachDetached(
        session,
        detachedFiles(runDir, stage),
        'deploy stage',
      );
      return handle(session, { runDir, stage, pid, marker, fromOffset, live, path, deployId });
    },

    async read({ session, path, strategy }) {
      if (!DeployPathSchema.safeParse(path).success) throw new Error('A deploy path is absolute and plain');
      const marker = newReadMarker();
      return parseRead(
        await runRemote(session, readScript(path, strategy, marker), 'read the deploy folder'),
        marker,
      );
    },

    async cleanup({ session, path, strategy, deployId, releaseId, lock }) {
      if (!DeployPathSchema.safeParse(path).success) throw new Error('A deploy path is absolute and plain');
      if (!DEPLOY_ID_PATTERN.test(deployId)) throw new Error('A deploy id is one path segment');
      if (releaseId !== null && !DeployReleaseIdSchema.safeParse(releaseId).success)
        throw new Error('Not a release id');
      if (lock && !DeployLockStateSchema.safeParse(lock.state).success) throw new Error('Not a lock state');
      const output = await runRemote(
        session,
        cleanupScript(path, strategy, deployId, releaseId, lock ? { lock } : {}),
        'clean up the deploy',
      );
      return !output.split('\n').includes(LOCK_CHANGED);
    },
  };
}
