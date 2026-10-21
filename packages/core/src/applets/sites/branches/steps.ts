import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { suiteError, type EgressPurpose } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import { killPidTree } from '#core/jobs/process-tree';
import type { SiteRecord } from '#core/store/types';
import { commandFor } from '../argv';
import type { SiteLogs } from '../logs';
import { spawnSiteProcess } from '../spawn';
import { findProgram, siteTools, type SiteContext } from '../view';
import type { DatabaseSql } from './database';
import { rewriteEnv } from './env';
import { cloneInside, copyInside, writeInside } from './files';
import { fetchArgs, gitEnv, worktreeAddArgs, worktreeRemoveArgs, type GitQueries } from './git';
import type { BranchJob, JobStep } from './job';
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
  /** Serialises fetches per repository, so FETCH_HEAD is read before another fetch replaces it. */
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
  signal.addEventListener('abort', kill, { once: true });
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

/** Whether two files have the same bytes; false when either is missing. */
async function sameBytes(a: string, b: string): Promise<boolean> {
  try {
    const [left, right] = await Promise.all([readFile(a), readFile(b)]);
    return left.equals(right);
  } catch {
    return false;
  }
}

export function jobSteps(job: BranchJob, siteId: string, deps: StepDeps): RunStep[] {
  let fetched: string | null = null;
  const git = (args: string[], cwd: string, signal: AbortSignal) =>
    exec(deps, siteId, [deps.git.binary, ...args], cwd, gitEnv(), signal);

  /** A command of the site's, `{php}` and `{pm}` filled and its program found, run in the branch site's folder. */
  async function command(argv: readonly string[], signal: AbortSignal): Promise<void> {
    const record = deps.record(siteId);
    if (!record) throw suiteError('NOT_FOUND', 'The branch site is gone');
    const tools = siteTools(await deps.sites.context(record), argv, deps.platform, true);
    const filled = argv.map((token) =>
      token.replaceAll('{php}', tools.php ?? '').replaceAll('{pm}', tools.pm ?? ''),
    );
    const [first, ...args] = filled;
    let program = first!;
    if (argv[0] !== '{php}' && argv[0] !== '{pm}') {
      const found = program.includes('/')
        ? path.join(job.siteRoot, program)
        : findProgram(program, tools.env, deps.platform);
      if (found === null)
        throw suiteError('TOOL_NOT_FOUND', `${program} was not found`, { hint: `Install ${program}.` });
      program = found;
    }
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
              await git(fetchArgs(step.ref), job.repository, signal);
            } finally {
              rule?.revoke();
            }
            fetched = await deps.git.queries.commit(job.repository, 'FETCH_HEAD');
            if (fetched === null) throw suiteError('TOOL_FAILED', `git fetched no commit for ${step.ref}`);
            await headAt(fetched, deps.now());
            return undefined;
          });
      case 'worktree':
        return async (signal) => {
          const commit = step.commit ?? fetched;
          if (commit === null) throw suiteError('INTERNAL', 'No commit to check out');
          await git(worktreeAddArgs(job.worktree, commit), job.repository, signal);
          if (step.commit !== null) await headAt(commit, null);
          return undefined;
        };
      case 'env':
        return async () => {
          const text = await deps.readText(step.source);
          if (text === null) throw suiteError('IO_ERROR', `${step.source} can no longer be read`);
          await writeInside(job.worktree, path.join(job.siteRoot, '.env'), rewriteEnv(text, step.changes));
          return undefined;
        };
      case 'dependencies':
        return async (signal) => {
          const main = mainRootOf(job);
          const same =
            (await deps.exists(path.join(main, step.folder))) &&
            (await sameBytes(path.join(main, step.lockfile), path.join(job.siteRoot, step.lockfile)));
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
        return async () => {
          const db = job.database!;
          if (db.engine === 'sqlite') {
            if (db.copyFrom !== null) await copyInside(job.worktree, db.copyFrom, db.file!);
            else await writeInside(job.worktree, db.file!, '');
            return undefined;
          }
          if (step.recreate) await deps.database.drop(db.connectionId!, db.engine, db.name);
          await deps.database.create(db.connectionId!, db.engine, db.name);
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
      case 'forget':
        return async () => {
          await deps.sites.forget(siteId);
          return undefined;
        };
    }
  };
  return job.steps.map((step) => ({ id: step.id, run: run(step) }));
}
