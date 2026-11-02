import { lstat, mkdir, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { withBrand } from '@suite/brand';
import { suiteError, type EgressPurpose, type SyncEntityKind, type SyncReason } from '@suite/contracts';
import type { AllowRule } from '@suite/egress';

import { EGRESS_REASONS } from '../egress';
import { remoteEndpoint, type RemoteEndpoint } from '../util/git-remote';
import { gitEnv, rawBlobOptions, runGit, type GitOutput } from '../util/local-git';
import { redactSecretShapes } from '../util/redact';
import { readTarget, removeEntity, writeEntity, type SyncRoot } from './folder';
import { MANIFEST_FILE, parseEntityName, SYNC_LAYOUT, SYNC_LIMITS } from './format';
import type { Transport, WriteFailure } from './transport';

// Sync through a git repository with the user's own git (WP 5.20 plan §3.7; briefs/sync-plan.md changes 5 and 6).
// Every call pins the repository (--git-dir and --work-tree), keeps no GIT_* variable from the user's environment but
// GIT_SSH and GIT_SSH_COMMAND, and switches off what could run code or hide files: hooks, every filter driver
// (clean and smudge), the attributes and exclude files, fsmonitor, signing, symlinks and every protocol but file, ssh,
// https and http. The upstream's tree is checked before anything is checked out: only the layout, README.md and
// .gitignore, no link or submodule, every blob within its cap. Exports are added with --force (an upstream .gitignore
// can't hide them) and committed with --no-verify; fetch and push note the remote's host in the Network ledger, since
// git's own sockets bypass the egress gate. Errors carry git's last words without URL credentials, the user's home or
// anything shaped like a secret.

/** Git 2.24 brought --end-of-options. */
const MIN_VERSION = [2, 24] as const;
const LOCAL_MS = 15_000;
const NETWORK_MS = 60_000;
const OUTPUT_MAX = 1024 * 1024;
const ERROR_TAIL = 2048;

/** What the work tree's root may hold besides .git. */
const ROOT_NAMES = new Set([MANIFEST_FILE, 'README.md', '.gitignore', ...Object.values(SYNC_LAYOUT)]);
const KIND_DIRS = Object.values(SYNC_LAYOUT);
/** What .git holds while a merge, rebase, cherry-pick or revert is under way. */
const BUSY = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];
const PURPOSE: EgressPurpose = {
  applet: 'shell',
  reason: EGRESS_REASONS.sync,
  source: { kind: 'sync', id: 'git' },
};

type Code = 'INVALID_INPUT' | 'IO_ERROR' | 'TOOL_NOT_FOUND' | 'TOOL_FAILED';
const failure = (code: Code, reason: SyncReason, message: string, hint?: string) =>
  suiteError(code, message, { data: { reason }, ...(hint ? { hint } : {}) });

const notFound = () =>
  failure('TOOL_NOT_FOUND', 'gitNotFound', 'git was not found', 'Install git 2.24 or later.');
const DUBIOUS_HINT =
  'git refuses a repository another user owns. Make your user the owner of the folder (git calls this "dubious ownership").';

/** git's last words, without URL credentials, the user's home folder, or anything shaped like a secret. */
export function cleanGitError(stderr: string): string {
  let text = stderr.slice(-ERROR_TAIL);
  text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, '$1');
  const home = homedir();
  if (home.length > 1) text = text.split(home).join('~');
  return redactSecretShapes(text).trim();
}

const dubious = (output: GitOutput): boolean => /dubious ownership/i.test(output.stderr);

/** The error for a git command that failed: notRepository for dubious ownership, else `reason`. */
function gitFailure(output: GitOutput, what: string, reason: SyncReason = 'gitFailed'): Error {
  if (dubious(output))
    return failure('INVALID_INPUT', 'notRepository', "git won't use this repository", DUBIOUS_HINT);
  const detail = cleanGitError(output.stderr);
  return failure('TOOL_FAILED', reason, `git ${what} failed${detail ? `: ${detail}` : ''}`);
}

