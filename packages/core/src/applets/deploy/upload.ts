import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';

import { DEPLOY_PLAN_COMMITS_MAX, suiteError, toolData, type DeployCommit } from '@suite/contracts';

import { findGit, gitEnv, rawBlobOptions, runGit } from '#core/util/local-git';
import { TarCheck, type TarSummary } from './tar-check';

// The upload source (deploy Phase 2 plan PR 18, DEPLOY-29; Q7: off unless the recipe says `source: 'upload'`): the
// release comes from this machine instead of a fetch on the Server. A deploy ref resolves in the Project folder's
// repository by the stage's rules (a branch, a tag, or a full SHA one of them contains; this machine's branches, never
// a code host's other refs), and the commits since the live release are listed here, as the stage's fetch lists them
// there. What goes up is `git archive` of that commit, run in the Project folder: the commit's tracked files below it,
// never the working tree or an untracked file, without any `.env` or `.env.*` file and without a committed vendor/
// (the build makes it on the Server). Each file goes up as committed, as a fetch on the Server would deliver it: this
// machine's line-ending settings and filter drivers (an unlocked git-crypt's smudge) don't apply, and neither do replace
// refs; the commit's own `.gitattributes` still do (export-ignore, export-subst, eol). It is checked header by header as
// it streams (tar-check.ts), at most UPLOAD_MAX_BYTES, and goes over the deploy's SSH session as data. git runs as argv
// with deployGitEnv(): no shell, no prompt.

/** The largest release an upload sends. */
export const UPLOAD_MAX_BYTES = 256 * 1024 * 1024;

/** What `git archive` takes of the commit: the Project folder, without .env files or folders or a committed vendor/. */
export const ARCHIVE_PATHSPEC: readonly string[] = [
  '.',
  ':(exclude,glob)**/.env',
  ':(exclude,glob)**/.env.*',
  ':(exclude,glob)**/.env/**',
  ':(exclude)vendor',
];

/** gitEnv(), and the objects themselves: `git replace` can't swap the tree or the commits listed. */
const deployGitEnv = (): NodeJS.ProcessEnv => ({ ...gitEnv(), GIT_NO_REPLACE_OBJECTS: '1' });

const QUERY_TIMEOUT_MS = 30_000;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** A commit as `git log` prints it for the plan, the fields apart, the subject last. */
const COMMIT_FORMAT = '--format=%H%x1f%cI%x1f%an%x1f%s';
/** Each commit of a `git log -p` on its own line after a record separator. */
const ADDED_FORMAT = '--format=%x1e%H';
/** The added files' text deploy.pending reads at most, every listed commit's together. */
const PATCH_MAX_BYTES = 16 * 1024 * 1024;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

/** The commit an upload deploys and the commits since the live release, as the stage's `commits` event says them. */
export interface UploadCommits {
  commit: DeployCommit;
  commits: DeployCommit[];
  more: number;
}

export interface LocalSource {
  /** The Project folder the archive is taken in (main's box shows it as "Uploads from"). */
  root: string;
  /** The commit `ref` names, by the stage's rules; NOT_FOUND when none. */
  resolve(ref: string): Promise<string>;
  /** `sha` and the commits since `previous` (when this repository has it), at most DEPLOY_PLAN_COMMITS_MAX of them. */
  commits(sha: string, previous: string | null): Promise<UploadCommits>;
  /** `git archive` of `sha`, checked as it streams, handed to `send`; resolves with its size and SHA-256. */
  send(sha: string, send: (archive: Readable) => Promise<void>): Promise<TarSummary>;
  /**
   * deploy.pending: the commits `sha` has and `live` hasn't (the newest of `sha`'s without `live`), at most
   * DEPLOY_PLAN_COMMITS_MAX, each with the files it adds below `folder` (none when null) and their text; null when this
   * repository hasn't `live`.
   */
  unreleased(sha: string, live: string | null, folder: string | null): Promise<UnreleasedCommits | null>;
}

/** A file a commit adds, as committed. */
export interface AddedFile {
  path: string;
  text: string;
}

