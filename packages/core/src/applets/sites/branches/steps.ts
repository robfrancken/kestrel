import path from 'node:path';

import { isSuiteError, suiteError, type EgressPurpose, type SiteBranch } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { readTextNoFollow } from '#core/files/read';
import { killPidTree } from '#core/jobs/process-tree';
import type { SiteRecord } from '#core/store/types';
import { gitEnv } from '#core/util/local-git';
import { commandFor } from '../argv';
import type { SiteLogs } from '../logs';
import { spawnSiteProcess } from '../spawn';
import { programFor, siteTools, type SiteContext } from '../view';
import type { DatabaseSql } from './database';
import { rewriteEnv, untrustedEnv } from './env';
import { checkCommit } from './commit';
import { cloneInside, copyInside, holdFiles, regularFileInside, writeInside } from './files';
import {
  checkoutArgs,
  fetchArgs,
  refDeleteArgs,
  SHA,
  worktreeAddArgs,
  worktreeRemoveArgs,
  type GitQueries,
} from './git';
import { databaseRecord, type BranchJob, type JobStep } from './job';
import type { EngineRun } from './snapshots';
import { commandLine } from './recipe';
import type { RunStep } from './runner';

// Local sites design §9.1 and §9.2: what each step of a job does. Commands run as the site's processes do (argv only,
// their own process group, the site's PHP and Node first on PATH, output to the run's log file), and a cancel kills
// the running one's process tree. The core's own writes in the worktree go through files.ts.

/** The run's log: one file per branch site, next to its processes' logs. */
export const RUN_LOG = 'branch-run';

/** How long a cancelled step's process gets before SIGKILL. */
const STOP_GRACE_MS = 3000;

export interface StepDeps {
  git: { binary: string; queries: GitQueries };
  egress: Pick<EgressGate, 'allow' | 'noteUse'>;
  database: DatabaseSql;
  /** The snapshot engine (WP 13.19d), as the run's window asks it. */
  snapshots: {
    /** Runs an engine action of the job while it is still the one its plan showed (snapshots.ts' runEngine). */
    run(run: EngineRun, siteId: string, signal: AbortSignal): Promise<void>;
    /** The seeded snapshot after seeding: why it wasn't taken, or null (snapshots.ts' takeSeeded). */
    seeded(
      siteId: string,
      target: { connectionId: string; database: string },
      siteRoot: string,
      signal: AbortSignal,
    ): Promise<string | null>;
  };
  sites: {
    launch(siteId: string): Promise<void>;
    stop(siteId: string): Promise<void>;
    forget(siteId: string): Promise<void>;
    context(record: SiteRecord): Promise<SiteContext>;
    logs: Pick<SiteLogs, 'open' | 'note'>;
  };
  record(siteId: string): SiteRecord | null;
  /** Saves the commit the branch site serves, once the fetch or the worktree says which. */
  setHead(siteId: string, head: { sha: string; subject: string; fetchedAt: string | null }): void;
  /** Saves the branch site's database once it exists, or null once it is dropped. */
  setDatabase(siteId: string, database: SiteBranch['database']): void;
  /** Grants the `database` path to a SQLite file the run created, so opening it needs no re-pick (§6.3). */
  grantDatabase(file: string): Promise<void>;
  /** Serialises fetches per repository, so a fetch's ref is read before another fetch replaces it. */
  exclusive<T>(repository: string, run: () => Promise<T>): Promise<T>;
  readText(file: string): Promise<string | null>;
  exists(file: string): Promise<boolean>;
  now(): string;
  platform: NodeJS.Platform;
}