/** TOOL_FAILED gitTooOld below git 2.24. */
export async function checkGitVersion(binary: string): Promise<void> {
  const output = await runGit(binary, ['--version'], tmpdir(), {
    timeoutMs: LOCAL_MS,
    maxBuffer: OUTPUT_MAX,
    missing: notFound,
    env: gitEnv(),
  });
  const match = /git version (\d+)\.(\d+)/.exec(output.stdout);
  if (output.code !== 0 || !match) throw gitFailure(output, '--version');
  const [major, minor] = [Number(match[1]), Number(match[2])];
  if (major < MIN_VERSION[0] || (major === MIN_VERSION[0] && minor < MIN_VERSION[1]))
    throw failure(
      'TOOL_FAILED',
      'gitTooOld',
      `git ${major}.${minor} is too old for sync`,
      'Install git 2.24 or later.',
    );
}

/** `.git` must be a real folder: a gitfile or a link could point anywhere. */
async function checkDotGit(root: SyncRoot, code: Code): Promise<void> {
  const info = await lstat(path.join(root.realPath, '.git')).catch(() => null);
  if (!info?.isDirectory())
    throw failure(
      code,
      'notRepository',
      'The folder isn’t the top of a git repository with its own .git folder',
    );
}

/** A non-empty .git/info/attributes could name a filter: refused. */
async function checkInfoAttributes(root: SyncRoot, code: Code): Promise<void> {
  const info = await stat(path.join(root.realPath, '.git', 'info', 'attributes')).catch(() => null);
  if (info !== null && info.size > 0)
    throw failure(code, 'foreignFiles', 'The repository’s .git/info/attributes isn’t empty');
}

/** The root holds only the layout, README.md and .gitignore (and .git). */
async function checkRootNames(root: SyncRoot, code: Code, tracked: readonly string[] = []): Promise<void> {
  const names = [...(await readdir(root.realPath)), ...tracked.map((file) => file.split('/')[0] ?? '')];
  const foreign = names.find((name) => name !== '.git' && !ROOT_NAMES.has(name));
  if (foreign !== undefined)
    throw failure(
      code,
      'foreignFiles',
      'The repository holds files sync doesn’t manage',
      'Use a repository of its own.',
    );
}

/**
 * Configure's checks (plan §3.7.2): the folder is the top of a work tree with a real .git folder, not bare, with an
 * empty .git/info/attributes, holding only the layout, README.md and .gitignore. INVALID_INPUT `notRepository` or
 * `foreignFiles`.
 */
export async function checkRepository(deps: { binary: string; root: SyncRoot }): Promise<void> {
  const { binary, root } = deps;
  await checkDotGit(root, 'INVALID_INPUT');
  const top = await runGit(binary, ['rev-parse', '--show-toplevel'], root.realPath, {
    timeoutMs: LOCAL_MS,
    maxBuffer: OUTPUT_MAX,
    missing: notFound,
    env: gitEnv(),
  });
  if (dubious(top)) throw gitFailure(top, 'rev-parse');
  const toplevel = top.code === 0 ? await realpath(top.stdout.trim()).catch(() => null) : null;
  if (toplevel !== root.realPath)
    throw failure('INVALID_INPUT', 'notRepository', 'The folder isn’t the top of a git work tree');
  await checkInfoAttributes(root, 'INVALID_INPUT');
  const files = await runGit(binary, pinned(root, ['ls-files', '-z']), root.realPath, {
    timeoutMs: LOCAL_MS,
    maxBuffer: OUTPUT_MAX,
    missing: notFound,
    env: gitEnv(),
  });
  if (files.code !== 0) throw gitFailure(files, 'ls-files');
  await checkRootNames(root, 'INVALID_INPUT', files.stdout.split('\0').filter(Boolean));
}

/** The repository pinned: never one GIT_DIR or a parent folder would find. */
const pinned = (root: SyncRoot, args: readonly string[]): string[] => [
  `--git-dir=${path.join(root.realPath, '.git')}`,
  `--work-tree=${root.realPath}`,
  '--literal-pathspecs',
  ...args,
];