export interface UnreleasedCommits {
  commits: (DeployCommit & { added: AddedFile[] })[];
  more: number;
}

const notFound = (what: string, root: string) =>
  suiteError('NOT_FOUND', `No branch, tag or commit named ${what} in ${root}`, {
    hint: 'Upload deploys this machine’s branches and tags: check out or fetch the branch first.',
  });

/** One `git log` line as a commit, cut to the contract's lengths without control characters. */
function commitOf(line: string): DeployCommit | null {
  const [sha = '', at = '', author = '', ...subject] = line.split('\u001f');
  if (!SHA.test(sha)) return null;
  const clean = (text: string, max: number) => Array.from(text.replace(CONTROL, ' ')).slice(0, max).join('');
  return { sha, at, author: clean(author, 256), subject: clean(subject.join(' '), 1000) };
}

/**
 * Each commit's added files and their text, from `git log -p` with ADDED_FORMAT: a file's text is its `+` lines after
 * the `@@` of its one hunk, so a line of the file that starts with `++` is never taken for a header.
 */
function addedFiles(patch: string): Map<string, AddedFile[]> {
  const bySha = new Map<string, AddedFile[]>();
  for (const chunk of patch.split('\u001e').slice(1)) {
    const [sha = '', ...lines] = chunk.split('\n');
    const files: { path: string; lines: string[] }[] = [];
    let file: { path: string; lines: string[] } | null = null;
    let header = false;
    for (const line of lines) {
      if (line.startsWith('diff --git ')) [file, header] = [null, true];
      else if (header && line.startsWith('+++ b/')) files.push((file = { path: line.slice(6), lines: [] }));
      else if (header && line.startsWith('@@')) header = false;
      else if (!header && file !== null && line.startsWith('+')) file.lines.push(line.slice(1));
    }
    bySha.set(
      sha.trim(),
      files.map(({ path, lines: text }) => ({ path, text: text.join('\n') })),
    );
  }
  return bySha;
}