/** Runs `argv` (its program resolved) in `cwd`, writing to the run log; rejects TOOL_FAILED on a non-zero exit. */
async function exec(
  deps: StepDeps,
  siteId: string,
  argv: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<void> {
  const [program, ...args] = argv;
  const name = path.basename(program!);
  if (signal.aborted) throw suiteError('CANCELLED', `${name} was not started: the run was cancelled`);
  await deps.sites.logs.note(siteId, RUN_LOG, `— ${commandLine([name, ...args])} —`);
  const output = await deps.sites.logs.open(siteId, RUN_LOG);
  let spawned;
  try {
    spawned = await spawnSiteProcess(commandFor(program!, args, deps.platform), {
      cwd,
      env,
      output: output.fd,
    });
  } catch {
    throw suiteError('TOOL_FAILED', `${name} could not be started`, { data: { reason: 'spawnFailed' } });
  } finally {
    await output.close();
  }
  const kill = () => killPidTree(spawned.pid, STOP_GRACE_MS);
  // A cancel that came while the process was being started has fired already: stop it now.
  if (signal.aborted) kill();
  else signal.addEventListener('abort', kill, { once: true });
  try {
    const code = await spawned.exited;
    if (code !== 0) throw suiteError('TOOL_FAILED', `${name} exited with code ${code ?? 'unknown'}`);
  } finally {
    signal.removeEventListener('abort', kill);
  }
}

/** The main site's folder, from where the branch site sits in the worktree. */
const mainRootOf = (job: BranchJob): string =>
  path.join(job.repository, path.relative(job.worktree, job.siteRoot));

/** The largest lockfile compared; a bigger one is installed from, not cloned. */
const MAX_LOCKFILE_BYTES = 32 * 1024 * 1024;

/**
 * A lockfile's text; null when it is missing, too big, or not a regular file. The branch's is the branch's own: a
 * committed link to /dev/urandom or a FIFO is never followed or read.
 */
const lockfileText = (file: string): Promise<string | null> => readTextNoFollow(file, MAX_LOCKFILE_BYTES);

/** Whether two lockfiles have the same text; false when either can't be read (lockfileText). */
async function sameLockfile(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([lockfileText(a), lockfileText(b)]);
  return left !== null && left === right;
}

export function jobSteps(job: BranchJob, siteId: string, deps: StepDeps): RunStep[] {
  let fetched: string | null = null;
  let fetchedAt: string | null = null;
  /** An update's lockfiles as they were before the checkout, by name. */
  const before = new Map<string, string | null>();
  /** Set once an update's checkout starts moving the worktree's files to the new commit. */
  let moved = false;
  const git = (args: string[], cwd: string, signal: AbortSignal) =>
    exec(deps, siteId, [deps.git.binary, ...args], cwd, gitEnv(), signal);

  /** A command of the site's, `{php}` and `{pm}` filled and its program found, run in the branch site's folder. */
  async function command(argv: readonly string[], signal: AbortSignal): Promise<void> {
    const record = deps.record(siteId);
    if (!record) throw suiteError('NOT_FOUND', 'The branch site is gone');
    // {pm} is the plan's package manager, so the command that runs is the one approved.
    const tools = siteTools(await deps.sites.context(record), argv, deps.platform, {
      everyRuntime: true,
      pm: job.pm,
    });
    const filled = argv.map((token) =>
      token.replaceAll('{php}', tools.php ?? '').replaceAll('{pm}', tools.pm ?? ''),
    );
    const [first = '', ...args] = filled;
    const program = programFor(argv[0] ?? '', first, job.siteRoot, tools.env, deps.platform);
    await exec(deps, siteId, [program, ...args], job.siteRoot, tools.env, signal);
  }

  async function headAt(sha: string, fetchedAt: string | null): Promise<void> {
    deps.setHead(siteId, { sha, subject: await deps.git.queries.subject(job.repository, sha), fetchedAt });
  }

  const run = (step: JobStep): RunStep['run'] => {
    switch (step.do) {
      case 'fetch':
        return (signal) =>
          deps.exclusive(job.repository, async () => {
            const purpose: EgressPurpose = {
              applet: 'sites',
              reason: 'git',
              source: { kind: 'site', id: siteId },
            };
            const endpoint = step.endpoint;
            // §4.8: git connects from its own process, so the ledger lists its host here, as pg_dump's is.
            const rule = endpoint && deps.egress.allow({ ...endpoint, purpose });
            try {
              if (endpoint) deps.egress.noteUse(endpoint, purpose);
              await git(fetchArgs(step.ref, step.into), job.repository, signal);
            } finally {
              rule?.revoke();
            }
            fetched = await deps.git.queries.commit(job.repository, step.into);
            if (fetched === null) throw suiteError('TOOL_FAILED', `git fetched no commit for ${step.ref}`);
            // What the user approved is the commit they reviewed: someone may have pushed since.
            if (step.expected !== null && fetched !== step.expected)
              throw suiteError(
                'INVALID_INPUT',
                `The pull request moved to ${fetched.slice(0, 7)} since you reviewed it; run it again`,
              );
            fetchedAt = deps.now();
            // An update's site serves the old commit until the checkout moves it.
            if (job.kind !== 'update') await headAt(fetched, fetchedAt);
            return undefined;
          });
      case 'worktree':
        return async (signal) => {
          // A fetched run checks out the commit the fetch checked, not whatever its ref holds by now.
          const commit = fetched ?? step.commit;
          await git(worktreeAddArgs(job.worktree, commit), job.repository, signal);
          if (fetched === null) await headAt(commit, null);
          return undefined;
        };
      case 'checkout':
        return async (signal) => {
          const commit = fetched ?? step.commit;
          if (!SHA.test(commit)) throw suiteError('INVALID_INPUT', 'There is no commit to check out');
          // Review of #305: git switch replaces ignored files without a word, so the commit is read first, and the
          // .env and SQLite file are checked again before any command.
          await checkCommit(deps.git.queries, job.repository, commit, {
            worktree: job.worktree,
            siteRoot: job.siteRoot,
            keep: step.keep,
            facts: step.facts,
          });
          const unchanged = await holdFiles(job.worktree, step.keep);
          for (const other of job.steps)
            if (other.do === 'reinstall')
              before.set(other.lockfile, await lockfileText(path.join(job.siteRoot, other.lockfile)));
          moved = true;
          await git(checkoutArgs(commit), job.worktree, signal);
          await headAt(commit, fetchedAt);
          await unchanged();
          return undefined;
        };
      case 'env':
        return async () => {
          const text = await deps.readText(step.source);
          if (text === null) throw suiteError('IO_ERROR', `${step.source} can no longer be read`);
          // Withheld from what the file holds now, not from what the plan read: a key added since is left out too.
          const env = step.withhold ? untrustedEnv(text, step.changes) : rewriteEnv(text, step.changes);
          await writeInside(job.worktree, path.join(job.siteRoot, '.env'), env);
          return undefined;
        };
      case 'dependencies':
        return async (signal) => {
          const main = mainRootOf(job);
          const same =
            (await deps.exists(path.join(main, step.folder))) &&
            (await sameLockfile(path.join(main, step.lockfile), path.join(job.siteRoot, step.lockfile)));
          if (
            same &&
            (await cloneInside(
              job.worktree,
              path.join(main, step.folder),
              path.join(job.siteRoot, step.folder),
            ))
          )
            return undefined;
          await command(step.install, signal);
          return undefined;
        };
      case 'database':
        return async (signal) => {
          const db = job.database!;
          if (step.engine !== undefined) {
            // The snapshot engine's clone of the main database, or its restore of the seeded snapshot.
            await deps.snapshots.run(step.engine, siteId, signal);
          } else if (db.engine === 'sqlite') {
            if (db.copyFrom !== null) await copyInside(job.worktree, db.copyFrom, db.file!);
            else await writeInside(job.worktree, db.file!, '');
            // The file the core just made inside the worktree, and only it: still a regular file there.
            await regularFileInside(job.worktree, db.file!);
            await deps.grantDatabase(db.file!);
          } else {
            if (step.recreate) {
              await deps.database.drop(db.connectionId!, db.engine, db.name);
              // Gone until CREATE succeeds: remove and reset then have nothing to drop.
              deps.setDatabase(siteId, null);
            }
            await deps.database.create(db.connectionId!, db.engine, db.name);
          }
          deps.setDatabase(siteId, databaseRecord(db));
          return undefined;
        };
      case 'snapshot':
        return async (signal) => {
          const db = job.database!;
          const skipped = await deps.snapshots.seeded(
            siteId,
            { connectionId: db.connectionId!, database: db.name },
            job.siteRoot,
            signal,
          );
          return skipped === null ? undefined : { skipped };
        };
      case 'removeSnapshots':
        return async (signal) => {
          if (step.runs.length === 0) return { skipped: step.kept ?? 'No snapshots to remove' };
          for (const run of step.runs)
            await deps.snapshots.run(run, siteId, signal).catch((error: unknown) => {
              // Removed since the plan (by the Snapshots tab, or the hourly sweep): nothing left to do.
              if (!isSuiteError(error) || error.code !== 'NOT_FOUND') throw error;
            });
          return undefined;
        };
      case 'reinstall':
        return async (signal) => {
          const after = await lockfileText(path.join(job.siteRoot, step.lockfile));
          if (
            after !== null &&
            after === before.get(step.lockfile) &&
            (await deps.exists(path.join(job.siteRoot, step.folder)))
          )
            return { skipped: `${step.lockfile} didn’t change` };
          await command(step.install, signal);
          return undefined;
        };
      case 'command':
        return async (signal) => {
          await command(step.argv, signal);
          return undefined;
        };
      case 'start':
        return async () => {
          await deps.sites.launch(siteId);
          return undefined;
        };
      case 'stop':
        return async () => {
          await deps.sites.stop(siteId);
          return undefined;
        };
      case 'restart':
        return async () => {
          await deps.sites.stop(siteId);
          await deps.sites.launch(siteId);
          return undefined;
        };
      case 'dropDatabase':
        return async () => {
          if (step.skip !== null) return { skipped: step.skip };
          const db = job.database!;
          await deps.database.drop(db.connectionId!, db.engine, db.name);
          return undefined;
        };
      case 'removeWorktree':
        return async (signal) => {
          if (step.skip !== null) return { skipped: step.skip };
          await git(worktreeRemoveArgs(job.worktree, step.force), job.repository, signal);
          return undefined;
        };
      case 'removeRef':
        return async (signal) => {
          await git(refDeleteArgs(step.ref), job.repository, signal);
          return undefined;
        };
      case 'forget':
        return async () => {
          await deps.sites.forget(siteId);
          return undefined;
        };
    }
  };
  /**
   * Once an update's checkout moved the worktree, a step that fails or is cancelled stops the site: its processes would
   * otherwise go on with the old commit's code loaded over the new commit's files (review of #305). The record names
   * the commit the worktree has.
   */
  const stopsAfterCheckout =
    (step: RunStep['run']): RunStep['run'] =>
    async (signal) => {
      const stop = () => deps.sites.stop(siteId).catch(() => undefined);
      try {
        const result = await step(signal);
        if (moved && signal.aborted) await stop();
        return result;
      } catch (error) {
        if (moved) await stop();
        throw error;
      }
    };
  return job.steps.map((step) => ({ id: step.id, run: stopsAfterCheckout(run(step)) }));
}