export interface GitInfo {
  remoteHost: string | null;
  branch: string | null;
  upstream: boolean;
}

export interface GitTransport extends Transport {
  /** The remote's host, the branch, and whether it has an upstream: for the status. */
  info(): Promise<GitInfo>;
}

export interface GitTransportDeps {
  binary: string;
  root: SyncRoot;
  /** The core's data folder: sync/no-hooks and sync/empty live there. */
  dataDir: string;
  egress: {
    allow(rule: AllowRule): { revoke(): void };
    noteUse(target: RemoteEndpoint, purpose: EgressPurpose): void;
  } | null;
  /** The computer's name, for commit messages. */
  machineLabel: string;
  /** The manifest version this computer last read, or null. */
  versionPin?: () => number | null;
}

interface Upstream {
  remote: string;
  branch: string;
  /** refs/heads/<name> on the remote. */
  merge: string;
}

export function gitTransport(deps: GitTransportDeps): GitTransport {
  const { binary, root } = deps;
  const support = path.join(deps.dataDir, 'sync');
  const noHooks = path.join(support, 'no-hooks');
  const empty = path.join(support, 'empty');
  /** Whether the upstream's branch existed at the last read: when it didn't, the first push makes it. */
  let upstreamRef = false;
  let committed = false;

  async function supportFiles(): Promise<void> {
    await mkdir(noHooks, { recursive: true });
    await writeFile(empty, '', { flag: 'a' });
  }

  /** The fixed options before every subcommand (plan §3.7.1). */
  async function options(signal?: AbortSignal): Promise<string[]> {
    await supportFiles();
    const fixed = [
      `core.hooksPath=${noHooks}`,
      'core.fsmonitor=false',
      'core.symlinks=false',
      'core.protectNTFS=true',
      'core.protectHFS=true',
      'submodule.recurse=false',
      'protocol.allow=never',
      'protocol.file.allow=always',
      'protocol.ssh.allow=always',
      'protocol.https.allow=always',
      'protocol.http.allow=always',
      'transfer.fsckObjects=true',
      `core.attributesFile=${empty}`,
      `core.excludesFile=${empty}`,
      'commit.gpgSign=false',
    ];
    const blobs = await rawBlobOptions(binary, root.realPath, {
      env: gitEnv(),
      ...(signal ? { signal } : {}),
    });
    return [...fixed.flatMap((option) => ['-c', option]), ...blobs];
  }

  async function git(args: string[], signal?: AbortSignal, timeoutMs = LOCAL_MS): Promise<GitOutput> {
    return runGit(binary, pinned(root, [...(await options(signal)), ...args]), root.realPath, {
      timeoutMs,
      maxBuffer: OUTPUT_MAX,
      missing: notFound,
      env: gitEnv(),
      ...(signal ? { signal } : {}),
    });
  }

  async function must(
    args: string[],
    what: string,
    signal?: AbortSignal,
    timeoutMs = LOCAL_MS,
  ): Promise<string> {
    const output = await git(args, signal, timeoutMs);
    if (output.code !== 0) throw gitFailure(output, what);
    return output.stdout;
  }

  /** The value of a config key, or null when unset. */
  const configValue = async (key: string, signal?: AbortSignal): Promise<string | null> => {
    const output = await git(['config', '--get', '--end-of-options', key], signal);
    return output.code === 0 ? output.stdout.trim() : null;
  };

  /** The current branch, or null when detached. */
  const branchOf = async (signal?: AbortSignal): Promise<string | null> => {
    const output = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], signal);
    return output.code === 0 ? output.stdout.trim() : null;
  };

  async function upstreamOf(signal?: AbortSignal): Promise<Upstream | null> {
    const branch = await branchOf(signal);
    if (branch === null) return null;
    const remote = await configValue(`branch.${branch}.remote`, signal);
    const merge = await configValue(`branch.${branch}.merge`, signal);
    if (remote === null || merge === null || remote === '.' || remote.startsWith('-')) return null;
    if (!merge.startsWith('refs/heads/')) return null;
    return { remote, branch, merge };
  }

  /** The endpoint a fetch or push reaches (null for a local remote); ext:: and fd:: are refused. */
  async function endpointOf(
    remote: string,
    push: boolean,
    signal?: AbortSignal,
  ): Promise<RemoteEndpoint | null> {
    const url = await must(
      ['remote', 'get-url', ...(push ? ['--push'] : []), remote],
      'remote get-url',
      signal,
    );
    return remoteEndpoint(url.trim());
  }

  /** Runs a network call with its host allowed, noted, and revoked when git exits (plan §3.7.4). */
  async function networked<T>(endpoint: RemoteEndpoint | null, call: () => Promise<T>): Promise<T> {
    const rule = endpoint && deps.egress?.allow({ ...endpoint, purpose: PURPOSE });
    try {
      if (endpoint) deps.egress?.noteUse(endpoint, PURPOSE);
      return await call();
    } finally {
      rule?.revoke();
    }
  }

  /**
   * The upstream's tree, checked before anything is checked out: no link, submodule or name outside the layout, every
   * blob within its cap and the whole within the run's.
   */
  async function checkTree(commit: string, signal?: AbortSignal): Promise<void> {
    const listing = await must(
      ['ls-tree', '-r', '-l', '-z', '--full-tree', '--end-of-options', commit],
      'ls-tree',
      signal,
    );
    let total = 0;
    for (const entry of listing.split('\0').filter(Boolean)) {
      const tab = entry.indexOf('\t');
      const [mode = '', , , size = '0'] = entry.slice(0, tab).split(/\s+/);
      const file = entry.slice(tab + 1);
      const parts = file.split('/');
      const allowed =
        mode === '100644' || mode === '100755'
          ? parts.length === 1
            ? ROOT_NAMES.has(parts[0]!) && !KIND_DIRS.includes(parts[0]!)
            : parts.length === 2 && parseEntityName(parts[0]!, parts[1]!) !== null
          : false;
      if (!allowed)
        throw failure(
          'IO_ERROR',
          'foreignFiles',
          'The repository’s upstream holds files sync doesn’t accept',
        );
      const bytes = Number(size);
      const kind = parts.length === 2 ? parseEntityName(parts[0]!, parts[1]!)?.kind : undefined;
      if (bytes > capOf(parts[0] === MANIFEST_FILE ? 'manifest' : kind))
        throw failure('IO_ERROR', 'tooLarge', 'The repository’s upstream holds a file too large to sync');
      total += bytes;
      if (total > SYNC_LIMITS.runBytes)
        throw failure('IO_ERROR', 'tooLarge', 'The repository’s upstream holds too much data');
    }
  }

  async function read(signal?: AbortSignal) {
    await checkDotGit(root, 'IO_ERROR');
    for (const name of BUSY)
      if (await lstat(path.join(root.realPath, '.git', name)).catch(() => null))
        throw failure(
          'IO_ERROR',
          'repoBusy',
          'A merge, rebase or cherry-pick is under way in the repository',
        );
    await checkInfoAttributes(root, 'IO_ERROR');
    committed = false;
    upstreamRef = false;
    const upstream = await upstreamOf(signal);
    if (upstream !== null) {
      const endpoint = await endpointOf(upstream.remote, false, signal);
      await networked(endpoint, () =>
        must(
          ['fetch', '--no-tags', '--no-recurse-submodules', '--quiet', '--end-of-options', upstream.remote],
          'fetch',
          signal,
          NETWORK_MS,
        ),
      );
      const tracking = await git(
        ['rev-parse', '--verify', '--quiet', '--end-of-options', '@{u}^{commit}'],
        signal,
      );
      const commit = tracking.code === 0 ? tracking.stdout.trim() : '';
      if (/^[0-9a-f]{40,64}$/.test(commit)) {
        upstreamRef = true;
        await checkTree(commit, signal);
        // The database holds every unpushed change: the work tree is only its export.
        // `commit` is a checked object id: reset takes no --end-of-options before git 2.43.
        await must(['reset', '--hard', '--quiet', commit], 'reset', signal);
        await must(['clean', '-ffdqx', '--', ...KIND_DIRS], 'clean', signal);
      }
    }
    return readTarget(root, { versionPin: deps.versionPin?.() ?? null, ...(signal ? { signal } : {}) });
  }

  async function write(
    exports: Parameters<Transport['write']>[0],
    removals: Parameters<Transport['write']>[1],
    signal?: AbortSignal,
  ): Promise<{ failed: WriteFailure[] }> {
    const failed: WriteFailure[] = [];
    const attempt = async (kind: SyncEntityKind, id: string, run: () => Promise<void>) => {
      signal?.throwIfAborted();
      try {
        await run();
      } catch (cause) {
        failed.push({ kind, id, reason: (cause as { code?: string }).code ?? 'unknown' });
      }
    };
    for (const envelope of exports)
      await attempt(envelope.kind, envelope.id, () => writeEntity(root, envelope));
    for (const { kind, id } of removals) await attempt(kind, id, () => removeEntity(root, kind, id));
    return { failed };
  }

  async function publish(signal?: AbortSignal): Promise<void> {
    // An untracked root .gitattributes could name a filter for `add`: nothing but the layout is added.
    await checkRootNames(root, 'IO_ERROR');
    const tracked = (await must(['ls-files', '-z'], 'ls-files', signal)).split('\0').filter(Boolean);
    const present = new Set((await readdir(root.realPath)).filter((name) => ROOT_NAMES.has(name)));
    for (const file of tracked) present.add(file.split('/')[0] ?? '');
    const layout = [...present].filter((name) => name === MANIFEST_FILE || KIND_DIRS.includes(name));
    if (layout.length > 0) await must(['add', '--force', '-A', '--', ...layout], 'add', signal);
    const staged = await git(['diff', '--cached', '--quiet'], signal);
    if (staged.code === 1) {
      const identity = [
        ...((await configValue('user.name', signal)) === null
          ? ['-c', `user.name=${withBrand('{brand}')}`]
          : []),
        ...((await configValue('user.email', signal)) === null ? ['-c', 'user.email=sync@localhost'] : []),
      ];
      await must(
        [
          ...identity,
          'commit',
          '--no-verify',
          '--quiet',
          '-m',
          withBrand(`{brand} sync from ${deps.machineLabel}`),
        ],
        'commit',
        signal,
      );
      committed = true;
    } else if (staged.code !== 0) throw gitFailure(staged, 'diff');
    const upstream = await upstreamOf(signal);
    if (upstream === null || (!committed && upstreamRef)) return;
    const head = await git(['rev-parse', '--verify', '--quiet', 'HEAD'], signal);
    if (head.code !== 0) return;
    const endpoint = await endpointOf(upstream.remote, true, signal);
    const pushed = await networked(endpoint, () =>
      git(
        ['push', '--no-verify', '--quiet', '--end-of-options', upstream.remote, `HEAD:${upstream.merge}`],
        signal,
        NETWORK_MS,
      ),
    );
    if (pushed.code !== 0) {
      const rejected = /\[rejected\]|non-fast-forward|fetch first|\(rejected\)/i.test(pushed.stderr);
      throw gitFailure(pushed, 'push', rejected ? 'pushRejected' : 'gitFailed');
    }
  }

  return {
    read,
    write,
    publish,
    async info() {
      const upstream = await upstreamOf();
      const endpoint = upstream ? await endpointOf(upstream.remote, false).catch(() => null) : null;
      return {
        remoteHost: endpoint?.host ?? null,
        branch: upstream?.branch ?? (await branchOf()),
        upstream: upstream !== null,
      };
    },
  };
}

/** A file's cap in the upstream's tree: the folder reader's caps. */
function capOf(kind: SyncEntityKind | 'manifest' | undefined): number {
  if (kind === 'manifest') return SYNC_LIMITS.manifestBytes;
  return kind === 'savedQuery' ? SYNC_LIMITS.savedQueryBytes : SYNC_LIMITS.entityBytes;
}