/** The upload source of the Project folder `root`, with the git on this machine (TOOL_NOT_FOUND without one). */
export function localSource(root: string, binary: string | null = findGit()): LocalSource {
  const missing = () =>
    suiteError('TOOL_NOT_FOUND', 'git was not found', { hint: 'Install git.', data: { ...toolData('git') } });
  if (binary === null) throw missing();
  const git = async (args: string[], maxBuffer = 1024 * 1024): Promise<string | null> => {
    const { code, stdout } = await runGit(binary, args, root, {
      timeoutMs: QUERY_TIMEOUT_MS,
      maxBuffer,
      missing,
      env: deployGitEnv(),
    });
    return code === 0 ? stdout.trim() : null;
  };
  const commit = async (rev: string): Promise<string | null> => {
    const sha = await git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`]);
    return sha !== null && SHA.test(sha) ? sha : null;
  };
  /** The commit the ref named exactly `refname` points at, a tag peeled; never git's guess at a short name. */
  const exactRef = async (refname: string): Promise<string | null> => {
    const id = await git(['show-ref', '--verify', '--hash', '--', refname]);
    return id !== null && SHA.test(id) ? commit(id) : null;
  };
  /** The newest commits `revs` names, at most DEPLOY_PLAN_COMMITS_MAX, and how many more it has. */
  const newest = async (revs: string): Promise<{ commits: DeployCommit[]; more: number }> => {
    const total = Number((await git(['rev-list', '--count', '--end-of-options', revs, '--'])) ?? '0');
    const commits = (
      (await git(['log', `-n${DEPLOY_PLAN_COMMITS_MAX}`, COMMIT_FORMAT, '--end-of-options', revs, '--'])) ??
      ''
    )
      .split('\n')
      .map(commitOf)
      .filter((c): c is DeployCommit => c !== null);
    return { commits, more: Math.max(0, total - commits.length) };
  };
  return {
    root,

    async resolve(ref) {
      if (SHA.test(ref)) {
        // A full SHA deploys only when a branch or tag contains it, as on the Server.
        const contained = await git([
          'for-each-ref',
          '--count=1',
          `--contains=${ref}`,
          '--format=%(refname)',
          '--',
          'refs/heads/',
          'refs/tags/',
        ]);
        if ((await commit(ref)) !== ref || !contained) throw notFound(ref, root);
        return ref;
      }
      // Branches and tags only: never a code host's other refs (refs/pull/*), which nobody merged. Each by its exact
      // name, as the Server's fetch takes it: git's own guesses would take refs/refs/heads/x for refs/heads/x.
      if (ref.startsWith('refs/') && !/^refs\/(?:heads|tags)\//.test(ref)) throw notFound(ref, root);
      for (const candidate of ref.startsWith('refs/') ? [ref] : [`refs/heads/${ref}`, `refs/tags/${ref}`]) {
        const found = await exactRef(candidate);
        if (found !== null) return found;
      }
      throw notFound(ref, root);
    },

    async commits(sha, previous) {
      const head = commitOf((await git(['log', '-1', COMMIT_FORMAT, '--end-of-options', sha, '--'])) ?? '');
      if (head === null) throw notFound(sha, root);
      const since = previous !== null && SHA.test(previous) ? await commit(previous) : null;
      if (since === null) return { commit: head, commits: [], more: 0 };
      return { commit: head, ...(await newest(`${since}..${sha}`)) };
    },

    async unreleased(sha, live, folder) {
      const since = live === null ? null : SHA.test(live) ? await commit(live) : null;
      if (live !== null && since === null) return null;
      const { commits, more } = await newest(since === null ? sha : `${since}..${sha}`);
      if (folder === null || commits.length === 0)
        return { commits: commits.map((c) => ({ ...c, added: [] })), more };
      // Only the listed commits, each on its own (no walk, so a merge shows nothing it merged), only files they add.
      const patch = await git(
        [
          '-c',
          'core.quotePath=false',
          'log',
          '--no-walk=unsorted',
          '--diff-filter=A',
          '--no-renames',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '-p',
          ADDED_FORMAT,
          '--end-of-options',
          ...commits.map((c) => c.sha),
          '--',
          folder,
        ],
        PATCH_MAX_BYTES,
      );
      if (patch === null)
        throw suiteError('TOOL_FAILED', `git couldn’t list the files the commits add in ${root}`);
      const added = addedFiles(patch);
      return { commits: commits.map((c) => ({ ...c, added: added.get(c.sha) ?? [] })), more };
    },

    async send(sha, send) {
      if (!SHA.test(sha)) throw new Error('An upload archives a full SHA');
      // Each blob as committed: no line-ending conversion and no filter driver from this machine's config (an unlocked
      // git-crypt's smudge would upload plaintext, a required process filter would fail the archive).
      const raw = await rawBlobOptions(binary, root, { env: deployGitEnv() });
      const child = spawn(binary, [...raw, 'archive', '--format=tar', sha, '--', ...ARCHIVE_PATHSPEC], {
        cwd: root,
        env: deployGitEnv(),
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      const check = new TarCheck({ maxBytes: UPLOAD_MAX_BYTES, commit: sha });
      const exited = new Promise<void>((resolve, reject) => {
        child.on('error', (error) =>
          reject((error as NodeJS.ErrnoException).code === 'ENOENT' ? missing() : error),
        );
        child.on('close', (code) =>
          code === 0
            ? resolve()
            : reject(
                suiteError(
                  'TOOL_FAILED',
                  `git archive of ${sha.slice(0, 7)} exited with ${code ?? 'a signal'}`,
                ),
              ),
        );
      }).catch((error: unknown) => {
        check.destroy(error as Error);
        throw error;
      });
      // The check's refusal fails the upload even when `send` stopped reading without seeing it.
      const refused: { error: Error | null } = { error: null };
      check.on('error', (error) => (refused.error ??= error));
      child.stdout.on('error', (error) => check.destroy(error));
      child.stdout.pipe(check);
      const sending = send(check);
      try {
        await Promise.all([sending, exited]);
        if (refused.error !== null) throw refused.error;
      } catch (error) {
        child.kill();
        check.destroy();
        await Promise.allSettled([sending, exited]);
        throw error;
      }
      return check.summary();
    },
  };
}
